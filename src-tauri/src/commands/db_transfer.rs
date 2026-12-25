use flate2::{read::MultiGzDecoder, write::GzEncoder, Compression};
use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::task::block_in_place;

use super::db_connection::{report, DbClientState, OpGuard};
use super::db_data::use_strict_mode;
use super::db_schema::{create_script, table_columns, CreateScript, TableColumn};
use super::db_session::{text, DbError, ErrorKind, Event, Flow, Session};
use super::db_sql::{
    destroyed, first_word, set_names, statement_text, statements, Engine, Statement,
};

const MAX_ERRORS: usize = 100;

// ── Progress ────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Unit {
    Rows,
    Statements,
    Tables,
}

#[derive(Debug, Clone, Serialize)]
pub struct TransferProgress {
    pub operation_id: String,
    pub done: u64,
    pub total: Option<u64>,
    pub unit: Unit,
}

pub struct Progress {
    emit: Box<dyn Fn(&TransferProgress) + Send + Sync>,
    state: TransferProgress,
    last: Option<Instant>,
}

impl Progress {
    pub fn new(
        operation_id: String,
        emit: impl Fn(&TransferProgress) + Send + Sync + 'static,
    ) -> Self {
        let state = TransferProgress { operation_id, done: 0, total: None, unit: Unit::Rows };
        Self { emit: Box::new(emit), state, last: None }
    }

    fn start(&mut self, unit: Unit, total: Option<u64>) {
        self.state.unit = unit;
        self.state.total = total;
        (self.emit)(&self.state);
        self.last = Some(Instant::now());
    }

    fn add(&mut self, count: u64) {
        self.state.done += count;
        if self.last.is_none_or(|last| last.elapsed() >= Duration::from_millis(200)) {
            (self.emit)(&self.state);
            self.last = Some(Instant::now());
        }
    }
}

// ── Output file ─────────────────────────────────────────────────────

/// Writes next to the target and replaces it only when complete.
struct OutputFile {
    writer: Writer,
    partial: PathBuf,
    target: PathBuf,
    finished: bool,
}

enum Writer {
    Plain(BufWriter<File>),
    Gzip(GzEncoder<BufWriter<File>>),
}

fn write_failed(e: impl std::fmt::Display) -> DbError {
    format!("Could not write the file: {e}").into()
}

impl OutputFile {
    fn create(target: &str, compress: bool) -> Result<Self, DbError> {
        let target = PathBuf::from(target);
        let mut name = target.file_name().ok_or("Choose a file to export to.")?.to_os_string();
        name.push(format!(".{:08x}.part", rand::random::<u32>()));
        let partial = target.with_file_name(name);
        let file = BufWriter::new(File::create_new(&partial).map_err(write_failed)?);
        let writer = match compress {
            true => Writer::Gzip(GzEncoder::new(file, Compression::default())),
            false => Writer::Plain(file),
        };
        Ok(Self { writer, partial, target, finished: false })
    }

    fn text(&mut self, text: &str) -> Result<(), DbError> {
        self.write_all(text.as_bytes()).map_err(write_failed)
    }

    fn finish(mut self) -> Result<(), DbError> {
        let save = |this: &mut Self| -> std::io::Result<()> {
            let file = match &mut this.writer {
                Writer::Plain(file) => file,
                Writer::Gzip(gzip) => {
                    gzip.try_finish()?;
                    gzip.get_mut()
                }
            };
            file.flush()?;
            file.get_ref().sync_all()?;
            std::fs::rename(&this.partial, &this.target)
        };
        block_in_place(|| save(&mut self)).map_err(write_failed)?;
        self.finished = true;
        Ok(())
    }
}

impl Write for OutputFile {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        match &mut self.writer {
            Writer::Plain(w) => w.write(data),
            Writer::Gzip(w) => w.write(data),
        }
    }

    fn flush(&mut self) -> std::io::Result<()> {
        match &mut self.writer {
            Writer::Plain(w) => w.flush(),
            Writer::Gzip(w) => w.flush(),
        }
    }
}

impl Drop for OutputFile {
    fn drop(&mut self) {
        if !self.finished {
            std::fs::remove_file(&self.partial).ok();
        }
    }
}

// ── Exporting rows ──────────────────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct ExportResult {
    pub rows_exported: u64,
    pub file_path: String,
    pub duration_ms: u64,
    pub cancelled: bool,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum ExportSource {
    Table { table: String },
    Query { sql: String },
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RowFormat {
    Csv,
    Json,
}

fn csv_field(value: &JsonValue) -> std::borrow::Cow<'_, str> {
    match value {
        JsonValue::Null => "".into(),
        JsonValue::String(s) => s.as_str().into(),
        other => other.to_string().into(),
    }
}

/// Names for JSON objects, where a repeated name would hide a value.
fn unique_names(names: &[String]) -> Vec<String> {
    let mut unique: Vec<String> = Vec::with_capacity(names.len());
    for name in names {
        let mut candidate = name.clone();
        let mut n = 2;
        while unique.contains(&candidate) {
            candidate = format!("{name}_{n}");
            n += 1;
        }
        unique.push(candidate);
    }
    unique
}

enum RowWriter {
    Csv(Box<csv::Writer<OutputFile>>),
    /// With the quoted column names
    Json(OutputFile, Vec<String>),
}

impl RowWriter {
    fn new(format: RowFormat, output: OutputFile, names: &[String]) -> Result<Self, DbError> {
        Ok(match format {
            RowFormat::Csv => {
                let mut writer = csv::Writer::from_writer(output);
                if !names.is_empty() {
                    writer.write_record(names).map_err(write_failed)?;
                }
                RowWriter::Csv(Box::new(writer))
            }
            RowFormat::Json => {
                let quote = |name: &String| JsonValue::from(name.as_str()).to_string();
                let keys = unique_names(names).iter().map(quote).collect();
                RowWriter::Json(output, keys)
            }
        })
    }

    fn row(&mut self, values: &[JsonValue], first: bool) -> Result<(), DbError> {
        match self {
            RowWriter::Csv(writer) => {
                let fields: Vec<_> = values.iter().map(csv_field).collect();
                writer.write_record(fields.iter().map(|f| f.as_bytes())).map_err(write_failed)
            }
            RowWriter::Json(output, keys) => {
                output.text(if first { "[\n  {" } else { ",\n  {" })?;
                for (i, (key, value)) in keys.iter().zip(values).enumerate() {
                    output.text(if i > 0 { ", " } else { "" })?;
                    output.text(key)?;
                    output.text(": ")?;
                    serde_json::to_writer(&mut *output, value).map_err(write_failed)?;
                }
                output.text("}")
            }
        }
    }

    fn finish(self, empty: bool) -> Result<(), DbError> {
        match self {
            RowWriter::Csv(writer) => writer.into_inner().map_err(write_failed)?.finish(),
            RowWriter::Json(mut output, _) => {
                output.text(if empty { "[]\n" } else { "\n]\n" })?;
                output.finish()
            }
        }
    }
}

async fn write_rows(
    op: &OpGuard,
    database: Option<&str>,
    source: &ExportSource,
    format: RowFormat,
    path: &str,
    progress: &mut Progress,
) -> Result<u64, DbError> {
    let mut output = Some(OutputFile::create(path, false)?);
    let mut session = Session::dedicated(op, database).await?;
    let sql = match source {
        ExportSource::Table { table } => {
            let table = session.engine.table(database, table);
            let count = format!("SELECT COUNT(*) FROM {table}");
            let total = session.count_within(&count, Duration::from_secs(2)).await?;
            progress.start(Unit::Rows, total);
            format!("SELECT * FROM {table}")
        }
        ExportSource::Query { sql } => {
            progress.start(Unit::Rows, None);
            sql.clone()
        }
    };

    let mut writer: Option<RowWriter> = None;
    let mut count = 0;
    session
        .stream(&sql, &mut |event| {
            match event {
                Event::Columns(columns) => {
                    let output = output
                        .take()
                        .ok_or("This query returns more than one result. Export one at a time.")?;
                    let names: Vec<_> = columns.into_iter().map(|c| c.name).collect();
                    writer = Some(RowWriter::new(format, output, &names)?);
                }
                Event::Row(row) => {
                    let writer = writer.as_mut().expect("columns come first");
                    writer.row(&row, count == 0)?;
                    count += 1;
                    progress.add(1);
                }
                Event::End { .. } => {}
            }
            Ok(Flow::Continue)
        })
        .await?;

    let writer = match (writer, output) {
        (Some(writer), _) => writer,
        // No rows, so no columns were seen
        (None, Some(output)) => {
            let columns = session.describe(&sql).await.unwrap_or_default();
            if columns.is_empty() {
                return Err("This statement returns no rows to export.".into());
            }
            let names: Vec<_> = columns.into_iter().map(|c| c.name).collect();
            RowWriter::new(format, output, &names)?
        }
        (None, None) => unreachable!("the output moves into the writer"),
    };
    writer.finish(count == 0)?;
    Ok(count)
}

pub async fn export_rows(
    op: &OpGuard,
    database: Option<&str>,
    source: &ExportSource,
    format: RowFormat,
    path: &str,
    progress: &mut Progress,
) -> Result<ExportResult, DbError> {
    let database = database.filter(|d| !d.is_empty());
    finish_export(op, path, write_rows(op, database, source, format, path, progress)).await
}

async fn finish_export(
    op: &OpGuard,
    path: &str,
    work: impl std::future::Future<Output = Result<u64, DbError>>,
) -> Result<ExportResult, DbError> {
    let start = Instant::now();
    let (rows_exported, cancelled) = match op.run(work).await {
        Ok(count) => (count, false),
        Err(e) if e.kind == ErrorKind::Cancelled => (0, true),
        Err(e) => return Err(e),
    };
    Ok(ExportResult {
        rows_exported,
        file_path: path.into(),
        duration_ms: start.elapsed().as_millis() as u64,
        cancelled,
    })
}

// ── Exporting SQL ───────────────────────────────────────────────────

/// The settings a dump needs to load the same everywhere
fn dump_header(engine: Engine) -> &'static str {
    match engine {
        Engine::MySql => {
            "SET NAMES utf8mb4;\nSET time_zone = '+00:00';\nSET foreign_key_checks = 0;\n\
             SET unique_checks = 0;\nSET sql_mode = 'NO_AUTO_VALUE_ON_ZERO';\n\n"
        }
        Engine::Postgres => "SET client_encoding = 'UTF8';\n\n",
        Engine::Sqlite => "PRAGMA foreign_keys = OFF;\n\n",
    }
}

async fn write_table_rows(
    session: &mut Session,
    table: &str,
    output: &mut OutputFile,
    progress: &mut Progress,
) -> Result<u64, DbError> {
    const MAX_BYTES: usize = 512 * 1024;
    const MAX_ROWS: usize = 500;

    let engine = session.engine;
    let columns: Vec<TableColumn> =
        table_columns(session, None, table).await?.into_iter().filter(|c| !c.generated).collect();
    if columns.is_empty() {
        return Ok(0);
    }
    let name = engine.ident(table);
    let names: Vec<_> = columns.iter().map(|c| engine.ident(&c.name)).collect();
    let overriding =
        if columns.iter().any(|c| c.identity) { " OVERRIDING SYSTEM VALUE" } else { "" };
    let insert = format!("INSERT INTO {name} ({}){overriding} VALUES\n", names.join(", "));
    let select = match engine {
        // A SQLite column can hold any type, so let the engine write the literals
        Engine::Sqlite => {
            let quoted: Vec<_> = names.iter().map(|n| format!("quote({n})")).collect();
            format!("SELECT {} FROM {name}", quoted.join(", "))
        }
        _ => format!("SELECT {} FROM {name}", names.join(", ")),
    };

    let mut batch = String::new();
    let mut batch_rows = 0;
    let mut count = 0;
    session
        .stream(&select, &mut |event| {
            let Event::Row(row) = event else { return Ok(Flow::Continue) };
            batch.push_str(if batch_rows == 0 { &insert } else { ",\n" });
            batch.push('(');
            for (i, (value, column)) in row.iter().zip(&columns).enumerate() {
                if i > 0 {
                    batch.push_str(", ");
                }
                match engine {
                    Engine::Sqlite => batch.push_str(match text(value) {
                        // `quote` writes infinity in a form that can't be read back
                        "Inf" => "9e999",
                        "-Inf" => "-9e999",
                        literal => literal,
                    }),
                    _ => batch.push_str(&engine.literal(column.class, value)),
                }
            }
            batch.push(')');
            batch_rows += 1;
            count += 1;
            progress.add(1);
            if batch_rows == MAX_ROWS || batch.len() >= MAX_BYTES {
                batch.push_str(";\n");
                output.text(&batch)?;
                batch.clear();
                batch_rows = 0;
            }
            Ok(Flow::Continue)
        })
        .await?;
    if batch_rows > 0 {
        batch.push_str(";\n");
        output.text(&batch)?;
    }
    Ok(count)
}

async fn mysql_triggers(session: &mut Session, table: &str) -> Result<Vec<String>, DbError> {
    let sql = format!(
        "SELECT TRIGGER_NAME FROM information_schema.TRIGGERS \
         WHERE EVENT_OBJECT_SCHEMA = DATABASE() AND EVENT_OBJECT_TABLE = {} ORDER BY ACTION_ORDER",
        session.engine.text(table)
    );
    let mut triggers = Vec::new();
    for row in session.rows(&sql).await? {
        let name = session.engine.ident(text(&row[0]));
        let rows = session.rows(&format!("SHOW CREATE TRIGGER {name}")).await?;
        triggers.extend(rows.first().map(|r| text(&r[2]).to_string()));
    }
    Ok(triggers)
}

async fn postgres_triggers(session: &mut Session, table: &str) -> Result<Vec<String>, DbError> {
    let sql = format!(
        "SELECT pg_get_triggerdef(oid) FROM pg_trigger \
         WHERE tgrelid = {}::regclass AND NOT tgisinternal ORDER BY tgname",
        session.engine.text(&session.engine.ident(table))
    );
    Ok(session.rows(&sql).await?.iter().map(|r| text(&r[0]).to_string()).collect())
}

async fn write_sql(
    op: &OpGuard,
    database: Option<&str>,
    tables: &[String],
    path: &str,
    with_data: bool,
    compress: bool,
    progress: &mut Progress,
) -> Result<u64, DbError> {
    if tables.is_empty() {
        return Err("Choose at least one table to export.".into());
    }
    let mut output = OutputFile::create(path, compress)?;
    let mut session = Session::dedicated(op, database).await?;
    let engine = session.engine;
    // One moment in time for all tables, with TIMESTAMP values in UTC
    match engine {
        Engine::MySql => {
            session.exec("SET time_zone = '+00:00'").await?;
            session.exec("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ").await?;
            session.exec("START TRANSACTION WITH CONSISTENT SNAPSHOT").await?;
        }
        Engine::Postgres => {
            session.exec("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY").await?;
        }
        Engine::Sqlite => {
            session.exec("BEGIN").await?;
        }
    }

    let mut scripts: Vec<(&String, CreateScript)> = Vec::with_capacity(tables.len());
    for table in tables {
        scripts.push((table, create_script(&mut session, table).await?));
    }
    // A view needs its tables
    scripts.sort_by_key(|(_, script)| script.is_view);

    let mut total = None;
    if with_data {
        let mut rows = Some(0);
        let end = Instant::now() + Duration::from_secs(3);
        for (table, _) in scripts.iter().filter(|(_, s)| !s.is_view) {
            // Stopping a count would break the Postgres transaction
            if engine == Engine::Postgres {
                rows = None;
                break;
            }
            let sql = format!("SELECT COUNT(*) FROM {}", engine.ident(table));
            let left = end.saturating_duration_since(Instant::now());
            match session.count_within(&sql, left).await? {
                Some(n) => rows = rows.map(|r| r + n),
                None => {
                    rows = None;
                    break;
                }
            }
        }
        total = rows;
    }
    match with_data {
        true => progress.start(Unit::Rows, total),
        false => progress.start(Unit::Tables, Some(tables.len() as u64)),
    }

    let date = chrono::Local::now().format("%Y-%m-%d %H:%M:%S");
    output.text(&format!("-- Exported by Badami on {date}\n\n{}", dump_header(engine)))?;
    for (table, script) in scripts.iter().rev() {
        if engine == Engine::Postgres {
            // Tables that refer to each other can't be dropped in any order
            for constraint in &script.foreign_keys {
                let drop = constraint.replacen("ALTER TABLE ", "ALTER TABLE IF EXISTS ", 1);
                let end = drop.find(" FOREIGN KEY ").unwrap_or(drop.len());
                let drop = drop[..end].replacen(" ADD CONSTRAINT ", " DROP CONSTRAINT IF EXISTS ", 1);
                output.text(&format!("{drop};\n"))?;
            }
        }
        if script.is_view {
            let kind = match script.create.starts_with("CREATE MATERIALIZED") {
                true => "MATERIALIZED VIEW",
                false => "VIEW",
            };
            output.text(&format!("DROP {kind} IF EXISTS {};\n", engine.ident(table)))?;
        }
    }
    for (table, _) in scripts.iter().filter(|(_, s)| !s.is_view) {
        output.text(&format!("DROP TABLE IF EXISTS {};\n", engine.ident(table)))?;
    }

    let mut count = 0;
    for (table, script) in &scripts {
        output.text(&format!("\n-- {}\n\n", table.replace(['\n', '\r'], " ")))?;
        for statement in script.before.iter().chain([&script.create]) {
            output.text(&format!("{statement};\n"))?;
        }
        if with_data && !script.is_view {
            count += write_table_rows(&mut session, table, &mut output, progress).await?;
        }
        for statement in &script.after {
            // Without the rows, numbering starts over
            if with_data || !statement.starts_with("SELECT setval") {
                output.text(&format!("{statement};\n"))?;
            }
        }
        if !with_data {
            progress.add(1);
        }
    }
    for (_, script) in &scripts {
        for constraint in &script.foreign_keys {
            output.text(&format!("{constraint};\n"))?;
        }
    }
    for (table, _) in scripts.iter().filter(|(_, s)| !s.is_view) {
        match engine {
            Engine::MySql => {
                for trigger in mysql_triggers(&mut session, table).await? {
                    output.text(&format!("\nDELIMITER ;;\n{trigger};;\nDELIMITER ;\n"))?;
                }
            }
            Engine::Postgres => {
                for trigger in postgres_triggers(&mut session, table).await? {
                    output.text(&format!("{trigger};\n"))?;
                }
            }
            // Part of the table script
            Engine::Sqlite => {}
        }
    }
    session.rollback().await;
    output.finish()?;
    Ok(count)
}

pub async fn export_sql(
    op: &OpGuard,
    database: Option<&str>,
    tables: &[String],
    path: &str,
    with_data: bool,
    compress: bool,
    progress: &mut Progress,
) -> Result<ExportResult, DbError> {
    let work = write_sql(op, database, tables, path, with_data, compress, progress);
    finish_export(op, path, work).await
}

// ── Importing ───────────────────────────────────────────────────────

#[derive(Debug, Default, Serialize)]
pub struct ImportResult {
    pub rows_imported: u64,
    pub rows_failed: u64,
    pub errors: Vec<String>,
    pub duration_ms: u64,
    pub cancelled: bool,
    pub rolled_back: bool,
}

impl ImportResult {
    fn failed(&mut self, count: u64, message: String) {
        self.rows_failed += count;
        if self.errors.len() < MAX_ERRORS {
            self.errors.push(message);
        }
    }

    /// The import stopped before its end.
    fn undone(&mut self, everything: bool) {
        self.rolled_back = everything;
        if everything {
            self.rows_imported = 0;
        }
    }
}

fn read_failed(e: impl std::fmt::Display) -> String {
    format!("Could not read the file: {e}")
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OnError {
    Stop,
    Skip,
}

pub struct CsvImport {
    pub table: String,
    pub file_path: String,
    pub column_mapping: HashMap<String, String>,
    pub skip_header: bool,
    pub delimiter: Option<String>,
    pub on_error: OnError,
}

fn csv_reader(
    path: &str,
    delimiter: Option<&str>,
    has_headers: bool,
) -> Result<csv::Reader<BufReader<File>>, String> {
    let delimiter = match delimiter.unwrap_or(",").as_bytes() {
        [byte] => *byte,
        _ => return Err("The delimiter must be a single character.".into()),
    };
    let file = BufReader::with_capacity(64 * 1024, File::open(path).map_err(read_failed)?);
    Ok(csv::ReaderBuilder::new().has_headers(has_headers).delimiter(delimiter).from_reader(file))
}

fn csv_error(e: &csv::Error) -> String {
    match e.kind() {
        csv::ErrorKind::UnequalLengths { expected_len, len, .. } => {
            format!("Has {len} fields instead of {expected_len}.")
        }
        csv::ErrorKind::Utf8 { .. } => "The text is not UTF-8.".into(),
        _ => e.to_string(),
    }
}

/// Whether a failed statement can be undone in this table
async fn is_transactional(session: &mut Session, table: &str) -> Result<bool, DbError> {
    if session.engine != Engine::MySql {
        return Ok(true);
    }
    let sql = format!(
        "SELECT e.TRANSACTIONS FROM information_schema.TABLES t \
         JOIN information_schema.ENGINES e ON e.ENGINE = t.ENGINE \
         WHERE t.TABLE_SCHEMA = DATABASE() AND t.TABLE_NAME = {}",
        session.engine.text(table)
    );
    Ok(session.rows(&sql).await?.first().is_some_and(|r| text(&r[0]) == "YES"))
}

/// Insert rows of (line, values). Returns false when the import must stop.
async fn insert_batch(
    session: &mut Session,
    insert: &str,
    rows: &mut Vec<(u64, String)>,
    on_error: OnError,
    result: &mut ImportResult,
) -> Result<bool, DbError> {
    if rows.is_empty() {
        return Ok(true);
    }
    session.exec("SAVEPOINT badami_rows").await?;
    let values: Vec<_> = rows.iter().map(|(_, v)| v.as_str()).collect();
    match session.exec(&format!("{insert}{}", values.join(", "))).await {
        Ok(_) => {
            result.rows_imported += rows.len() as u64;
            rows.clear();
            return Ok(true);
        }
        Err(e) if e.kind == ErrorKind::Other => session.rollback_to("badami_rows").await?,
        Err(e) => return Err(e),
    }
    // One by one, to find the bad rows
    for (line, values) in rows.drain(..) {
        session.exec("SAVEPOINT badami_rows").await?;
        match session.exec(&format!("{insert}{values}")).await {
            Ok(_) => result.rows_imported += 1,
            Err(e) if e.kind == ErrorKind::Other => {
                session.rollback_to("badami_rows").await?;
                result.failed(1, format!("Line {line}: {}", e.message));
                if on_error == OnError::Stop {
                    return Ok(false);
                }
            }
            Err(e) => return Err(e),
        }
    }
    Ok(true)
}

/// Returns false when the import stopped at a bad row.
async fn copy_csv(
    session: &mut Session,
    import: &CsvImport,
    result: &mut ImportResult,
    progress: &mut Progress,
) -> Result<bool, DbError> {
    const MAX_ROWS: usize = 200;
    const MAX_BYTES: usize = 512 * 1024;

    let engine = session.engine;
    let delimiter = import.delimiter.as_deref();
    let mut reader = csv_reader(&import.file_path, delimiter, import.skip_header)?;
    // Without a header line this is the first row, which is still read below
    let headers = reader.headers().map_err(|e| csv_error(&e))?.clone();

    let columns = table_columns(session, None, &import.table).await?;
    let mut fields: Vec<(usize, &TableColumn)> = Vec::new();
    for (i, header) in headers.iter().enumerate() {
        let Some(target) = import.column_mapping.get(header) else { continue };
        if fields.iter().any(|(_, c)| c.name == *target) {
            continue;
        }
        let column = columns
            .iter()
            .find(|c| c.name == *target)
            .ok_or_else(|| format!("The column \"{target}\" does not exist in the table."))?;
        fields.push((i, column));
    }
    if fields.is_empty() {
        return Err("Map at least one CSV column to a table column.".into());
    }

    let total = block_in_place(|| {
        let mut reader = csv_reader(&import.file_path, delimiter, import.skip_header)?;
        Ok::<_, String>(reader.byte_records().count() as u64)
    })?;
    progress.start(Unit::Rows, Some(total));

    use_strict_mode(session).await?;
    let max_rows = if is_transactional(session, &import.table).await? { MAX_ROWS } else { 1 };
    session.exec("BEGIN").await?;

    let names: Vec<_> = fields.iter().map(|(_, c)| engine.ident(&c.name)).collect();
    let insert =
        format!("INSERT INTO {} ({}) VALUES ", engine.ident(&import.table), names.join(", "));
    let mut batch: Vec<(u64, String)> = Vec::with_capacity(max_rows);
    let mut batch_bytes = 0;
    let mut record = csv::StringRecord::new();
    loop {
        let line = reader.position().line();
        match reader.read_record(&mut record) {
            Ok(false) => break,
            Ok(true) => {
                let line = record.position().map_or(line, |p| p.line());
                let values: Vec<_> = fields
                    .iter()
                    .map(|(i, column)| match record.get(*i).unwrap_or_default() {
                        // CSV has no NULL, so an empty field means one where possible
                        "" if column.nullable || !column.is_text => "NULL".into(),
                        value => engine.literal(column.class, &JsonValue::from(value)),
                    })
                    .collect();
                let values = format!("({})", values.join(", "));
                batch_bytes += values.len();
                batch.push((line, values));
            }
            Err(e) if e.is_io_error() => return Err(read_failed(e).into()),
            Err(e) => {
                let line = e.position().map_or(line, |p| p.line());
                result.failed(1, format!("Line {line}: {}", csv_error(&e)));
                progress.add(1);
                if import.on_error == OnError::Stop {
                    return Ok(false);
                }
            }
        }
        if batch.len() >= max_rows || batch_bytes >= MAX_BYTES {
            let count = batch.len() as u64;
            if !insert_batch(session, &insert, &mut batch, import.on_error, result).await? {
                return Ok(false);
            }
            batch_bytes = 0;
            progress.add(count);
        }
    }
    if !insert_batch(session, &insert, &mut batch, import.on_error, result).await? {
        return Ok(false);
    }
    session.exec("COMMIT").await?;
    Ok(true)
}

pub async fn import_csv(
    op: &OpGuard,
    database: Option<&str>,
    import: &CsvImport,
    progress: &mut Progress,
) -> Result<ImportResult, DbError> {
    let start = Instant::now();
    let work = async {
        let mut session = Session::scripting(op, database).await?;
        let mut result = ImportResult::default();
        let outcome = copy_csv(&mut session, import, &mut result, progress).await;
        finish_import(&mut session, outcome, &mut result).await?;
        Ok(result)
    };
    end_import(op.run(work).await, start)
}

/// Settle the transaction of an import that ran to its end (true), stopped at
/// an error (false), was cancelled, or failed as a whole.
async fn finish_import(
    session: &mut Session,
    outcome: Result<bool, DbError>,
    result: &mut ImportResult,
) -> Result<(), DbError> {
    match outcome {
        Ok(true) => return Ok(()),
        Ok(false) => {}
        Err(e) if e.kind == ErrorKind::Cancelled => result.cancelled = true,
        // For example a constraint that is checked at COMMIT
        Err(e) if e.kind == ErrorKind::Other && session.tx.open => {
            let count = std::mem::take(&mut result.rows_imported);
            result.failed(count, e.message);
        }
        Err(e) => return Err(e),
    }
    let in_transaction = session.tx.open;
    let undone = session.rollback().await;
    result.undone(in_transaction && undone);
    Ok(())
}

fn end_import(
    result: Result<ImportResult, DbError>,
    start: Instant,
) -> Result<ImportResult, DbError> {
    let mut result = match result {
        // The server never answered the cancel request, so the connection was
        // dropped. What it had finished is unknown.
        Err(e) if e.kind == ErrorKind::Cancelled => {
            ImportResult { cancelled: true, ..Default::default() }
        }
        other => other?,
    };
    result.duration_ms = start.elapsed().as_millis() as u64;
    Ok(result)
}

fn read_sql_file(path: &str) -> Result<Vec<u8>, String> {
    let mut content = Vec::new();
    let mut file = BufReader::new(File::open(path).map_err(read_failed)?);
    let mut magic = [0; 2];
    let gzip = file.read_exact(&mut magic).is_ok() && magic == [0x1f, 0x8b];
    let mut file = File::open(path).map_err(read_failed)?;
    match gzip {
        true => MultiGzDecoder::new(BufReader::new(file)).read_to_end(&mut content),
        false => file.read_to_end(&mut content),
    }
    .map_err(read_failed)?;
    if content.starts_with(b"\xFF\xFE") || content.starts_with(b"\xFE\xFF") {
        return Err("The file is UTF-16. Save it as UTF-8 and try again.".into());
    }
    if content.starts_with(b"PGDMP") {
        return Err("This is a binary pg_dump archive. Export it again in plain SQL format.".into());
    }
    if content.starts_with(b"SQLite format 3\0") {
        return Err("This is a SQLite database, not an SQL file. Add it as a connection.".into());
    }
    Ok(content)
}

/// Returns false when the import stopped at an error.
async fn run_sql_file(
    session: &mut Session,
    content: &[u8],
    stop_on_error: bool,
    result: &mut ImportResult,
    progress: &mut Progress,
) -> Result<bool, DbError> {
    let engine = session.engine;
    // Everything or nothing. MySQL commits at each CREATE, so it can't do this.
    // SQLite uses a transaction in any case, as it is much faster with one.
    let wrap = engine == Engine::Sqlite || (engine == Engine::Postgres && stop_on_error);
    let total = block_in_place(|| statements(content, engine).count());
    if total == 0 {
        return Err("The file contains no SQL statements.".into());
    }
    progress.start(Unit::Statements, Some(total as u64));

    let mut utf8 = true;
    for (index, statement) in statements(content, engine).enumerate() {
        let outcome = match statement {
            Statement::ClientCommand(line) => Err(DbError::from(format!(
                "{} is a psql command and can't run here.",
                String::from_utf8_lossy(line)
            ))),
            Statement::Sql(sql) | Statement::Copy { sql, .. } => {
                let sql = statement_text(sql, engine, utf8)?;
                if let Some(charset) = set_names(&sql, engine) {
                    utf8 = charset.starts_with("UTF8");
                }
                let first = first_word(&sql, engine);
                let is_control = match first.as_str() {
                    "BEGIN" | "COMMIT" | "END" => true,
                    "START" => engine == Engine::Postgres,
                    _ => false,
                };
                if engine != Engine::MySql && is_control {
                    // The import has its own transaction, or commits each statement
                    Ok(())
                } else {
                    // Some settings have no effect inside a transaction
                    if wrap && !session.tx.open && first != "PRAGMA" {
                        session.exec("BEGIN").await?;
                    }
                    match statement {
                        Statement::Copy { data, .. } => session.copy_in(&sql, data).await,
                        _ => session.exec(&sql).await.map(|_| ()),
                    }
                }
            }
        };
        match outcome {
            Ok(()) => result.rows_imported += 1,
            Err(e) if e.kind == ErrorKind::Other => {
                result.failed(1, format!("Statement {}: {}", index + 1, e.message));
                if stop_on_error {
                    return Ok(false);
                }
            }
            Err(e) => return Err(e),
        }
        progress.add(1);
    }
    if session.tx.open {
        session.exec("COMMIT").await?;
    }
    Ok(true)
}

pub async fn import_sql(
    op: &OpGuard,
    database: Option<&str>,
    path: &str,
    stop_on_error: bool,
    progress: &mut Progress,
) -> Result<ImportResult, DbError> {
    let start = Instant::now();
    let work = async {
        let content = block_in_place(|| read_sql_file(path))?;
        let mut session = Session::dedicated(op, database).await?;
        let mut result = ImportResult::default();
        let outcome =
            run_sql_file(&mut session, &content, stop_on_error, &mut result, progress).await;
        finish_import(&mut session, outcome, &mut result).await?;
        // An earlier part of a MySQL file is already committed
        if session.engine == Engine::MySql {
            result.rolled_back = false;
        }
        Ok(result)
    };
    end_import(op.run(work).await, start)
}

// ── Previews ────────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct SqlPreview {
    pub statements: usize,
    pub destroys: Vec<String>,
}

pub fn preview_sql(path: &Path, engine: Engine) -> Result<SqlPreview, String> {
    let content = read_sql_file(&path.to_string_lossy())?;
    let mut preview = SqlPreview { statements: 0, destroys: Vec::new() };
    for statement in statements(&content, engine) {
        preview.statements += 1;
        let Statement::Sql(sql) = statement else { continue };
        for name in destroyed(&String::from_utf8_lossy(sql), engine) {
            if !preview.destroys.contains(&name) {
                preview.destroys.push(name);
            }
        }
    }
    Ok(preview)
}

#[derive(Debug, Serialize)]
pub struct CsvPreview {
    pub headers: Vec<String>,
    pub rows: Vec<Vec<String>>,
    pub total_rows: u64,
}

pub fn preview_csv(
    path: &str,
    delimiter: Option<&str>,
    max_rows: usize,
) -> Result<CsvPreview, String> {
    let mut reader = csv_reader(path, delimiter, true)?;
    let lossy = |record: &csv::ByteRecord| {
        record.iter().map(|f| String::from_utf8_lossy(f).into_owned()).collect()
    };
    let headers = lossy(reader.byte_headers().map_err(read_failed)?);
    let mut preview = CsvPreview { headers, rows: Vec::new(), total_rows: 0 };
    for record in reader.byte_records() {
        preview.total_rows += 1;
        if let (Ok(record), true) = (record, preview.rows.len() < max_rows) {
            preview.rows.push(lossy(&record));
        }
    }
    Ok(preview)
}

// ── Commands ────────────────────────────────────────────────────────

fn progress_events(app: &AppHandle, operation_id: String) -> Progress {
    let app = app.clone();
    Progress::new(operation_id, move |progress| {
        app.emit("dbc-transfer-progress", progress).ok();
    })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn dbc_export_rows(
    app: AppHandle,
    state: tauri::State<'_, DbClientState>,
    pool_id: String,
    database: Option<String>,
    source: ExportSource,
    format: RowFormat,
    output_path: String,
    operation_id: String,
) -> Result<ExportResult, String> {
    let op = state.begin(&pool_id, Some(operation_id.clone()))?;
    let mut progress = progress_events(&app, operation_id);
    export_rows(&op, database.as_deref(), &source, format, &output_path, &mut progress)
        .await
        .map_err(|e| report(&app, &op, e))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn dbc_export_sql(
    app: AppHandle,
    state: tauri::State<'_, DbClientState>,
    pool_id: String,
    database: Option<String>,
    tables: Vec<String>,
    output_path: String,
    with_data: bool,
    compress: bool,
    operation_id: String,
) -> Result<ExportResult, String> {
    let op = state.begin(&pool_id, Some(operation_id.clone()))?;
    let mut progress = progress_events(&app, operation_id);
    let database = database.as_deref();
    export_sql(&op, database, &tables, &output_path, with_data, compress, &mut progress)
        .await
        .map_err(|e| report(&app, &op, e))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn dbc_import_csv(
    app: AppHandle,
    state: tauri::State<'_, DbClientState>,
    pool_id: String,
    database: Option<String>,
    table: String,
    file_path: String,
    column_mapping: HashMap<String, String>,
    skip_header: bool,
    delimiter: Option<String>,
    on_error: OnError,
    operation_id: String,
) -> Result<ImportResult, String> {
    let op = state.begin(&pool_id, Some(operation_id.clone()))?;
    let mut progress = progress_events(&app, operation_id);
    let import = CsvImport { table, file_path, column_mapping, skip_header, delimiter, on_error };
    import_csv(&op, database.as_deref(), &import, &mut progress)
        .await
        .map_err(|e| report(&app, &op, e))
}

#[tauri::command]
pub async fn dbc_import_sql(
    app: AppHandle,
    state: tauri::State<'_, DbClientState>,
    pool_id: String,
    database: Option<String>,
    file_path: String,
    stop_on_error: bool,
    operation_id: String,
) -> Result<ImportResult, String> {
    let op = state.begin(&pool_id, Some(operation_id.clone()))?;
    let mut progress = progress_events(&app, operation_id);
    import_sql(&op, database.as_deref(), &file_path, stop_on_error, &mut progress)
        .await
        .map_err(|e| report(&app, &op, e))
}

#[tauri::command]
pub async fn dbc_preview_sql(
    state: tauri::State<'_, DbClientState>,
    pool_id: String,
    file_path: String,
) -> Result<SqlPreview, String> {
    let engine = state.begin(&pool_id, None)?.connection.engine();
    tokio::task::spawn_blocking(move || preview_sql(Path::new(&file_path), engine))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn dbc_preview_csv(
    file_path: String,
    delimiter: Option<String>,
    max_rows: Option<usize>,
) -> Result<CsvPreview, String> {
    let preview = move || preview_csv(&file_path, delimiter.as_deref(), max_rows.unwrap_or(5));
    tokio::task::spawn_blocking(preview).await.map_err(|e| e.to_string())?
}

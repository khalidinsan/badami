use serde::Serialize;
use serde_json::Value as JsonValue;
use std::time::{Duration, Instant};
use tauri::AppHandle;

use super::db_connection::{report, DbClientState, OpGuard};
use super::db_session::{text, DbError, ErrorKind, Session};
use super::db_sql::{Engine, ValueClass};

// ── Types ───────────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct DatabaseEntry {
    pub name: String,
    pub kind: &'static str, // database | schema
    pub is_default: bool,
}

#[derive(Debug, Serialize)]
pub struct TableInfo {
    pub name: String,
    pub table_type: String, // table | view
    pub row_count: Option<i64>,
    pub data_length: Option<i64>,
    pub engine: Option<String>,
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
    pub collation: Option<String>,
    pub comment: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ColumnInfo {
    pub name: String,
    pub data_type: String,
    pub is_nullable: bool,
    pub is_primary_key: bool,
    pub default_value: Option<String>,
    pub extra: Option<String>,
    pub ordinal_position: usize,
}

#[derive(Debug, Serialize)]
pub struct IndexInfo {
    pub name: String,
    pub index_type: String, // PRIMARY | UNIQUE | INDEX
    pub columns: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct ForeignKeyInfo {
    pub name: String,
    pub column: String,
    pub ref_table: String,
    pub ref_column: String,
    pub on_delete: Option<String>,
    pub on_update: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct TableStructure {
    pub columns: Vec<ColumnInfo>,
    pub indexes: Vec<IndexInfo>,
    pub foreign_keys: Vec<ForeignKeyInfo>,
}

#[derive(Debug, Serialize)]
pub struct DdlResult {
    pub executed: usize,
    pub error: Option<String>,
}

// ── Reading the catalog ─────────────────────────────────────────────

fn optional(value: &JsonValue) -> Option<String> {
    value.as_str().filter(|s| !s.is_empty()).map(String::from)
}

fn truthy(value: &JsonValue) -> bool {
    value.as_bool().or(value.as_i64().map(|n| n != 0)).unwrap_or(false)
}

/// The database to look in, as an SQL expression.
fn scope(engine: Engine, database: Option<&str>) -> String {
    match database.filter(|d| !d.is_empty()) {
        Some(database) => engine.text(database),
        None if engine == Engine::Postgres => "current_schema()".into(),
        None => "DATABASE()".into(),
    }
}

fn no_table(table: &str) -> DbError {
    format!("The table \"{table}\" does not exist.").into()
}

/// A table column with what is needed to read and write its values.
#[derive(Debug)]
pub struct TableColumn {
    pub name: String,
    /// The name that query results use for the type
    pub type_name: String,
    pub class: ValueClass,
    /// The type as it is written in CREATE TABLE
    data_type: String,
    pub is_text: bool,
    pub nullable: bool,
    pub default_value: Option<String>,
    extra: Option<String>,
    /// Computed by the server, can't be written
    pub generated: bool,
    /// `GENERATED ALWAYS AS IDENTITY` in Postgres
    pub identity: bool,
    /// Position in the primary key, from 1
    pub key_position: Option<i64>,
}

pub fn primary_key(columns: &[TableColumn]) -> Vec<&TableColumn> {
    let mut key: Vec<_> = columns.iter().filter(|c| c.key_position.is_some()).collect();
    key.sort_by_key(|c| c.key_position);
    key
}

/// All columns of a table or view in order. Fails when it does not exist.
pub async fn table_columns(
    session: &mut Session,
    database: Option<&str>,
    table: &str,
) -> Result<Vec<TableColumn>, DbError> {
    let engine = session.engine;
    let name = engine.text(table);
    let scope = scope(engine, database);
    let sql = match engine {
        Engine::MySql => format!(
            "SELECT c.COLUMN_NAME, c.DATA_TYPE, c.COLUMN_TYPE, c.IS_NULLABLE = 'YES', \
                    c.COLUMN_DEFAULT, c.EXTRA, s.SEQ_IN_INDEX \
             FROM information_schema.COLUMNS c \
             LEFT JOIN information_schema.STATISTICS s \
               ON s.TABLE_SCHEMA = c.TABLE_SCHEMA AND s.TABLE_NAME = c.TABLE_NAME \
              AND s.INDEX_NAME = 'PRIMARY' AND s.COLUMN_NAME = c.COLUMN_NAME \
             WHERE c.TABLE_SCHEMA = {scope} AND c.TABLE_NAME = {name} \
             ORDER BY c.ORDINAL_POSITION"
        ),
        // Read through JSON, as older servers lack some of these columns
        Engine::Postgres => format!(
            "SELECT a.attname, t.typname, format_type(a.atttypid, a.atttypmod), NOT a.attnotnull, \
                    pg_get_expr(d.adbin, d.adrelid), \
                    to_jsonb(a)->>'attidentity', to_jsonb(a)->>'attgenerated', \
                    array_position(i.indkey::int2[], a.attnum) + 1, \
                    t.typcategory = 'S' \
             FROM pg_attribute a \
             JOIN pg_class c ON c.oid = a.attrelid \
             JOIN pg_namespace n ON n.oid = c.relnamespace \
             JOIN pg_type t ON t.oid = a.atttypid \
             LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum \
             LEFT JOIN pg_index i ON i.indrelid = c.oid AND i.indisprimary \
             WHERE n.nspname = {scope} AND c.relname = {name} \
               AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND a.attnum > 0 AND NOT a.attisdropped \
             ORDER BY a.attnum"
        ),
        Engine::Sqlite => format!("PRAGMA table_xinfo({name})"),
    };
    let rows = session.rows(&sql).await?;
    let keys = rows.iter().filter(|r| engine == Engine::Sqlite && r[5] != 0).count();

    let mut columns = Vec::with_capacity(rows.len());
    for row in rows {
        columns.push(match engine {
            Engine::MySql => {
                let base = text(&row[1]);
                let data_type = text(&row[2]);
                let extra = text(&row[5]);
                let type_name = if data_type.starts_with("tinyint(1)") {
                    "TINYINT(1)".into()
                } else if data_type.contains("unsigned") {
                    format!("{} UNSIGNED", base.to_ascii_uppercase())
                } else {
                    base.to_ascii_uppercase()
                };
                TableColumn {
                    name: text(&row[0]).into(),
                    type_name,
                    class: engine.class(base),
                    data_type: data_type.into(),
                    is_text: base.ends_with("char") || base.ends_with("text"),
                    nullable: truthy(&row[3]),
                    default_value: row[4].as_str().map(String::from),
                    generated: ["VIRTUAL", "STORED", "PERSISTENT"]
                        .iter()
                        .any(|kind| extra.starts_with(kind)),
                    extra: optional(&row[5]),
                    identity: false,
                    key_position: row[6].as_i64(),
                }
            }
            Engine::Postgres => {
                let base = text(&row[1]);
                let identity = !text(&row[5]).is_empty();
                let generated = !text(&row[6]).is_empty();
                TableColumn {
                    name: text(&row[0]).into(),
                    type_name: match base.strip_prefix('_') {
                        Some(element) => format!("{}[]", element.to_ascii_uppercase()),
                        None => base.to_ascii_uppercase(),
                    },
                    class: ValueClass::Other,
                    data_type: text(&row[2]).into(),
                    is_text: truthy(&row[8]),
                    nullable: truthy(&row[3]),
                    default_value: row[4].as_str().map(String::from),
                    extra: match (identity, generated) {
                        (true, _) => Some("identity".into()),
                        (_, true) => Some("generated".into()),
                        _ => None,
                    },
                    generated,
                    identity: text(&row[5]) == "a",
                    key_position: row[7].as_i64(),
                }
            }
            Engine::Sqlite => {
                // Hidden columns of virtual tables are not part of SELECT *
                if row[6] == 1 {
                    continue;
                }
                let data_type = text(&row[2]);
                let upper = data_type.to_ascii_uppercase();
                let key_position = row[5].as_i64().filter(|n| *n > 0);
                let generated = row[6] == 2 || row[6] == 3;
                let row_id = key_position.is_some() && keys == 1 && upper == "INTEGER";
                TableColumn {
                    name: text(&row[1]).into(),
                    class: engine.class(data_type),
                    data_type: data_type.into(),
                    is_text: ["CHAR", "CLOB", "TEXT"].iter().any(|t| upper.contains(t)),
                    type_name: upper,
                    nullable: row[3] == 0,
                    default_value: row[4].as_str().map(String::from),
                    extra: match (row_id, generated) {
                        (true, _) => Some("auto_increment".into()),
                        (_, true) => Some("generated".into()),
                        _ => None,
                    },
                    generated,
                    identity: false,
                    key_position,
                }
            }
        });
    }
    if columns.is_empty() {
        return Err(no_table(table));
    }
    Ok(columns)
}

/// Whether a name is a view. Fails when it does not exist.
pub async fn is_view(
    session: &mut Session,
    database: Option<&str>,
    table: &str,
) -> Result<bool, DbError> {
    let engine = session.engine;
    let name = engine.text(table);
    let scope = scope(engine, database);
    let rows = session
        .rows(&match engine {
            Engine::MySql => format!(
                "SELECT TABLE_TYPE LIKE '%VIEW%' FROM information_schema.TABLES \
                 WHERE TABLE_SCHEMA = {scope} AND TABLE_NAME = {name}"
            ),
            Engine::Postgres => format!(
                "SELECT c.relkind = 'v' FROM pg_class c \
                 JOIN pg_namespace n ON n.oid = c.relnamespace \
                 WHERE n.nspname = {scope} AND c.relname = {name} \
                   AND c.relkind IN ('r', 'p', 'v', 'm', 'f')"
            ),
            Engine::Sqlite => format!(
                "SELECT type = 'view' FROM sqlite_master \
                 WHERE type IN ('table', 'view') AND name = {name} COLLATE NOCASE"
            ),
        })
        .await?;
    rows.first().map(|r| truthy(&r[0])).ok_or_else(|| no_table(table))
}

pub async fn list_databases(op: &OpGuard) -> Result<Vec<DatabaseEntry>, DbError> {
    let mut session = Session::pooled(op).await?;
    let (sql, kind) = match session.engine {
        Engine::MySql => ("SHOW DATABASES", "database"),
        Engine::Postgres => (
            "SELECT nspname, nspname = current_schema() FROM pg_namespace \
             WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema' ORDER BY nspname",
            "schema",
        ),
        Engine::Sqlite => ("SELECT 'main'", "database"),
    };
    let rows = session.rows(sql).await?;
    let is_system =
        |name: &str| matches!(name, "information_schema" | "mysql" | "performance_schema" | "sys");
    let named = |wanted: &str| rows.iter().position(|r| text(&r[0]) == wanted);
    let default = match session.engine {
        Engine::Postgres => {
            rows.iter().position(|r| truthy(&r[1])).or_else(|| named("public"))
        }
        _ => op
            .connection
            .default_database
            .as_deref()
            .and_then(named)
            .or_else(|| rows.iter().position(|r| !is_system(text(&r[0])))),
    }
    .unwrap_or(0);
    let entry = |(i, row): (usize, &Vec<JsonValue>)| DatabaseEntry {
        name: text(&row[0]).into(),
        kind,
        is_default: i == default,
    };
    Ok(rows.iter().enumerate().map(entry).collect())
}

pub async fn list_tables(
    op: &OpGuard,
    database: Option<&str>,
) -> Result<Vec<TableInfo>, DbError> {
    let mut session = Session::pooled(op).await?;
    let engine = session.engine;
    let scope = scope(engine, database);
    let rows = session
        .rows(&match engine {
            Engine::MySql => format!(
                "SELECT TABLE_NAME, IF(TABLE_TYPE LIKE '%VIEW%', 'view', 'table'), TABLE_ROWS, \
                        DATA_LENGTH, ENGINE, CREATE_TIME, UPDATE_TIME, TABLE_COLLATION, TABLE_COMMENT \
                 FROM information_schema.TABLES WHERE TABLE_SCHEMA = {scope} ORDER BY TABLE_NAME"
            ),
            // -1 means the table was never analyzed
            Engine::Postgres => format!(
                "SELECT c.relname, CASE WHEN c.relkind IN ('v', 'm') THEN 'view' ELSE 'table' END, \
                        CASE WHEN c.reltuples >= 0 AND c.relkind <> 'v' THEN c.reltuples::bigint END, \
                        pg_total_relation_size(c.oid), \
                        NULL, NULL, NULL, NULL, obj_description(c.oid, 'pg_class') \
                 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
                 WHERE n.nspname = {scope} AND c.relkind IN ('r', 'p', 'v', 'm', 'f') \
                 ORDER BY c.relname"
            ),
            Engine::Sqlite => "SELECT name, type, NULL, NULL, 'SQLite', NULL, NULL, NULL, NULL \
                 FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' \
                 ESCAPE '\\' ORDER BY name"
                .into(),
        })
        .await?;
    let mut tables: Vec<_> = rows
        .iter()
        .map(|r| TableInfo {
            name: text(&r[0]).into(),
            table_type: text(&r[1]).into(),
            row_count: r[2].as_i64(),
            data_length: r[3].as_i64(),
            engine: optional(&r[4]),
            created_at: optional(&r[5]),
            updated_at: optional(&r[6]),
            collation: optional(&r[7]),
            comment: optional(&r[8]),
        })
        .collect();

    if engine == Engine::Sqlite {
        // SQLite has no estimate, and counting large tables takes time
        let end = Instant::now() + Duration::from_secs(1);
        for table in tables.iter_mut().filter(|t| t.table_type == "table") {
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            let sql = format!("SELECT COUNT(*) FROM {}", engine.ident(&table.name));
            // A virtual table can be unreadable without its extension
            let count = session.count_within(&sql, left).await.ok().flatten();
            table.row_count = count.map(|n| n as i64);
        }
    }
    Ok(tables)
}

/// Rows of (index, type, column), grouped by index
fn group_indexes(rows: &[Vec<JsonValue>]) -> Vec<IndexInfo> {
    let mut indexes: Vec<IndexInfo> = Vec::new();
    for row in rows {
        let (name, column) = (text(&row[0]), text(&row[2]).to_string());
        match indexes.last_mut().filter(|i| i.name == name) {
            Some(index) => index.columns.push(column),
            None => indexes.push(IndexInfo {
                name: name.into(),
                index_type: text(&row[1]).into(),
                columns: vec![column],
            }),
        }
    }
    indexes.sort_by_key(|i| i.index_type != "PRIMARY");
    indexes
}

pub async fn table_structure(
    op: &OpGuard,
    database: Option<&str>,
    table: &str,
) -> Result<TableStructure, DbError> {
    let mut session = Session::pooled(op).await?;
    let engine = session.engine;
    let columns = table_columns(&mut session, database, table).await?;
    let scope = scope(engine, database);
    let name = engine.text(table);

    let (index_sql, key_sql) = match engine {
        Engine::MySql => (
            format!(
                "SELECT INDEX_NAME, \
                        CASE WHEN INDEX_NAME = 'PRIMARY' THEN 'PRIMARY' \
                             WHEN NON_UNIQUE = 0 THEN 'UNIQUE' ELSE 'INDEX' END, \
                        COALESCE(COLUMN_NAME, '(expression)') \
                 FROM information_schema.STATISTICS \
                 WHERE TABLE_SCHEMA = {scope} AND TABLE_NAME = {name} \
                 ORDER BY INDEX_NAME, SEQ_IN_INDEX"
            ),
            format!(
                "SELECT k.CONSTRAINT_NAME, k.COLUMN_NAME, k.REFERENCED_TABLE_NAME, \
                        k.REFERENCED_COLUMN_NAME, r.DELETE_RULE, r.UPDATE_RULE \
                 FROM information_schema.KEY_COLUMN_USAGE k \
                 JOIN information_schema.REFERENTIAL_CONSTRAINTS r \
                   ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.TABLE_NAME = k.TABLE_NAME \
                  AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME \
                 WHERE k.TABLE_SCHEMA = {scope} AND k.TABLE_NAME = {name} \
                   AND k.REFERENCED_TABLE_NAME IS NOT NULL \
                 ORDER BY k.CONSTRAINT_NAME, k.ORDINAL_POSITION"
            ),
        ),
        Engine::Postgres => (
            format!(
                "SELECT i.relname, \
                        CASE WHEN x.indisprimary THEN 'PRIMARY' WHEN x.indisunique THEN 'UNIQUE' ELSE 'INDEX' END, \
                        COALESCE(a.attname, pg_get_indexdef(x.indexrelid, k.n::int, true)) \
                 FROM pg_index x \
                 JOIN pg_class t ON t.oid = x.indrelid \
                 JOIN pg_class i ON i.oid = x.indexrelid \
                 JOIN pg_namespace n ON n.oid = t.relnamespace \
                 CROSS JOIN LATERAL unnest(x.indkey) WITH ORDINALITY k(attnum, n) \
                 LEFT JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum AND k.attnum <> 0 \
                 WHERE n.nspname = {scope} AND t.relname = {name} \
                 ORDER BY i.relname, k.n"
            ),
            format!(
                "SELECT c.conname, a.attname, r.relname, b.attname, \
                        CASE c.confdeltype {PG_RULE} END, CASE c.confupdtype {PG_RULE} END \
                 FROM pg_constraint c \
                 JOIN pg_class t ON t.oid = c.conrelid \
                 JOIN pg_namespace n ON n.oid = t.relnamespace \
                 JOIN pg_class r ON r.oid = c.confrelid \
                 CROSS JOIN LATERAL unnest(c.conkey, c.confkey) WITH ORDINALITY k(col, ref, n) \
                 JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.col \
                 JOIN pg_attribute b ON b.attrelid = r.oid AND b.attnum = k.ref \
                 WHERE c.contype = 'f' AND n.nspname = {scope} AND t.relname = {name} \
                 ORDER BY c.conname, k.n"
            ),
        ),
        Engine::Sqlite => (
            format!(
                "SELECT i.name, \
                        CASE WHEN i.origin = 'pk' THEN 'PRIMARY' WHEN i.\"unique\" THEN 'UNIQUE' ELSE 'INDEX' END, \
                        COALESCE(c.name, '(expression)') \
                 FROM pragma_index_list({name}) i JOIN pragma_index_info(i.name) c \
                 ORDER BY i.seq, c.seqno"
            ),
            // A reference without a column means the primary key
            format!(
                "SELECT 'fk_' || {name} || '_' || f.\"from\", f.\"from\", f.\"table\", \
                        COALESCE(f.\"to\", (SELECT p.name FROM pragma_table_info(f.\"table\") p \
                                            WHERE p.pk = f.seq + 1)), \
                        f.on_delete, f.on_update \
                 FROM pragma_foreign_key_list({name}) f ORDER BY f.id, f.seq"
            ),
        ),
    };
    let indexes = group_indexes(&session.rows(&index_sql).await?);
    let foreign_keys = session.rows(&key_sql).await?;

    Ok(TableStructure {
        columns: columns
            .into_iter()
            .enumerate()
            .map(|(i, c)| ColumnInfo {
                name: c.name,
                data_type: c.data_type,
                is_nullable: c.nullable,
                is_primary_key: c.key_position.is_some(),
                default_value: c.default_value,
                extra: c.extra,
                ordinal_position: i + 1,
            })
            .collect(),
        indexes,
        foreign_keys: foreign_keys
            .iter()
            .map(|r| ForeignKeyInfo {
                name: text(&r[0]).into(),
                column: text(&r[1]).into(),
                ref_table: text(&r[2]).into(),
                ref_column: text(&r[3]).into(),
                on_delete: optional(&r[4]),
                on_update: optional(&r[5]),
            })
            .collect(),
    })
}

const PG_RULE: &str = "WHEN 'a' THEN 'NO ACTION' WHEN 'r' THEN 'RESTRICT' WHEN 'c' THEN 'CASCADE' \
                       WHEN 'n' THEN 'SET NULL' WHEN 'd' THEN 'SET DEFAULT'";

// ── CREATE statements ───────────────────────────────────────────────

/// The statements that recreate a table or view, in the order to run them.
#[derive(Default)]
pub struct CreateScript {
    pub is_view: bool,
    /// Types and sequences the table needs
    pub before: Vec<String>,
    pub create: String,
    /// Indexes, triggers and sequence positions, to run once the rows are in
    pub after: Vec<String>,
    /// To run once every table exists
    pub foreign_keys: Vec<String>,
}

/// Needs a session that works in the database of the table, so that names in
/// it need no prefix.
pub async fn create_script(session: &mut Session, table: &str) -> Result<CreateScript, DbError> {
    let engine = session.engine;
    let name = engine.ident(table);
    let literal = engine.text(table);
    let mut script =
        CreateScript { is_view: is_view(session, None, table).await?, ..Default::default() };

    match engine {
        Engine::MySql => {
            let rows = session.rows(&format!("SHOW CREATE TABLE {name}")).await?;
            script.create = rows.first().map(|r| text(&r[1]).into()).ok_or_else(|| no_table(table))?;
        }
        Engine::Sqlite => {
            let rows = session
                .rows(&format!(
                    "SELECT type, sql FROM sqlite_master \
                     WHERE tbl_name = {literal} COLLATE NOCASE AND sql IS NOT NULL ORDER BY rowid"
                ))
                .await?;
            for row in rows {
                match text(&row[0]) {
                    "table" | "view" => script.create = text(&row[1]).into(),
                    _ => script.after.push(text(&row[1]).into()),
                }
            }
        }
        Engine::Postgres => postgres_script(session, table, &mut script).await?,
    }
    Ok(script)
}

async fn postgres_script(
    session: &mut Session,
    table: &str,
    script: &mut CreateScript,
) -> Result<(), DbError> {
    let engine = session.engine;
    let name = engine.ident(table);
    let rows = session
        .rows(&format!(
            "SELECT c.oid::text, c.relkind::text, to_jsonb(c)->>'relispartition' FROM pg_class c \
             WHERE c.relname = {} AND c.relnamespace = current_schema()::regnamespace \
               AND c.relkind IN ('r', 'p', 'v', 'm', 'f')",
            engine.text(table)
        ))
        .await?;
    let row = rows.first().ok_or_else(|| no_table(table))?;
    let oid = text(&row[0]).to_string();
    match (text(&row[1]), text(&row[2])) {
        ("v" | "m", _) => {
            let sql = format!("SELECT pg_get_viewdef({oid}::oid, true)");
            let rows = session.rows(&sql).await?;
            let query = text(&rows[0][0]).trim().trim_end_matches(';').to_string();
            let kind = if text(&row[1]) == "m" { "MATERIALIZED VIEW" } else { "VIEW" };
            script.create = format!("CREATE {kind} {name} AS\n{query}");
        }
        ("p" | "f", _) | (_, "true") => {
            return Err(format!(
                "\"{table}\" is a partitioned or foreign table. Use pg_dump to export it."
            )
            .into())
        }
        _ => {}
    }

    if script.create.is_empty() {
        let types = session
            .rows(&format!(
                "SELECT format_type(e.oid, NULL), string_agg(quote_literal(l.enumlabel), ', ' ORDER BY l.enumsortorder) \
                 FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid \
                 JOIN pg_type e ON e.oid IN (t.oid, t.typelem) AND e.typtype = 'e' \
                 JOIN pg_enum l ON l.enumtypid = e.oid \
                 WHERE a.attrelid = {oid} AND NOT a.attisdropped GROUP BY e.oid ORDER BY e.oid"
            ))
            .await?;
        for row in types {
            script.before.push(format!(
                "DO $badami$ BEGIN CREATE TYPE {} AS ENUM ({}); \
                 EXCEPTION WHEN duplicate_object THEN NULL; END $badami$",
                text(&row[0]),
                text(&row[1])
            ));
        }

        let mut lines = Vec::new();
        for column in table_columns(session, None, table).await? {
            let mut line = format!("{} {}", engine.ident(&column.name), column.data_type);
            let default = column.default_value.as_deref();
            match (column.extra.as_deref(), default) {
                (Some("identity"), _) => {
                    let when = if column.identity { "ALWAYS" } else { "BY DEFAULT" };
                    line.push_str(&format!(" GENERATED {when} AS IDENTITY"));
                }
                (Some("generated"), Some(value)) => {
                    line.push_str(&format!(" GENERATED ALWAYS AS ({value}) STORED"));
                }
                (_, Some(value)) => line.push_str(&format!(" DEFAULT {value}")),
                _ => {}
            }
            if !column.nullable {
                line.push_str(" NOT NULL");
            }
            lines.push(line);
        }
        let constraints = session
            .rows(&format!(
                "SELECT quote_ident(conname), contype::text, pg_get_constraintdef(oid) FROM pg_constraint \
                 WHERE conrelid = {oid} AND contype IN ('p', 'u', 'c', 'x', 'f') ORDER BY contype <> 'p', conname"
            ))
            .await?;
        for row in constraints {
            let constraint = format!("CONSTRAINT {} {}", text(&row[0]), text(&row[2]));
            if text(&row[1]) == "f" {
                script.foreign_keys.push(format!("ALTER TABLE {name} ADD {constraint}"));
            } else {
                lines.push(constraint);
            }
        }
        script.create = format!("CREATE TABLE {name} (\n  {}\n)", lines.join(",\n  "));

        // Sequences behind serial ('a') and identity ('i') columns
        let sequences = session
            .rows(&format!(
                "SELECT s.oid::regclass::text, a.attname, d.deptype::text FROM pg_depend d \
                 JOIN pg_class s ON s.oid = d.objid AND s.relkind = 'S' \
                 JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid \
                 WHERE d.refobjid = {oid} AND d.deptype IN ('a', 'i')"
            ))
            .await?;
        for row in sequences {
            let (sequence, column) = (text(&row[0]), text(&row[1]));
            if text(&row[2]) == "a" {
                script.before.push(format!("CREATE SEQUENCE IF NOT EXISTS {sequence}"));
                script.after.push(format!(
                    "ALTER SEQUENCE {sequence} OWNED BY {name}.{}",
                    engine.ident(column)
                ));
            }
            let state =
                session.rows(&format!("SELECT last_value::text, is_called FROM {sequence}")).await?;
            script.after.push(format!(
                "SELECT setval(pg_get_serial_sequence({}, {}), {}, {})",
                engine.text(&name),
                engine.text(column),
                text(&state[0][0]),
                truthy(&state[0][1])
            ));
        }
    }

    let indexes = session
        .rows(&format!(
            "SELECT pg_get_indexdef(i.indexrelid, 0, true) FROM pg_index i WHERE i.indrelid = {oid} \
             AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = i.indexrelid AND c.contype <> 'f') \
             ORDER BY i.indexrelid"
        ))
        .await?;
    script.after.extend(indexes.iter().map(|r| text(&r[0]).to_string()));
    Ok(())
}

// ── Changing the schema ─────────────────────────────────────────────

fn locked(e: DbError) -> DbError {
    e.explain_lock("table", "It was not changed.")
}

pub async fn execute_ddl(
    op: &OpGuard,
    database: Option<&str>,
    statements: &[String],
) -> Result<DdlResult, DbError> {
    let mut session = Session::dedicated(op, database).await?;
    session.limit_lock_wait().await?;
    for (executed, sql) in statements.iter().enumerate() {
        match session.exec(sql).await {
            Ok(_) => {}
            Err(e) if e.kind == ErrorKind::Other => {
                return Ok(DdlResult { executed, error: Some(locked(e).message) })
            }
            Err(e) => return Err(e),
        }
    }
    Ok(DdlResult { executed: statements.len(), error: None })
}

pub async fn drop_table(
    op: &OpGuard,
    database: Option<&str>,
    table: &str,
) -> Result<(), DbError> {
    let mut session = Session::dedicated(op, database).await?;
    session.limit_lock_wait().await?;
    let view = is_view(&mut session, database, table).await?;
    let kind = if view { "VIEW" } else { "TABLE" };
    let name = session.engine.table(database, table);
    session.exec(&format!("DROP {kind} {name}")).await.map(|_| ()).map_err(locked)
}

pub async fn truncate_table(
    op: &OpGuard,
    database: Option<&str>,
    table: &str,
) -> Result<(), DbError> {
    let mut session = Session::dedicated(op, database).await?;
    session.limit_lock_wait().await?;
    let command = match session.engine {
        Engine::Sqlite => "DELETE FROM",
        _ => "TRUNCATE TABLE",
    };
    let name = session.engine.table(database, table);
    session.exec(&format!("{command} {name}")).await.map(|_| ()).map_err(locked)
}

// ── ER schema ───────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct ErColumnInfo {
    pub name: String,
    pub data_type: String,
    pub is_primary_key: bool,
    pub is_nullable: bool,
}

#[derive(Debug, Serialize)]
pub struct ErForeignKey {
    pub column: String,
    pub ref_table: String,
    pub ref_column: String,
}

#[derive(Debug, Serialize)]
pub struct ErTableInfo {
    pub name: String,
    pub columns: Vec<ErColumnInfo>,
    pub foreign_keys: Vec<ErForeignKey>,
}

/// All tables with their columns and relations.
pub async fn er_schema(
    op: &OpGuard,
    database: Option<&str>,
) -> Result<Vec<ErTableInfo>, DbError> {
    let mut session = Session::pooled(op).await?;
    let scope = scope(session.engine, database);
    // Both queries return the table name first and are sorted by it
    let (column_sql, key_sql) = match session.engine {
        Engine::MySql => (
            format!(
                "SELECT c.TABLE_NAME, c.COLUMN_NAME, c.COLUMN_TYPE, c.COLUMN_KEY = 'PRI', c.IS_NULLABLE = 'YES' \
                 FROM information_schema.COLUMNS c JOIN information_schema.TABLES t \
                   ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME \
                 WHERE c.TABLE_SCHEMA = {scope} AND t.TABLE_TYPE = 'BASE TABLE' \
                 ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION"
            ),
            format!(
                "SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME \
                 FROM information_schema.KEY_COLUMN_USAGE \
                 WHERE TABLE_SCHEMA = {scope} AND REFERENCED_TABLE_NAME IS NOT NULL \
                 ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION"
            ),
        ),
        Engine::Postgres => (
            format!(
                "SELECT c.relname, a.attname, format_type(a.atttypid, a.atttypmod), \
                        COALESCE(a.attnum = ANY(i.indkey), false), NOT a.attnotnull \
                 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
                 LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped \
                 LEFT JOIN pg_index i ON i.indrelid = c.oid AND i.indisprimary \
                 WHERE n.nspname = {scope} AND c.relkind IN ('r', 'p') ORDER BY c.relname, a.attnum"
            ),
            format!(
                "SELECT t.relname, a.attname, r.relname, b.attname FROM pg_constraint c \
                 JOIN pg_class t ON t.oid = c.conrelid \
                 JOIN pg_namespace n ON n.oid = t.relnamespace \
                 JOIN pg_class r ON r.oid = c.confrelid \
                 CROSS JOIN LATERAL unnest(c.conkey, c.confkey) WITH ORDINALITY k(col, ref, n) \
                 JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.col \
                 JOIN pg_attribute b ON b.attrelid = r.oid AND b.attnum = k.ref \
                 WHERE c.contype = 'f' AND n.nspname = {scope} ORDER BY t.relname, c.conname, k.n"
            ),
        ),
        Engine::Sqlite => (
            "SELECT m.name, c.name, c.type, c.pk > 0, c.\"notnull\" = 0 \
             FROM sqlite_master m JOIN pragma_table_info(m.name) c \
             WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY m.name, c.cid"
                .into(),
            "SELECT m.name, f.\"from\", f.\"table\", \
                    COALESCE(f.\"to\", (SELECT p.name FROM pragma_table_info(f.\"table\") p WHERE p.pk = f.seq + 1)) \
             FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) f \
             WHERE m.type = 'table' ORDER BY m.name, f.id, f.seq"
                .into(),
        ),
    };

    let mut tables: Vec<ErTableInfo> = Vec::new();
    for row in session.rows(&column_sql).await? {
        let name = text(&row[0]);
        if tables.last().is_none_or(|t| t.name != name) {
            tables.push(ErTableInfo {
                name: name.into(),
                columns: Vec::new(),
                foreign_keys: Vec::new(),
            });
        }
        if !row[1].is_null() {
            tables.last_mut().expect("just added").columns.push(ErColumnInfo {
                name: text(&row[1]).into(),
                data_type: text(&row[2]).into(),
                is_primary_key: truthy(&row[3]),
                is_nullable: truthy(&row[4]),
            });
        }
    }
    for row in session.rows(&key_sql).await? {
        if let Some(table) = tables.iter_mut().find(|t| t.name == text(&row[0])) {
            table.foreign_keys.push(ErForeignKey {
                column: text(&row[1]).into(),
                ref_table: text(&row[2]).into(),
                ref_column: text(&row[3]).into(),
            });
        }
    }
    Ok(tables)
}

// ── Commands ────────────────────────────────────────────────────────

#[tauri::command]
pub async fn dbc_list_databases(
    app: AppHandle,
    state: tauri::State<'_, DbClientState>,
    pool_id: String,
) -> Result<Vec<DatabaseEntry>, String> {
    let op = state.begin(&pool_id, None)?;
    op.run(list_databases(&op)).await.map_err(|e| report(&app, &op, e))
}

#[tauri::command]
pub async fn dbc_list_tables(
    app: AppHandle,
    state: tauri::State<'_, DbClientState>,
    pool_id: String,
    database: Option<String>,
) -> Result<Vec<TableInfo>, String> {
    let op = state.begin(&pool_id, None)?;
    op.run(list_tables(&op, database.as_deref())).await.map_err(|e| report(&app, &op, e))
}

#[tauri::command]
pub async fn dbc_get_table_structure(
    app: AppHandle,
    state: tauri::State<'_, DbClientState>,
    pool_id: String,
    database: Option<String>,
    table: String,
) -> Result<TableStructure, String> {
    let op = state.begin(&pool_id, None)?;
    op.run(table_structure(&op, database.as_deref(), &table))
        .await
        .map_err(|e| report(&app, &op, e))
}

#[tauri::command]
pub async fn dbc_get_create_statement(
    app: AppHandle,
    state: tauri::State<'_, DbClientState>,
    pool_id: String,
    database: Option<String>,
    table: String,
) -> Result<String, String> {
    let op = state.begin(&pool_id, None)?;
    let work = async {
        let mut session = Session::dedicated(&op, database.as_deref()).await?;
        create_script(&mut session, &table).await
    };
    let script = op.run(work).await.map_err(|e| report(&app, &op, e))?;
    let CreateScript { before, create, after, foreign_keys, .. } = script;
    let after = after.into_iter().filter(|s| !s.starts_with("SELECT setval"));
    let parts = before.into_iter().chain([create]).chain(after).chain(foreign_keys);
    Ok(parts.collect::<Vec<_>>().join(";\n\n"))
}

#[tauri::command]
pub async fn dbc_execute_ddl(
    app: AppHandle,
    state: tauri::State<'_, DbClientState>,
    pool_id: String,
    database: Option<String>,
    statements: Vec<String>,
) -> Result<DdlResult, String> {
    let op = state.begin(&pool_id, None)?;
    op.run(execute_ddl(&op, database.as_deref(), &statements))
        .await
        .map_err(|e| report(&app, &op, e))
}

#[tauri::command]
pub async fn dbc_drop_table(
    app: AppHandle,
    state: tauri::State<'_, DbClientState>,
    pool_id: String,
    database: Option<String>,
    table: String,
) -> Result<(), String> {
    let op = state.begin(&pool_id, None)?;
    op.run(drop_table(&op, database.as_deref(), &table)).await.map_err(|e| report(&app, &op, e))
}

#[tauri::command]
pub async fn dbc_truncate_table(
    app: AppHandle,
    state: tauri::State<'_, DbClientState>,
    pool_id: String,
    database: Option<String>,
    table: String,
) -> Result<(), String> {
    let op = state.begin(&pool_id, None)?;
    op.run(truncate_table(&op, database.as_deref(), &table))
        .await
        .map_err(|e| report(&app, &op, e))
}

#[tauri::command]
pub async fn dbc_get_er_schema(
    app: AppHandle,
    state: tauri::State<'_, DbClientState>,
    pool_id: String,
    database: Option<String>,
) -> Result<Vec<ErTableInfo>, String> {
    let op = state.begin(&pool_id, None)?;
    op.run(er_schema(&op, database.as_deref())).await.map_err(|e| report(&app, &op, e))
}

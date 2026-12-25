use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::AppHandle;

use super::db_connection::{report, DbClientState, OpGuard};
use super::db_schema::{primary_key, table_columns, TableColumn};
use super::db_session::{DbColumn, DbError, ErrorKind, Event, Flow, Session};
use super::db_sql::{can_return_rows, escape_like, first_word, Engine, ValueClass};

// ── Running SQL ─────────────────────────────────────────────────────

#[derive(Debug, Clone, Default, Serialize)]
pub struct StatementResult {
    pub index: usize,
    pub columns: Option<Vec<DbColumn>>,
    pub rows: Vec<Vec<JsonValue>>,
    pub truncated: bool,
    pub rows_affected: Option<u64>,
    pub duration_ms: u64,
    pub error: Option<String>,
    pub cancelled: bool,
}

/// Run one statement and collect what it returns. A stored procedure can
/// return several result sets.
async fn run_statement(
    session: &mut Session,
    sql: &str,
    max_rows: usize,
) -> Result<Vec<StatementResult>, DbError> {
    let engine = session.engine;
    let first = first_word(sql, engine);
    let changes_rows =
        matches!(first.as_str(), "INSERT" | "UPDATE" | "DELETE" | "REPLACE" | "MERGE");
    let mut results: Vec<StatementResult> = Vec::new();
    let mut current = StatementResult::default();
    session
        .stream(sql, &mut |event| {
            match event {
                Event::Columns(columns) => current.columns = Some(columns),
                Event::Row(_) if current.rows.len() >= max_rows => {
                    current.truncated = true;
                    return Ok(Flow::Skip);
                }
                Event::Row(row) => current.rows.push(row),
                Event::End { affected } => {
                    let mut result = std::mem::take(&mut current);
                    if result.columns.is_none() || changes_rows {
                        result.rows_affected = Some(affected);
                    }
                    // CALL ends with a status that says nothing by itself
                    let only_status = result.columns.is_none() && affected == 0;
                    if results.is_empty() || !only_status {
                        results.push(result);
                    }
                }
            }
            Ok(Flow::Continue)
        })
        .await?;

    if let [result] = results.as_mut_slice() {
        let procedure = matches!(first.as_str(), "CALL" | "EXECUTE");
        if result.columns.is_none() && !procedure && can_return_rows(sql, engine) {
            // The statement worked, so failing to describe it is no reason to report an error
            result.columns = Some(session.describe(sql).await.unwrap_or_default());
            if !changes_rows {
                result.rows_affected = None;
            }
        }
    }
    for result in &mut results {
        if let Some(columns) = &mut result.columns {
            session.name_types(columns).await.ok();
        }
    }
    Ok(results)
}

/// Returns whether changes were undone because the script left a transaction open.
pub async fn run_script(
    op: &OpGuard,
    database: Option<&str>,
    statements: &[String],
    max_rows: usize,
    on_result: &(dyn Fn(StatementResult) + Sync),
) -> Result<bool, DbError> {
    let current = AtomicUsize::new(0);
    let work = async {
        let mut session = Session::scripting(op, database).await?;
        for (index, sql) in statements.iter().enumerate() {
            current.store(index, Ordering::Relaxed);
            let start = Instant::now();
            let duration_ms = |start: Instant| start.elapsed().as_millis() as u64;
            match run_statement(&mut session, sql, max_rows).await {
                Ok(results) => {
                    let duration_ms = duration_ms(start);
                    for result in results {
                        on_result(StatementResult { index, duration_ms, ..result });
                    }
                }
                Err(e) if e.kind == ErrorKind::Other => {
                    on_result(StatementResult {
                        index,
                        duration_ms: duration_ms(start),
                        error: Some(e.message),
                        ..Default::default()
                    });
                    break;
                }
                Err(e) => return Err(e),
            }
        }
        let open = session.tx.open;
        session.rollback().await;
        Ok(open)
    };
    match op.run(work).await {
        Err(e) if e.kind == ErrorKind::Cancelled => {
            on_result(StatementResult {
                index: current.load(Ordering::Relaxed),
                cancelled: true,
                ..Default::default()
            });
            Ok(false)
        }
        result => result,
    }
}

// ── Reading a table ─────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FilterOperator {
    Equals,
    NotEquals,
    Contains,
    StartsWith,
    Gt,
    Lt,
    IsNull,
    IsNotNull,
}

#[derive(Debug, Deserialize)]
pub struct Filter {
    pub column: String,
    pub operator: FilterOperator,
    pub value: String,
}

#[derive(Debug, Deserialize)]
pub struct Sort {
    pub column: String,
    pub descending: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableQuery {
    pub pool_id: String,
    pub database: Option<String>,
    pub table: String,
    pub filter: Option<Filter>,
    pub sort: Option<Sort>,
    pub page: u64,
    pub page_size: u64,
    pub operation_id: String,
}

#[derive(Debug, Serialize)]
pub struct TablePage {
    pub columns: Vec<DbColumn>,
    pub rows: Vec<Vec<JsonValue>>,
    pub total_rows: Option<u64>,
    pub primary_key: Vec<String>,
    pub duration_ms: u64,
}

/// Counting every row of a huge table can take minutes
const COUNT_TIME: Duration = Duration::from_secs(3);

fn column<'a>(columns: &'a [TableColumn], name: &str) -> Result<&'a TableColumn, DbError> {
    columns
        .iter()
        .find(|c| c.name == name)
        .ok_or_else(|| format!("The column \"{name}\" does not exist. Refresh the table.").into())
}

fn filter_sql(
    engine: Engine,
    columns: &[TableColumn],
    filter: &Filter,
) -> Result<String, DbError> {
    let column = column(columns, &filter.column)?;
    let name = engine.ident(&column.name);
    let as_text = match engine {
        _ if column.is_text => name.clone(),
        Engine::MySql => format!("CAST({name} AS CHAR)"),
        _ => format!("CAST({name} AS TEXT)"),
    };
    let like = |pattern: String| {
        let operator = if engine == Engine::Postgres { "ILIKE" } else { "LIKE" };
        format!("{as_text} {operator} {} ESCAPE '!'", engine.text(&pattern))
    };
    let compare = |operator: &str| {
        // These Postgres types have no equality
        let left = match column.type_name.as_str() {
            "JSON" | "XML" if engine == Engine::Postgres => &as_text,
            _ => &name,
        };
        engine
            .filter_literal(column.class, &filter.value)
            .map(|value| format!("{left} {operator} {value}"))
    };
    Ok(match filter.operator {
        FilterOperator::Equals => compare("=")?,
        FilterOperator::NotEquals => compare("<>")?,
        FilterOperator::Gt => compare(">")?,
        FilterOperator::Lt => compare("<")?,
        FilterOperator::Contains => like(format!("%{}%", escape_like(&filter.value))),
        FilterOperator::StartsWith => like(format!("{}%", escape_like(&filter.value))),
        FilterOperator::IsNull => format!("{name} IS NULL"),
        FilterOperator::IsNotNull => format!("{name} IS NOT NULL"),
    })
}

pub async fn table_page(op: &OpGuard, query: &TableQuery) -> Result<TablePage, DbError> {
    let start = Instant::now();
    let mut session = Session::pooled(op).await?;
    let engine = session.engine;
    let database = query.database.as_deref().filter(|d| !d.is_empty());
    let columns = table_columns(&mut session, database, &query.table).await?;
    let key: Vec<_> = primary_key(&columns).iter().map(|c| c.name.clone()).collect();

    let table = engine.table(database, &query.table);
    let filter = match &query.filter {
        Some(filter) => format!(" WHERE {}", filter_sql(engine, &columns, filter)?),
        None => String::new(),
    };
    // The key as last resort keeps rows from moving between pages
    let mut order = Vec::new();
    if let Some(sort) = &query.sort {
        let direction = if sort.descending { "DESC" } else { "ASC" };
        let name = engine.ident(&column(&columns, &sort.column)?.name);
        order.push(format!("{name} {direction}"));
    }
    let sorted = query.sort.as_ref().map(|s| &s.column);
    order.extend(key.iter().filter(|k| Some(*k) != sorted).map(|k| engine.ident(k)));
    let order = match order.is_empty() {
        true => String::new(),
        false => format!(" ORDER BY {}", order.join(", ")),
    };
    let names: Vec<_> = columns.iter().map(|c| engine.ident(&c.name)).collect();
    let offset = query.page.saturating_sub(1).saturating_mul(query.page_size);
    let rows = session
        .rows(&format!(
            "SELECT {} FROM {table}{filter}{order} LIMIT {} OFFSET {offset}",
            names.join(", "),
            query.page_size
        ))
        .await?;

    let found = rows.len() as u64;
    let last_page = found < query.page_size && (found > 0 || offset == 0);
    let total_rows = if last_page {
        Some(offset + found)
    } else {
        let sql = format!("SELECT COUNT(*) FROM {table}{filter}");
        session.count_within(&sql, COUNT_TIME).await?
    };

    Ok(TablePage {
        columns: columns
            .into_iter()
            .map(|c| DbColumn { name: c.name, type_name: c.type_name })
            .collect(),
        rows,
        total_rows,
        primary_key: key,
        duration_ms: start.elapsed().as_millis() as u64,
    })
}

// ── Changing rows ───────────────────────────────────────────────────

#[derive(Debug, Clone, Deserialize)]
pub struct ColumnValue {
    pub column: String,
    pub value: JsonValue,
}

#[derive(Debug, Deserialize)]
pub struct RowUpdate {
    pub key: Vec<ColumnValue>,
    pub set: Vec<ColumnValue>,
}

#[derive(Debug, Default, Deserialize)]
pub struct TableChanges {
    pub updates: Vec<RowUpdate>,
    pub inserts: Vec<Vec<ColumnValue>>,
    pub deletes: Vec<Vec<ColumnValue>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ChangeKind {
    Update,
    Insert,
    Delete,
}

#[derive(Debug, Serialize)]
pub struct TableChangeError {
    pub message: String,
    pub kind: Option<ChangeKind>,
    pub index: Option<usize>,
}

#[derive(Debug, Serialize)]
pub struct ChangeResult {
    pub rows_affected: u64,
}

/// Make MySQL refuse a value that does not fit, whatever the server settings,
/// instead of storing something else.
pub async fn use_strict_mode(session: &mut Session) -> Result<(), DbError> {
    if session.engine == Engine::MySql {
        session.exec("SET SESSION sql_mode = CONCAT(@@sql_mode, ',STRICT_ALL_TABLES')").await?;
    }
    Ok(())
}

fn key_sql(
    engine: Engine,
    columns: &[TableColumn],
    key: &[ColumnValue],
) -> Result<String, DbError> {
    let expected = primary_key(columns);
    if expected.is_empty() {
        return Err("This table has no primary key, so its rows can't be told apart.".into());
    }
    let mut parts = Vec::with_capacity(expected.len());
    for column in expected {
        let part = key.iter().find(|k| k.column == column.name).ok_or_else(|| {
            format!("The value of the key column \"{}\" is missing. Refresh the table.", column.name)
        })?;
        let name = engine.ident(&column.name);
        parts.push(match &part.value {
            JsonValue::Null => format!("{name} IS NULL"),
            // Text and numbers differ here, and the value no longer tells which it was
            JsonValue::String(s) if column.class == ValueClass::Untyped => {
                format!("CAST({name} AS TEXT) = {}", engine.text(s))
            }
            value => format!("{name} = {}", engine.literal(column.class, value)),
        });
    }
    Ok(parts.join(" AND "))
}

fn change_sql(
    engine: Engine,
    table: &str,
    columns: &[TableColumn],
    change: Change,
) -> Result<String, DbError> {
    let literal = |v: &ColumnValue| -> Result<String, DbError> {
        Ok(engine.literal(column(columns, &v.column)?.class, &v.value))
    };
    Ok(match change {
        Change::Delete(key) => {
            format!("DELETE FROM {table} WHERE {}", key_sql(engine, columns, key)?)
        }
        Change::Update(update) => {
            let mut set = Vec::with_capacity(update.set.len());
            for value in &update.set {
                set.push(format!("{} = {}", engine.ident(&value.column), literal(value)?));
            }
            if set.is_empty() {
                return Err("There is nothing to change in this row.".into());
            }
            let key = key_sql(engine, columns, &update.key)?;
            format!("UPDATE {table} SET {} WHERE {key}", set.join(", "))
        }
        Change::Insert([]) if engine == Engine::MySql => format!("INSERT INTO {table} () VALUES ()"),
        Change::Insert([]) => format!("INSERT INTO {table} DEFAULT VALUES"),
        Change::Insert(values) => {
            let names: Vec<_> = values.iter().map(|v| engine.ident(&v.column)).collect();
            let values = values.iter().map(literal).collect::<Result<Vec<_>, _>>()?;
            format!("INSERT INTO {table} ({}) VALUES ({})", names.join(", "), values.join(", "))
        }
    })
}

#[derive(Clone, Copy)]
enum Change<'a> {
    Update(&'a RowUpdate),
    Insert(&'a [ColumnValue]),
    Delete(&'a [ColumnValue]),
}

/// The change that a failure belongs to
type Failed = Option<(ChangeKind, usize)>;

async fn apply_in_transaction(
    session: &mut Session,
    database: Option<&str>,
    table: &str,
    changes: &TableChanges,
    failed: &mut Failed,
) -> Result<u64, DbError> {
    let engine = session.engine;
    let columns = table_columns(session, database, table).await?;
    use_strict_mode(session).await?;
    session.exec(if engine == Engine::Sqlite { "BEGIN IMMEDIATE" } else { "BEGIN" }).await?;

    // Deletes first, so that a new row can take over the key of a deleted one
    let deletes = changes.deletes.iter().map(|k| Change::Delete(k)).enumerate();
    let updates = changes.updates.iter().map(Change::Update).enumerate();
    let inserts = changes.inserts.iter().map(|v| Change::Insert(v)).enumerate();
    let name = engine.table(database, table);
    let mut total = 0;
    for (index, change) in deletes.chain(updates).chain(inserts) {
        let kind = match change {
            Change::Delete(_) => ChangeKind::Delete,
            Change::Update(_) => ChangeKind::Update,
            Change::Insert(_) => ChangeKind::Insert,
        };
        *failed = Some((kind, index));
        // MySQL counts matched rows here, also when a value stays the same:
        // the driver always connects with CLIENT_FOUND_ROWS.
        let affected = session.exec(&change_sql(engine, &name, &columns, change)?).await?;
        if kind != ChangeKind::Insert && affected != 1 {
            return Err(match affected {
                0 => "This row no longer exists or its key was changed. Refresh the table.".into(),
                n => format!("This would change {n} rows instead of one.").into(),
            });
        }
        total += affected;
    }
    *failed = None;
    session.exec("COMMIT").await?;
    Ok(total)
}

pub async fn apply_changes(
    op: &OpGuard,
    database: Option<&str>,
    table: &str,
    changes: &TableChanges,
) -> Result<ChangeResult, (DbError, Failed)> {
    let database = database.filter(|d| !d.is_empty());
    let mut failed = None;
    let work = async {
        // The table is named in full, so the usual search path of a Postgres
        // user can stay as it is for triggers
        let mut session = Session::dedicated(op, None).await?;
        session.limit_lock_wait().await?;
        let result =
            apply_in_transaction(&mut session, database, table, changes, &mut failed).await;
        match result {
            Ok(total) => Ok(total),
            Err(e) => {
                let outcome = match changes.updates.is_empty() && changes.inserts.is_empty() {
                    true => "Nothing was deleted.",
                    false => "Nothing was saved, and your edits are kept.",
                };
                let mut e = e.explain_lock("data", outcome);
                if !session.rollback().await {
                    e.message.push_str(
                        " This table does not support transactions, so earlier changes were kept. \
                         Refresh to see them.",
                    );
                }
                Err(e)
            }
        }
    };
    let result = op.run(work).await;
    match result {
        Ok(rows_affected) => Ok(ChangeResult { rows_affected }),
        Err(e) => {
            let failed = failed.filter(|_| e.kind == ErrorKind::Other);
            Err((e, failed))
        }
    }
}

// ── Commands ────────────────────────────────────────────────────────

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn dbc_run_script(
    app: AppHandle,
    state: tauri::State<'_, DbClientState>,
    pool_id: String,
    database: Option<String>,
    statements: Vec<String>,
    max_rows: usize,
    operation_id: String,
    on_result: Channel<StatementResult>,
) -> Result<(), String> {
    let op = state.begin(&pool_id, Some(operation_id))?;
    let send = |result| {
        on_result.send(result).ok();
    };
    let undone = run_script(&op, database.as_deref(), &statements, max_rows, &send)
        .await
        .map_err(|e| report(&app, &op, e))?;
    if undone {
        return Err("The script left a transaction open, so its changes were undone. \
                    End it with COMMIT to keep them."
            .into());
    }
    Ok(())
}

#[tauri::command]
pub async fn dbc_table_page(
    app: AppHandle,
    state: tauri::State<'_, DbClientState>,
    query: TableQuery,
) -> Result<TablePage, String> {
    let op = state.begin(&query.pool_id, Some(query.operation_id.clone()))?;
    op.run(table_page(&op, &query)).await.map_err(|e| report(&app, &op, e))
}

#[tauri::command]
pub async fn dbc_apply_changes(
    app: AppHandle,
    state: tauri::State<'_, DbClientState>,
    pool_id: String,
    database: Option<String>,
    table: String,
    changes: TableChanges,
) -> Result<ChangeResult, TableChangeError> {
    let op = state
        .begin(&pool_id, None)
        .map_err(|message| TableChangeError { message, kind: None, index: None })?;
    apply_changes(&op, database.as_deref(), &table, &changes).await.map_err(|(e, failed)| {
        TableChangeError {
            message: report(&app, &op, e),
            kind: failed.map(|(kind, _)| kind),
            index: failed.map(|(_, index)| index),
        }
    })
}

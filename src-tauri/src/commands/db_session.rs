//! One connection to a database server and what flows through it.
//!
//! All SQL goes out unprepared, so every engine answers with its own text form
//! of a value and pooled connections keep no statement state.

use futures_util::stream::BoxStream;
use futures_util::StreamExt;
use rusqlite::types::ValueRef as SqliteValue;
use rusqlite::{InterruptHandle, OpenFlags};
use serde::Serialize;
use serde_json::Value as JsonValue;
use sqlx::mysql::{MySqlConnectOptions, MySqlConnection, MySqlDatabaseError, MySqlRow};
use sqlx::pool::PoolConnection;
use sqlx::postgres::{PgConnectOptions, PgConnection, PgDatabaseError, PgRow};
use sqlx::{Column, ConnectOptions, Either, Executor, MySql, Postgres, Row, TypeInfo, ValueRef};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio::task::block_in_place;
use tokio::time::Instant;

use super::db_connection::{DbPool, Operation};
use super::db_sql::{first_word, hex, words, Engine};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// How long to read past the last wanted row before asking the server to stop
const DRAIN_TIME: Duration = Duration::from_secs(1);

// ── Errors ──────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorKind {
    Other,
    Cancelled,
    /// Took longer than the caller allowed
    TimedOut,
    /// The connection broke. The server may be gone too.
    Suspect,
    /// The server is gone
    Lost,
}

#[derive(Debug)]
pub struct DbError {
    pub kind: ErrorKind,
    pub message: String,
    /// Gave up waiting for a lock of another session
    pub locked: bool,
}

impl DbError {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into(), locked: false }
    }

    pub fn cancelled(_cause: impl Sized) -> Self {
        Self::new(ErrorKind::Cancelled, "Cancelled")
    }

    fn suspect(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Suspect, message)
    }

    /// Say what a lock means here, instead of the short text of the server.
    pub fn explain_lock(mut self, thing: &str, outcome: &str) -> Self {
        if self.locked {
            self.message = format!(
                "Another session holds a lock on this {thing}. {outcome} \
                 Try again when that session is done."
            );
        }
        self
    }
}

impl From<String> for DbError {
    fn from(message: String) -> Self {
        Self::new(ErrorKind::Other, message)
    }
}

impl From<&str> for DbError {
    fn from(message: &str) -> Self {
        message.to_string().into()
    }
}

impl From<rusqlite::Error> for DbError {
    fn from(e: rusqlite::Error) -> Self {
        use rusqlite::ErrorCode::{DatabaseBusy, DatabaseLocked};
        let locked = matches!(e.sqlite_error_code(), Some(DatabaseBusy | DatabaseLocked));
        Self { locked, ..e.to_string().into() }
    }
}

impl From<sqlx::Error> for DbError {
    fn from(e: sqlx::Error) -> Self {
        use sqlx::Error::*;
        let e = match e {
            Database(e) => e,
            PoolTimedOut => {
                return Self::suspect("No free connection. Wait for running queries or stop one.")
            }
            Io(e) => return Self::suspect(e.to_string()),
            Tls(e) => return Self::suspect(e.to_string()),
            Protocol(e) => return Self::suspect(e),
            PoolClosed | WorkerCrashed => return Self::suspect(e.to_string()),
            other => return other.to_string().into(),
        };
        let mut message = e.message().to_string();
        let mut broken = false;
        let mut locked = false;
        if let Some(e) = e.try_downcast_ref::<PgDatabaseError>() {
            for extra in [e.detail(), e.hint()].into_iter().flatten() {
                message = format!("{message}\n{extra}");
            }
            broken = e.code().starts_with("08") || matches!(e.code(), "57P01" | "57P02" | "57P03");
            locked = e.code() == "55P03";
        } else if let Some(e) = e.try_downcast_ref::<MySqlDatabaseError>() {
            broken = matches!(e.number(), 1053 | 1927 | 4031);
            locked = e.number() == 1205;
        }
        let kind = if broken { ErrorKind::Suspect } else { ErrorKind::Other };
        Self { kind, message, locked }
    }
}

// ── Cancelling ──────────────────────────────────────────────────────

/// A connection as the server knows it.
#[derive(Clone)]
pub enum KillTarget {
    MySql(Arc<MySqlConnectOptions>, u64),
    Postgres(Arc<PgConnectOptions>, i64),
    Sqlite(Arc<InterruptHandle>),
}

impl KillTarget {
    /// Stop the running statement. Uses its own connection, because the ones in
    /// the pool can all be busy.
    pub async fn kill(&self) -> Result<(), String> {
        let result = match self {
            KillTarget::MySql(options, id) => match options.connect().await {
                Ok(mut conn) => {
                    let result = conn.execute(format!("KILL QUERY {id}").as_str()).await;
                    match result {
                        // The connection already ended
                        Err(sqlx::Error::Database(e))
                            if e.try_downcast_ref::<MySqlDatabaseError>()
                                .is_some_and(|e| e.number() == 1094) =>
                        {
                            Ok(())
                        }
                        other => other.map(|_| ()),
                    }
                }
                Err(e) => Err(e),
            },
            KillTarget::Postgres(options, pid) => match options.connect().await {
                Ok(mut conn) => conn
                    .execute(format!("SELECT pg_cancel_backend({pid})").as_str())
                    .await
                    .map(|_| ()),
                Err(e) => Err(e),
            },
            KillTarget::Sqlite(handle) => {
                handle.interrupt();
                Ok(())
            }
        };
        result.map_err(|e| format!("Could not stop the query: {}", DbError::from(e).message))
    }
}

// ── Transactions ────────────────────────────────────────────────────

/// Whether a transaction is open, worked out from the statements that ran. No
/// server offers a check that every user is allowed to use.
pub struct TxState {
    engine: Engine,
    pub open: bool,
    autocommit: bool,
}

impl TxState {
    pub fn new(engine: Engine) -> Self {
        Self { engine, open: false, autocommit: true }
    }

    pub fn after(&mut self, sql: &str) {
        let mut words = words(sql, self.engine);
        let first = words.next().unwrap_or_default();
        let mut has = |word: &str| words.any(|w| w == word);
        match first.as_str() {
            "BEGIN" => self.open = true,
            "START" => self.open |= has("TRANSACTION"),
            "COMMIT" | "END" => self.open = false,
            "ROLLBACK" | "ABORT" => self.open &= has("TO"),
            "PREPARE" if self.engine == Engine::Postgres => self.open &= !has("TRANSACTION"),
            "SET" if self.engine == Engine::MySql => {
                if has("AUTOCOMMIT") {
                    let value = sql.trim_end_matches(|c: char| c == ';' || c.is_whitespace());
                    let off = value.ends_with('0') || value.to_ascii_uppercase().ends_with("OFF");
                    self.autocommit = !off;
                    self.open &= off;
                }
            }
            // These commit on their own in MySQL
            "ALTER" | "ANALYZE" | "CREATE" | "DROP" | "FLUSH" | "GRANT" | "INSTALL" | "LOCK"
            | "OPTIMIZE" | "RENAME" | "REPAIR" | "RESET" | "REVOKE" | "TRUNCATE" | "UNINSTALL"
            | "UNLOCK"
                if self.engine == Engine::MySql =>
            {
                self.open &= words.next().as_deref() == Some("TEMPORARY")
            }
            _ => self.open |= self.engine == Engine::MySql && !self.autocommit,
        }
    }
}

/// Whether stopping the statement early leaves nothing undone.
fn only_reads(sql: &str, engine: Engine) -> bool {
    let mut words = words(sql, engine);
    match words.next().as_deref() {
        Some("SELECT" | "TABLE" | "VALUES" | "SHOW") => true,
        Some("WITH") => {
            !words.any(|w| matches!(w.as_str(), "INSERT" | "UPDATE" | "DELETE" | "MERGE"))
        }
        _ => false,
    }
}

// ── Sessions ────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DbColumn {
    pub name: String,
    pub type_name: String,
}

pub enum Event {
    /// Start of a result set. Only sent when it has rows.
    Columns(Vec<DbColumn>),
    Row(Vec<JsonValue>),
    /// End of a result set, or a statement without one
    End { affected: u64 },
}

#[derive(PartialEq, Eq)]
pub enum Flow {
    Continue,
    /// Enough rows of this result set
    Skip,
}

pub type Sink<'a> = &'a mut (dyn FnMut(Event) -> Result<Flow, DbError> + Send);

enum Conn {
    MySql(Box<MySqlConnection>),
    MySqlPooled(PoolConnection<MySql>),
    Postgres(Box<PgConnection>),
    PostgresPooled(PoolConnection<Postgres>),
    Sqlite(rusqlite::Connection),
}

pub struct Session {
    /// Set until dropped
    conn: Option<Conn>,
    pub engine: Engine,
    pub tx: TxState,
    op: Arc<Operation>,
    target: KillTarget,
    /// A late cancel request could hit the next user of this connection
    tainted: bool,
}

/// Opens an existing file only: a mistyped path must not look like an empty database.
pub fn open_sqlite_file(path: &Path) -> rusqlite::Result<rusqlite::Connection> {
    // libsql panics when SQLite was started by anyone else before it
    #[allow(deprecated)] // The replacement is async
    drop(libsql::Database::open(":memory:"));
    let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    rusqlite::Connection::open_with_flags(path, flags)
}

impl Session {
    /// A connection from the pool, for reading with qualified names. Must not
    /// be used for anything that changes the session.
    pub async fn pooled(op: &Arc<Operation>) -> Result<Self, DbError> {
        let open = async {
            Ok(match &op.connection.pool {
                DbPool::MySql(pool) => {
                    Self::mysql(op, Conn::MySqlPooled(pool.acquire().await?), pool.connect_options())
                        .await?
                }
                DbPool::Postgres(pool) => {
                    let conn = Conn::PostgresPooled(pool.acquire().await?);
                    Self::postgres(op, conn, pool.connect_options()).await?
                }
                DbPool::Sqlite(path) => Self::sqlite(op, path)?,
            })
        };
        Self::opening(op, open).await
    }

    /// A connection of its own that works in `database` and is closed after
    /// use, so transactions and settings can't leak into other work.
    pub async fn dedicated(
        op: &Arc<Operation>,
        database: Option<&str>,
    ) -> Result<Self, DbError> {
        let database = database.filter(|d| !d.is_empty());
        let open = async {
            Ok(match &op.connection.pool {
                DbPool::MySql(pool) => {
                    let mut options = (*pool.connect_options()).clone();
                    if let Some(database) = database {
                        options = options.database(database);
                    }
                    let conn = Conn::MySql(Box::new(options.connect().await?));
                    Self::mysql(op, conn, Arc::new(options)).await?
                }
                DbPool::Postgres(pool) => {
                    let options = pool.connect_options();
                    let conn = Conn::Postgres(Box::new(options.connect().await?));
                    let mut session = Self::postgres(op, conn, options).await?;
                    if let Some(schema) = database {
                        let path = format!("SET search_path TO {}", session.engine.ident(schema));
                        session.exec(&path).await?;
                    }
                    session
                }
                DbPool::Sqlite(path) => Self::sqlite(op, path)?,
            })
        };
        Self::opening(op, open).await
    }

    /// A dedicated connection where other schemas stay visible after the chosen
    /// one, for SQL and triggers that use functions or types from there.
    pub async fn scripting(
        op: &Arc<Operation>,
        database: Option<&str>,
    ) -> Result<Self, DbError> {
        let schema = database.filter(|d| !d.is_empty());
        match (op.connection.engine(), schema) {
            (Engine::Postgres, Some(schema)) => {
                let mut session = Self::dedicated(op, None).await?;
                let first = session.engine.text(&session.engine.ident(schema));
                let sql = format!(
                    "SELECT set_config('search_path', \
                     concat_ws(', ', {first}, NULLIF(current_setting('search_path'), '')), false)"
                );
                session.exec(&sql).await?;
                Ok(session)
            }
            _ => Self::dedicated(op, database).await,
        }
    }

    /// Give up on a lock after a while. MySQL would wait up to a year for some
    /// and Postgres forever. SQLite waits 5 seconds by itself.
    pub async fn limit_lock_wait(&mut self) -> Result<(), DbError> {
        let sql = match self.engine {
            Engine::MySql => {
                "SET SESSION lock_wait_timeout = 10, SESSION innodb_lock_wait_timeout = 10"
            }
            Engine::Postgres => "SET lock_timeout = '10s'",
            Engine::Sqlite => return Ok(()),
        };
        self.exec(sql).await.map(|_| ())
    }

    async fn opening(
        op: &Operation,
        open: impl std::future::Future<Output = Result<Self, DbError>>,
    ) -> Result<Self, DbError> {
        // Boxed, as connecting takes far more space than anything after it
        let open = Box::pin(open);
        tokio::select! {
            _ = op.cancelled() => Err(DbError::cancelled(())),
            result = tokio::time::timeout(CONNECT_TIMEOUT, open) => {
                result.unwrap_or_else(|_| Err(DbError::suspect("The server did not respond.")))
            }
        }
    }

    async fn mysql(
        op: &Arc<Operation>,
        mut conn: Conn,
        options: Arc<MySqlConnectOptions>,
    ) -> Result<Self, DbError> {
        let mysql = conn.mysql().expect("a MySQL connection");
        let row = mysql.fetch_one("SELECT CONNECTION_ID()").await?;
        let id = text_of(row.try_get_unchecked(0)?).parse().unwrap_or_default();
        Ok(Self::new(op, Engine::MySql, conn, KillTarget::MySql(options, id)))
    }

    async fn postgres(
        op: &Arc<Operation>,
        mut conn: Conn,
        options: Arc<PgConnectOptions>,
    ) -> Result<Self, DbError> {
        let postgres = conn.postgres().expect("a Postgres connection");
        let row = postgres.fetch_one("SELECT pg_backend_pid()").await?;
        let pid = text_of(row.try_get_raw(0)?.as_bytes().ok()).parse().unwrap_or_default();
        Ok(Self::new(op, Engine::Postgres, conn, KillTarget::Postgres(options, pid)))
    }

    fn sqlite(op: &Arc<Operation>, path: &Path) -> Result<Self, DbError> {
        let conn = block_in_place(|| open_sqlite_file(path))?;
        let target = KillTarget::Sqlite(Arc::new(conn.get_interrupt_handle()));
        Ok(Self::new(op, Engine::Sqlite, Conn::Sqlite(conn), target))
    }

    fn new(op: &Arc<Operation>, engine: Engine, conn: Conn, target: KillTarget) -> Self {
        op.set_target(Some(target.clone()));
        Self {
            conn: Some(conn),
            engine,
            tx: TxState::new(engine),
            op: op.clone(),
            target,
            tainted: false,
        }
    }

    /// Run one statement and hand over what it returns.
    pub async fn stream(&mut self, sql: &str, sink: Sink<'_>) -> Result<(), DbError> {
        self.stream_within(sql, None, sink).await
    }

    async fn stream_within(
        &mut self,
        sql: &str,
        limit: Option<Duration>,
        sink: Sink<'_>,
    ) -> Result<(), DbError> {
        if self.op.is_cancelled() {
            self.op.set_target(None);
            return Err(DbError::cancelled(()));
        }
        // Stopping a statement breaks an open Postgres transaction
        let stoppable =
            only_reads(sql, self.engine) && !(self.engine == Engine::Postgres && self.tx.open);
        let stop = Stop { target: &self.target, limit, stoppable };
        let mut stopped = false;
        let conn = self.conn.as_mut().expect("set until dropped");
        let result = match conn {
            Conn::Sqlite(conn) => {
                let timer = limit.map(|limit| {
                    let target = self.target.clone();
                    tokio::spawn(async move {
                        tokio::time::sleep(limit).await;
                        target.kill().await.ok();
                    })
                });
                let result = block_in_place(|| sqlite_stream(conn, sql, sink));
                match timer {
                    Some(timer) if timer.is_finished() && result.is_err() => {
                        Err(DbError::new(ErrorKind::TimedOut, "Timed out"))
                    }
                    Some(timer) => {
                        timer.abort();
                        result
                    }
                    None => result,
                }
            }
            Conn::MySql(_) | Conn::MySqlPooled(_) => {
                let conn = conn.mysql().expect("checked");
                let rows = sqlx::raw_sql(sql).fetch_many(&mut *conn);
                let result = drive(rows, stop, &mut stopped, sink, mysql_columns, mysql_row, |r| {
                    r.rows_affected()
                })
                .await;
                if stopped {
                    // Takes the hit if the request arrives late
                    conn.execute("DO 0").await.ok();
                }
                result
            }
            Conn::Postgres(_) | Conn::PostgresPooled(_) => {
                let conn = conn.postgres().expect("checked");
                let rows = sqlx::raw_sql(sql).fetch_many(&mut *conn);
                let result = drive(rows, stop, &mut stopped, sink, pg_columns, pg_row, |r| {
                    r.rows_affected()
                })
                .await;
                if stopped {
                    conn.execute("SELECT 1").await.ok();
                }
                result
            }
        };
        // After a broken read, what is left on the wire is unknown
        self.tainted |= stopped || matches!(&result, Err(e) if e.kind == ErrorKind::Suspect);

        match &self.conn {
            Some(Conn::Sqlite(conn)) => self.tx.open = !conn.is_autocommit(),
            _ if result.is_ok() => self.tx.after(sql),
            _ => {}
        }
        if self.op.is_cancelled() {
            self.op.set_target(None);
            if result.is_err() {
                return Err(DbError::cancelled(()));
            }
        }
        result
    }

    /// Run a statement and return the number of affected rows.
    pub async fn exec(&mut self, sql: &str) -> Result<u64, DbError> {
        let mut total = 0;
        self.stream(sql, &mut |event| {
            if let Event::End { affected } = event {
                total += affected;
            }
            Ok(Flow::Continue)
        })
        .await?;
        Ok(total)
    }

    pub async fn rows(&mut self, sql: &str) -> Result<Vec<Vec<JsonValue>>, DbError> {
        self.rows_within(sql, None).await
    }

    async fn rows_within(
        &mut self,
        sql: &str,
        limit: Option<Duration>,
    ) -> Result<Vec<Vec<JsonValue>>, DbError> {
        let mut rows = Vec::new();
        self.stream_within(sql, limit, &mut |event| {
            if let Event::Row(row) = event {
                rows.push(row);
            }
            Ok(Flow::Continue)
        })
        .await?;
        Ok(rows)
    }

    /// The result of a `SELECT COUNT(*)`, or nothing when it takes too long.
    pub async fn count_within(
        &mut self,
        sql: &str,
        limit: Duration,
    ) -> Result<Option<u64>, DbError> {
        match self.rows_within(sql, Some(limit)).await {
            Ok(rows) => Ok(rows.first().and_then(|r| r[0].as_u64())),
            Err(e) if e.kind == ErrorKind::TimedOut => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// Run something after a cancellation, such as a rollback.
    async fn clean_up(&mut self, sql: &str) -> Result<Vec<Vec<JsonValue>>, DbError> {
        Ok(match self.conn.as_mut().expect("set until dropped") {
            Conn::Sqlite(conn) => {
                block_in_place(|| conn.execute_batch(sql))?;
                Vec::new()
            }
            conn @ (Conn::MySql(_) | Conn::MySqlPooled(_)) => {
                let conn = conn.mysql().expect("checked");
                conn.fetch_all(sql).await?.iter().map(mysql_row).collect()
            }
            conn => {
                let conn = conn.postgres().expect("checked");
                conn.fetch_all(sql).await?.iter().map(pg_row).collect()
            }
        })
    }

    /// Undo the open transaction. False when some changes could not be undone,
    /// because a MySQL table does not support transactions.
    pub async fn rollback(&mut self) -> bool {
        if !self.tx.open {
            return true;
        }
        self.tx.open = false;
        if self.clean_up("ROLLBACK").await.is_err() {
            // The server rolls back when the connection ends
            return true;
        }
        if self.engine != Engine::MySql {
            return true;
        }
        let warnings = self.clean_up("SHOW WARNINGS").await.unwrap_or_default();
        !warnings.iter().any(|w| w.get(1).and_then(JsonValue::as_u64) == Some(1196))
    }

    /// Return to a savepoint inside an open transaction.
    pub async fn rollback_to(&mut self, savepoint: &str) -> Result<(), DbError> {
        self.clean_up(&format!("ROLLBACK TO SAVEPOINT {savepoint}")).await.map(|_| ())
    }

    /// The columns a statement returns, without running it.
    pub async fn describe(&mut self, sql: &str) -> Result<Vec<DbColumn>, DbError> {
        Ok(match self.conn.as_mut().expect("set until dropped") {
            Conn::Sqlite(conn) => sqlite_columns(&conn.prepare(sql)?),
            conn @ (Conn::MySql(_) | Conn::MySqlPooled(_)) => {
                let statement = conn.mysql().expect("checked").prepare(sql).await?;
                sqlx::Statement::columns(&statement).iter().map(mysql_column).collect()
            }
            conn => {
                let statement = conn.postgres().expect("checked").prepare(sql).await?;
                sqlx::Statement::columns(&statement).iter().map(pg_column).collect()
            }
        })
    }

    /// Fill in the names of Postgres types that the driver does not know.
    pub async fn name_types(&mut self, columns: &mut [DbColumn]) -> Result<(), DbError> {
        let oids: Vec<_> =
            columns.iter().filter_map(|c| c.type_name.strip_prefix(UNKNOWN_OID)).collect();
        if oids.is_empty() {
            return Ok(());
        }
        let sql = format!(
            "SELECT oid::text, format_type(oid, NULL) FROM pg_type WHERE oid IN ({})",
            oids.join(", ")
        );
        for row in self.rows(&sql).await? {
            let name = format!("{UNKNOWN_OID}{}", text(&row[0]));
            for column in columns.iter_mut().filter(|c| c.type_name == name) {
                column.type_name = text(&row[1]).to_string();
            }
        }
        Ok(())
    }

    /// Send the data of a `COPY … FROM stdin` statement.
    pub async fn copy_in(&mut self, sql: &str, data: &[u8]) -> Result<(), DbError> {
        if self.op.is_cancelled() {
            self.op.set_target(None);
            return Err(DbError::cancelled(()));
        }
        let conn = self.conn.as_mut().and_then(Conn::postgres).ok_or("COPY needs Postgres.")?;
        let result = async {
            let mut copy = conn.copy_in_raw(sql).await?;
            for chunk in data.chunks(256 * 1024) {
                copy.send(chunk).await?;
            }
            copy.finish().await
        }
        .await;
        if self.op.is_cancelled() {
            self.op.set_target(None);
            return result.map(|_| ()).map_err(DbError::cancelled);
        }
        result.map(|_| ()).map_err(DbError::from)
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.op.set_target(None);
        // Checked after the target is gone: from here on nothing can be sent to
        // stop this connection, but a request can be on its way.
        if self.tainted || self.op.is_cancelled() {
            match self.conn.take() {
                Some(Conn::MySqlPooled(conn)) => drop(conn.detach()),
                Some(Conn::PostgresPooled(conn)) => drop(conn.detach()),
                _ => {}
            }
        }
    }
}

impl Conn {
    fn mysql(&mut self) -> Option<&mut MySqlConnection> {
        match self {
            Conn::MySql(c) => Some(c),
            Conn::MySqlPooled(c) => Some(c),
            _ => None,
        }
    }

    fn postgres(&mut self) -> Option<&mut PgConnection> {
        match self {
            Conn::Postgres(c) => Some(c),
            Conn::PostgresPooled(c) => Some(c),
            _ => None,
        }
    }
}

// ── Reading results ─────────────────────────────────────────────────

struct Stop<'a> {
    target: &'a KillTarget,
    limit: Option<Duration>,
    /// The statement can be stopped once enough rows arrived
    stoppable: bool,
}

async fn drive<Q, R>(
    mut stream: BoxStream<'_, Result<Either<Q, R>, sqlx::Error>>,
    stop: Stop<'_>,
    stopped: &mut bool,
    sink: Sink<'_>,
    columns: fn(&R) -> Vec<DbColumn>,
    values: fn(&R) -> Vec<JsonValue>,
    affected: fn(&Q) -> u64,
) -> Result<(), DbError> {
    let timer = tokio::time::sleep(stop.limit.unwrap_or_default());
    tokio::pin!(timer);
    let mut armed = stop.limit.is_some();
    let mut in_rows = false;
    let mut skipping = false;

    loop {
        let item = tokio::select! {
            biased;
            _ = &mut timer, if armed => {
                armed = false;
                *stopped = true;
                stop.target.kill().await?;
                continue;
            }
            item = stream.next() => item,
        };
        match item {
            None => return Ok(()),
            Some(Ok(Either::Right(_))) if skipping => {}
            Some(Ok(Either::Right(row))) => {
                if !in_rows {
                    in_rows = true;
                    sink(Event::Columns(columns(&row)))?;
                }
                if sink(Event::Row(values(&row)))? == Flow::Skip {
                    skipping = true;
                    if stop.stoppable {
                        armed = true;
                        timer.as_mut().reset(Instant::now() + DRAIN_TIME);
                    }
                }
            }
            Some(Ok(Either::Left(result))) => {
                sink(Event::End { affected: affected(&result) })?;
                in_rows = false;
                skipping = false;
            }
            Some(Err(_)) if *stopped && skipping => {
                sink(Event::End { affected: 0 })?;
                return Ok(());
            }
            Some(Err(_)) if *stopped => {
                return Err(DbError::new(ErrorKind::TimedOut, "Timed out"))
            }
            Some(Err(e)) => return Err(e.into()),
        }
    }
}

fn sqlite_stream(conn: &rusqlite::Connection, sql: &str, sink: Sink<'_>) -> Result<(), DbError> {
    let first = first_word(sql, Engine::Sqlite);
    if first.is_empty() {
        sink(Event::End { affected: 0 })?;
        return Ok(());
    }
    let mut statement = conn.prepare(sql)?;
    let count = statement.column_count();
    let writes = match first.as_str() {
        "INSERT" | "UPDATE" | "DELETE" | "REPLACE" => true,
        "WITH" => !statement.readonly(),
        _ => false,
    };
    let mut in_rows = false;
    let mut rows = statement.raw_query();
    while let Some(row) = rows.next()? {
        if !in_rows {
            in_rows = true;
            sink(Event::Columns(sqlite_columns(row.as_ref())))?;
        }
        let values = (0..count).map(|i| row.get_ref(i).map(sqlite_value));
        if sink(Event::Row(values.collect::<Result<_, _>>()?))? == Flow::Skip {
            break;
        }
    }
    drop(rows);
    // After any other statement `changes` still has an older count
    let affected = if writes { conn.changes() } else { 0 };
    sink(Event::End { affected })?;
    Ok(())
}

// ── Values ──────────────────────────────────────────────────────────

/// Text of a value from a catalog query. NULL is empty.
pub fn text(value: &JsonValue) -> &str {
    value.as_str().unwrap_or_default()
}

fn text_of(bytes: Option<&[u8]>) -> String {
    String::from_utf8_lossy(bytes.unwrap_or_default()).into_owned()
}

/// A whole number, as text when JavaScript would round it.
fn integer<T: Into<i128> + Copy + ToString>(value: T) -> JsonValue {
    const MAX_SAFE: i128 = (1 << 53) - 1;
    let wide: i128 = value.into();
    if (-MAX_SAFE..=MAX_SAFE).contains(&wide) {
        JsonValue::from(wide as i64)
    } else {
        JsonValue::String(value.to_string())
    }
}

/// A floating point number, as text for NaN and infinity.
fn float(value: f64, original: impl FnOnce() -> String) -> JsonValue {
    serde_json::Number::from_f64(value).map_or_else(|| original().into(), JsonValue::Number)
}

fn integer_text(value: &str) -> JsonValue {
    value.parse::<i128>().map_or_else(|_| value.into(), integer)
}

fn float_text(value: &str) -> JsonValue {
    value.parse().map_or_else(|_| value.into(), |f| float(f, || value.to_string()))
}

fn mysql_column(column: &sqlx::mysql::MySqlColumn) -> DbColumn {
    let type_name = match column.type_info().name() {
        // Holds any number up to 127
        "BOOLEAN" => "TINYINT(1)",
        name => name,
    };
    DbColumn { name: column.name().into(), type_name: type_name.into() }
}

fn mysql_columns(row: &MySqlRow) -> Vec<DbColumn> {
    row.columns().iter().map(mysql_column).collect()
}

fn mysql_row(row: &MySqlRow) -> Vec<JsonValue> {
    let value = |(i, column): (usize, &sqlx::mysql::MySqlColumn)| {
        let Ok(Some(bytes)) = row.try_get_unchecked::<Option<&[u8]>, _>(i) else {
            return JsonValue::Null;
        };
        mysql_value(column.type_info().name(), bytes)
    };
    row.columns().iter().enumerate().map(value).collect()
}

fn mysql_value(type_name: &str, bytes: &[u8]) -> JsonValue {
    match type_name {
        "BIT" => integer(bytes.iter().fold(0u64, |n, b| n << 8 | u64::from(*b))),
        "BINARY" | "VARBINARY" | "TINYBLOB" | "BLOB" | "MEDIUMBLOB" | "LONGBLOB" | "GEOMETRY" => {
            format!("0x{}", hex(bytes)).into()
        }
        name => {
            let value = String::from_utf8_lossy(bytes);
            match name {
                "FLOAT" | "DOUBLE" => float_text(&value),
                "BOOLEAN" | "YEAR" => integer_text(&value),
                _ if name.contains("INT") => integer_text(&value),
                _ => value.into(),
            }
        }
    }
}

/// Stands in for the name of a type until `name_types` looks it up
const UNKNOWN_OID: &str = "oid:";

fn pg_column(column: &sqlx::postgres::PgColumn) -> DbColumn {
    let info = column.type_info();
    let type_name = match (info.name(), info.oid()) {
        ("?", Some(oid)) => format!("{UNKNOWN_OID}{}", oid.0),
        // The server puts an underscore before the name of an array type
        (name, _) => match name.strip_prefix('_') {
            Some(element) => format!("{element}[]"),
            None => name.to_string(),
        },
    };
    DbColumn { name: column.name().into(), type_name }
}

fn pg_columns(row: &PgRow) -> Vec<DbColumn> {
    row.columns().iter().map(pg_column).collect()
}

fn pg_row(row: &PgRow) -> Vec<JsonValue> {
    let value = |(i, column): (usize, &sqlx::postgres::PgColumn)| {
        let raw = match row.try_get_raw(i) {
            Ok(raw) if !raw.is_null() => raw,
            _ => return JsonValue::Null,
        };
        let value = String::from_utf8_lossy(raw.as_bytes().unwrap_or_default());
        match column.type_info().name() {
            "BOOL" => (value == "t").into(),
            "INT2" | "INT4" | "INT8" | "OID" => integer_text(&value),
            "FLOAT4" | "FLOAT8" => float_text(&value),
            _ => value.into(),
        }
    };
    row.columns().iter().enumerate().map(value).collect()
}

fn sqlite_columns(statement: &rusqlite::Statement) -> Vec<DbColumn> {
    let column = |c: &rusqlite::Column| DbColumn {
        name: c.name().into(),
        type_name: c.decl_type().unwrap_or_default().to_ascii_uppercase(),
    };
    statement.columns().iter().map(column).collect()
}

fn sqlite_value(value: SqliteValue) -> JsonValue {
    match value {
        SqliteValue::Null => JsonValue::Null,
        SqliteValue::Integer(i) => integer(i),
        SqliteValue::Real(f) => float(f, || {
            if f > 0.0 { "Infinity".into() } else { "-Infinity".into() }
        }),
        SqliteValue::Text(t) => String::from_utf8_lossy(t).into(),
        SqliteValue::Blob(b) => format!("0x{}", hex(b)).into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn numbers_that_javascript_would_round_are_text() {
        assert_eq!(integer_text("9007199254740991"), json!(9007199254740991i64));
        assert_eq!(integer_text("9007199254740992"), json!("9007199254740992"));
        assert_eq!(integer_text("18446744073709551615"), json!("18446744073709551615"));
        assert_eq!(float_text("NaN"), json!("NaN"));
        assert_eq!(float_text("-Infinity"), json!("-Infinity"));
        assert_eq!(mysql_value("BIT", &[1, 2]), json!(258));
        assert_eq!(mysql_value("INT UNSIGNED", b"200"), json!(200));
        assert_eq!(mysql_value("DECIMAL", b"1.50"), json!("1.50"));
        assert_eq!(mysql_value("DATE", b"0000-00-00"), json!("0000-00-00"));
    }

    fn open_after(engine: Engine, statements: &[&str]) -> bool {
        let mut tx = TxState::new(engine);
        statements.iter().for_each(|s| tx.after(s));
        tx.open
    }

    #[test]
    fn follows_transactions() {
        use Engine::*;
        assert!(open_after(Postgres, &["BEGIN", "CREATE TABLE a (x int)"]));
        assert!(open_after(Postgres, &["START TRANSACTION", "ROLLBACK TO SAVEPOINT a"]));
        assert!(!open_after(Postgres, &["BEGIN", "SELECT 1", "ROLLBACK"]));
        assert!(!open_after(MySql, &["START TRANSACTION", "INSERT INTO a VALUES (1)", "CREATE TABLE b (x int)"]));
        assert!(open_after(MySql, &["BEGIN", "CREATE TEMPORARY TABLE b (x int)"]));
        assert!(open_after(MySql, &["SET autocommit = 0;", "UPDATE a SET x = 1"]));
        assert!(!open_after(MySql, &["SET autocommit=0", "UPDATE a SET x = 1", "SET autocommit=1"]));
    }
}

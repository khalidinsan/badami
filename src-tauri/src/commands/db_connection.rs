use serde::{Deserialize, Serialize};
use sqlx::{
    mysql::{MySqlConnectOptions, MySqlPoolOptions, MySqlSslMode},
    postgres::{PgConnectOptions, PgPoolOptions, PgSslMode},
    ConnectOptions, MySqlPool, PgPool,
};
use std::collections::HashMap;
use std::future::Future;
use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::sync::watch;

use super::db_session::{open_sqlite_file, DbError, ErrorKind, KillTarget};
use super::db_sql::Engine;
use super::ssh_tunnel::{SshTunnel, SshTunnelParams};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a cancelled statement may take to stop before it is abandoned
const CANCEL_GRACE: Duration = Duration::from_secs(5);

// ── State ───────────────────────────────────────────────────────────

pub enum DbPool {
    MySql(MySqlPool),
    Postgres(PgPool),
    Sqlite(PathBuf),
}

pub struct DbConnection {
    pub id: String,
    pub pool: DbPool,
    /// The database named in the connection settings
    pub default_database: Option<String>,
    pub(super) tunnel: Option<SshTunnel>,
}

impl DbConnection {
    pub fn engine(&self) -> Engine {
        match self.pool {
            DbPool::MySql(_) => Engine::MySql,
            DbPool::Postgres(_) => Engine::Postgres,
            DbPool::Sqlite(_) => Engine::Sqlite,
        }
    }

    /// Whether the server still accepts connections, or why not.
    async fn check(&self) -> Result<(), String> {
        let connect = async {
            match &self.pool {
                DbPool::MySql(p) => p.connect_options().connect().await.map(|_| ()),
                DbPool::Postgres(p) => p.connect_options().connect().await.map(|_| ()),
                DbPool::Sqlite(_) => Ok(()),
            }
        };
        match tokio::time::timeout(CONNECT_TIMEOUT, connect).await {
            Ok(result) => result.map_err(|e| DbError::from(e).message),
            Err(_) => Err("The server did not respond.".into()),
        }
    }
}

#[derive(Default)]
struct Registry {
    connections: Mutex<HashMap<String, Arc<DbConnection>>>,
    /// Running operations by operation id
    operations: Mutex<HashMap<String, Arc<Operation>>>,
}

#[derive(Default)]
pub struct DbClientState(Arc<Registry>);

impl DbClientState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn insert(&self, connection: DbConnection) {
        let id = connection.id.clone();
        let old = self.0.connections.lock().unwrap().insert(id, Arc::new(connection));
        if let Some(old) = old {
            self.close(old);
        }
    }

    /// Start work on a connection. It ends when the returned guard is dropped.
    pub fn begin(&self, pool_id: &str, operation_id: Option<String>) -> Result<OpGuard, String> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let connection = self.0.connections.lock().unwrap().get(pool_id).cloned();
        let connection = connection.ok_or("Not connected. Reconnect and try again.")?;
        let id = operation_id
            .unwrap_or_else(|| format!("internal-{}", NEXT.fetch_add(1, Ordering::Relaxed)));
        let operation = Arc::new(Operation {
            connection,
            cancel: watch::Sender::new(false),
            done: watch::Sender::new(false),
            target: Mutex::new(None),
        });
        self.0.operations.lock().unwrap().insert(id.clone(), operation.clone());
        Ok(OpGuard { operation, id, registry: self.0.clone() })
    }

    pub async fn cancel(&self, operation_id: &str) -> Result<(), String> {
        let operation = self.0.operations.lock().unwrap().get(operation_id).cloned();
        match operation {
            Some(operation) => operation.stop().await,
            None => Ok(()),
        }
    }

    /// Stop what still runs on a connection that left the registry, then close
    /// it. Runs in the background: a dead server must not hold up the caller.
    fn close(&self, connection: Arc<DbConnection>) {
        let running: Vec<_> = {
            let operations = self.0.operations.lock().unwrap();
            let on_this = |op: &&Arc<Operation>| Arc::ptr_eq(&op.connection, &connection);
            operations.values().filter(on_this).cloned().collect()
        };
        tokio::spawn(async move {
            for operation in running {
                operation.stop().await.ok();
            }
            match &connection.pool {
                DbPool::MySql(p) => p.close().await,
                DbPool::Postgres(p) => p.close().await,
                DbPool::Sqlite(_) => {}
            }
        });
    }
}

// ── Operations ──────────────────────────────────────────────────────

/// One running command. It can be cancelled, also on the server.
pub struct Operation {
    pub connection: Arc<DbConnection>,
    cancel: watch::Sender<bool>,
    done: watch::Sender<bool>,
    /// What to stop on the server. Unset once the work saw the cancellation,
    /// so its clean-up is left alone.
    target: Mutex<Option<KillTarget>>,
}

impl Operation {
    pub fn is_cancelled(&self) -> bool {
        *self.cancel.borrow()
    }

    pub async fn cancelled(&self) {
        // Fails only when the sender is gone, and `self` owns it
        self.cancel.subscribe().wait_for(|c| *c).await.ok();
    }

    pub fn set_target(&self, target: Option<KillTarget>) {
        *self.target.lock().unwrap() = target;
    }

    async fn stop(&self) -> Result<(), String> {
        self.cancel.send_replace(true);
        // A request that arrives between two statements stops nothing, so
        // repeat it until the operation noticed.
        for _ in 0..10 {
            let target = self.target.lock().unwrap().clone();
            if let Some(target) = target {
                match tokio::time::timeout(CONNECT_TIMEOUT, target.kill()).await {
                    Ok(result) => result?,
                    Err(_) => return Err("The server did not respond to the cancel request.".into()),
                }
            }
            let mut done = self.done.subscribe();
            let finished = done.wait_for(|d| *d);
            if tokio::time::timeout(Duration::from_millis(500), finished).await.is_ok() {
                break;
            }
        }
        Ok(())
    }

    /// Resolves when a cancelled statement does not stop.
    async fn unresponsive(&self) {
        self.cancelled().await;
        loop {
            tokio::time::sleep(CANCEL_GRACE).await;
            if self.target.lock().unwrap().is_some() {
                return;
            }
        }
    }
}

pub struct OpGuard {
    operation: Arc<Operation>,
    id: String,
    registry: Arc<Registry>,
}

impl Deref for OpGuard {
    type Target = Arc<Operation>;
    fn deref(&self) -> &Arc<Operation> {
        &self.operation
    }
}

impl Drop for OpGuard {
    fn drop(&mut self) {
        self.operation.done.send_replace(true);
        let mut operations = self.registry.operations.lock().unwrap();
        if operations.get(&self.id).is_some_and(|op| Arc::ptr_eq(op, &self.operation)) {
            operations.remove(&self.id);
        }
    }
}

impl OpGuard {
    /// Run the work of this operation. Tells a cancelled statement and a lost
    /// connection apart from ordinary errors.
    pub async fn run<T>(
        &self,
        work: impl Future<Output = Result<T, DbError>>,
    ) -> Result<T, DbError> {
        let (error, suspect) = tokio::select! {
            result = work => match result {
                Ok(value) => return Ok(value),
                Err(e) if self.is_cancelled() => (DbError::cancelled(e), false),
                Err(e) => { let suspect = e.kind == ErrorKind::Suspect; (e, suspect) }
            },
            _ = self.unresponsive() => (DbError::cancelled(""), true),
        };
        if !suspect {
            return Err(error);
        }
        let Err(reason) = self.connection.check().await else { return Err(error) };

        let mut connections = self.registry.connections.lock().unwrap();
        let id = &self.connection.id;
        if connections.get(id).is_some_and(|c| Arc::ptr_eq(c, &self.connection)) {
            connections.remove(id);
        }
        let tunnel_error = self.connection.tunnel.as_ref().and_then(SshTunnel::last_error);
        let reason = tunnel_error.unwrap_or(reason);
        let message = format!("The connection to the database was lost. {reason}");
        Err(DbError::new(ErrorKind::Lost, message))
    }
}

#[derive(Clone, Serialize)]
struct ConnectionLost<'a> {
    pool_id: &'a str,
    error: &'a str,
}

/// The message for the UI. Also announces a lost connection.
pub fn report(app: &AppHandle, op: &OpGuard, error: DbError) -> String {
    if error.kind == ErrorKind::Lost {
        let payload = ConnectionLost { pool_id: &op.connection.id, error: &error.message };
        app.emit("dbc-connection-lost", payload).ok();
    }
    error.message
}

// ── Param / Result types ────────────────────────────────────────────

#[derive(Default, Deserialize)]
pub struct ConnectParams {
    pub connection_id: String,
    pub engine: String,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub database_name: Option<String>,
    pub username: Option<String>,
    pub password: Option<String>,
    pub sqlite_file_path: Option<String>,
    // SSL
    pub use_ssl: Option<bool>,
    pub ssl_mode: Option<String>,
    pub ssl_ca_path: Option<String>,
    pub ssl_cert_path: Option<String>,
    pub ssl_key_path: Option<String>,
    pub ssh_tunnel: Option<SshTunnelParams>,
}

#[derive(Debug, Serialize)]
pub struct ConnectionTestResult {
    pub success: bool,
    pub message: String,
    pub latency_ms: u64,
}

// ── Connecting ──────────────────────────────────────────────────────

fn non_empty(value: &Option<String>) -> Option<&str> {
    value.as_deref().filter(|v| !v.is_empty())
}

/// The selected SSL mode. With SSL off, still encrypt when the server offers it.
fn ssl_mode(params: &ConnectParams) -> &str {
    if params.use_ssl == Some(true) {
        params.ssl_mode.as_deref().unwrap_or("prefer")
    } else {
        "prefer"
    }
}

fn mysql_options(
    params: &ConnectParams,
    host: &str,
    port: u16,
) -> Result<MySqlConnectOptions, String> {
    let mut options = MySqlConnectOptions::new()
        .host(host)
        .port(port)
        .username(non_empty(&params.username).unwrap_or("root"))
        .ssl_mode(match ssl_mode(params) {
            "prefer" => MySqlSslMode::Preferred,
            "require" => MySqlSslMode::Required,
            "verify-ca" => MySqlSslMode::VerifyCa,
            "verify-full" => MySqlSslMode::VerifyIdentity,
            other => return Err(format!("Unsupported SSL mode: {other}")),
        })
        // Keep the settings of the server. The driver would change what `||`
        // means and show every TIMESTAMP in UTC.
        .pipes_as_concat(false)
        .no_engine_subsitution(false)
        .timezone(None);
    if let Some(password) = non_empty(&params.password) {
        options = options.password(password);
    }
    if let Some(database) = non_empty(&params.database_name) {
        options = options.database(database);
    }
    if params.use_ssl == Some(true) {
        if let Some(path) = non_empty(&params.ssl_ca_path) {
            options = options.ssl_ca(path);
        }
        if let Some(path) = non_empty(&params.ssl_cert_path) {
            options = options.ssl_client_cert(path);
        }
        if let Some(path) = non_empty(&params.ssl_key_path) {
            options = options.ssl_client_key(path);
        }
    }
    Ok(options)
}

fn postgres_options(
    params: &ConnectParams,
    host: &str,
    port: u16,
) -> Result<PgConnectOptions, String> {
    let mut options = PgConnectOptions::new_without_pgpass()
        .host(host)
        .port(port)
        .username(non_empty(&params.username).unwrap_or("postgres"))
        .ssl_mode(match ssl_mode(params) {
            "prefer" => PgSslMode::Prefer,
            "require" => PgSslMode::Require,
            "verify-ca" => PgSslMode::VerifyCa,
            "verify-full" => PgSslMode::VerifyFull,
            other => return Err(format!("Unsupported SSL mode: {other}")),
        });
    if let Some(password) = non_empty(&params.password) {
        options = options.password(password);
    }
    if let Some(database) = non_empty(&params.database_name) {
        options = options.database(database);
    }
    if params.use_ssl == Some(true) {
        if let Some(path) = non_empty(&params.ssl_ca_path) {
            options = options.ssl_root_cert(path);
        }
        if let Some(path) = non_empty(&params.ssl_cert_path) {
            options = options.ssl_client_cert(path);
        }
        if let Some(path) = non_empty(&params.ssl_key_path) {
            options = options.ssl_client_key(path);
        }
    }
    Ok(options)
}

pub(super) async fn open_sqlite(params: &ConnectParams) -> Result<DbPool, String> {
    let path = Path::new(non_empty(&params.sqlite_file_path).ok_or("Choose a SQLite file first.")?);
    if !path.is_file() {
        return Err(format!("There is no file at {}.", path.display()));
    }
    let path = path.to_path_buf();
    let file = path.clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_sqlite_file(&file)?;
        conn.query_row("SELECT COUNT(*) FROM sqlite_master", [], |_| Ok(()))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("Could not open the SQLite file: {e}"))?;
    Ok(DbPool::Sqlite(path))
}

/// Open a pool, going through an SSH tunnel when one is configured. The tunnel
/// must be kept alive for as long as the pool is in use.
async fn open_pool(
    app: AppHandle,
    mut params: ConnectParams,
    max_connections: u32,
) -> Result<(DbPool, Option<SshTunnel>), String> {
    let default_port = match params.engine.as_str() {
        "mysql" | "mariadb" => 3306,
        "postgresql" => 5432,
        "sqlite" => return Ok((open_sqlite(&params).await?, None)),
        other => return Err(format!("Unsupported engine: {other}")),
    };
    let mut host = non_empty(&params.host).unwrap_or("localhost").to_string();
    let mut port = params.port.unwrap_or(default_port);

    let tunnel = match params.ssh_tunnel.take() {
        // The driver checks the certificate against the host it dials, which
        // is loopback here, so this could only ever fail.
        Some(_) if ssl_mode(&params) == "verify-full" => {
            return Err(
                "SSL mode Verify Full can't check the hostname through an SSH tunnel. Use Verify CA instead."
                    .into(),
            )
        }
        Some(ssh) => {
            let tunnel = SshTunnel::open(app, ssh, host, port).await?;
            host = "127.0.0.1".into();
            port = tunnel.local_port;
            Some(tunnel)
        }
        None => None,
    };

    match open_server(&params, &host, port, max_connections).await {
        Ok(pool) => Ok((pool, tunnel)),
        Err(e) => Err(tunnel.and_then(|t| t.last_error()).unwrap_or(e)),
    }
}

pub(super) async fn open_server(
    params: &ConnectParams,
    host: &str,
    port: u16,
    max_connections: u32,
) -> Result<DbPool, String> {
    if params.engine == "postgresql" {
        PgPoolOptions::new()
            .max_connections(max_connections)
            .acquire_timeout(CONNECT_TIMEOUT)
            .connect_with(postgres_options(params, host, port)?)
            .await
            .map(DbPool::Postgres)
            .map_err(|e| format!("PostgreSQL connection failed: {e}"))
    } else {
        MySqlPoolOptions::new()
            .max_connections(max_connections)
            .acquire_timeout(CONNECT_TIMEOUT)
            .connect_with(mysql_options(params, host, port)?)
            .await
            .map(DbPool::MySql)
            .map_err(|e| format!("MySQL connection failed: {e}"))
    }
}

// ── Commands ────────────────────────────────────────────────────────

#[tauri::command]
pub async fn dbc_connect(
    app: AppHandle,
    state: tauri::State<'_, DbClientState>,
    params: ConnectParams,
) -> Result<String, String> {
    let id = params.connection_id.clone();
    let default_database = non_empty(&params.database_name).map(String::from);
    let (pool, tunnel) = open_pool(app, params, 5).await?;
    state.insert(DbConnection { id: id.clone(), pool, default_database, tunnel });
    Ok(id)
}

#[tauri::command]
pub async fn dbc_disconnect(
    state: tauri::State<'_, DbClientState>,
    pool_id: String,
) -> Result<(), String> {
    let connection = state.0.connections.lock().unwrap().remove(&pool_id);
    if let Some(connection) = connection {
        state.close(connection);
    }
    Ok(())
}

/// Stop a running operation, also on the server.
#[tauri::command]
pub async fn dbc_cancel(
    state: tauri::State<'_, DbClientState>,
    operation_id: String,
) -> Result<(), String> {
    state.cancel(&operation_id).await
}

async fn test_connection(app: AppHandle, params: ConnectParams) -> Result<(), String> {
    let (pool, _tunnel) = open_pool(app, params, 1).await?;
    match pool {
        DbPool::MySql(p) => p.close().await,
        DbPool::Postgres(p) => p.close().await,
        DbPool::Sqlite(_) => {}
    }
    Ok(())
}

#[tauri::command]
pub async fn dbc_test_connection(
    app: AppHandle,
    params: ConnectParams,
) -> Result<ConnectionTestResult, String> {
    let start = std::time::Instant::now();
    let result = test_connection(app, params).await;
    let latency = start.elapsed().as_millis() as u64;

    match result {
        Ok(()) => Ok(ConnectionTestResult {
            success: true,
            message: "Connection successful".into(),
            latency_ms: latency,
        }),
        Err(msg) => Ok(ConnectionTestResult {
            success: false,
            message: msg,
            latency_ms: latency,
        }),
    }
}

#[tauri::command]
pub async fn dbc_is_connected(
    state: tauri::State<'_, DbClientState>,
    pool_id: String,
) -> Result<bool, String> {
    Ok(state.0.connections.lock().unwrap().contains_key(&pool_id))
}

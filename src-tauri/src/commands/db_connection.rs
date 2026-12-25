use serde::{Deserialize, Serialize};
use sqlx::{
    mysql::{MySqlConnectOptions, MySqlPoolOptions, MySqlSslMode},
    postgres::{PgConnectOptions, PgPoolOptions, PgSslMode},
    MySqlPool, PgPool,
};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tauri::AppHandle;
use tokio::sync::Mutex;

use super::ssh_tunnel::{SshTunnel, SshTunnelParams};

const ACQUIRE_TIMEOUT: Duration = Duration::from_secs(10);

// ── Pool enum ───────────────────────────────────────────────────────

pub enum DbPool {
    MySQL(MySqlPool),
    Postgres(PgPool),
    Sqlite(Arc<libsql::Database>),
}

impl DbPool {
    pub fn engine_name(&self) -> &'static str {
        match self {
            DbPool::MySQL(_) => "mysql",
            DbPool::Postgres(_) => "postgresql",
            DbPool::Sqlite(_) => "sqlite",
        }
    }
}

// ── State ───────────────────────────────────────────────────────────

pub struct DbClientState {
    pub pools: Arc<Mutex<HashMap<String, DbPool>>>,
    /// SSH tunnels keyed by the pool id they serve.
    tunnels: Mutex<HashMap<String, SshTunnel>>,
}

impl DbClientState {
    pub fn new() -> Self {
        Self {
            pools: Arc::new(Mutex::new(HashMap::new())),
            tunnels: Mutex::new(HashMap::new()),
        }
    }
}

// ── Param / Result types ────────────────────────────────────────────

#[derive(Deserialize)]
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
        });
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

async fn open_sqlite(params: &ConnectParams) -> Result<DbPool, String> {
    let path = params
        .sqlite_file_path
        .as_deref()
        .ok_or("SQLite file path is required")?;
    let db = libsql::Builder::new_local(path)
        .build()
        .await
        .map_err(|e| format!("SQLite connection failed: {e}"))?;
    // Verify connectivity
    let conn = db
        .connect()
        .map_err(|e| format!("SQLite connection failed: {e}"))?;
    let _ = conn.execute("PRAGMA foreign_keys=ON", ()).await;
    Ok(DbPool::Sqlite(Arc::new(db)))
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

    let result = if params.engine == "postgresql" {
        PgPoolOptions::new()
            .max_connections(max_connections)
            .acquire_timeout(ACQUIRE_TIMEOUT)
            .connect_with(postgres_options(&params, &host, port)?)
            .await
            .map(DbPool::Postgres)
            .map_err(|e| format!("PostgreSQL connection failed: {e}"))
    } else {
        MySqlPoolOptions::new()
            .max_connections(max_connections)
            .acquire_timeout(ACQUIRE_TIMEOUT)
            .connect_with(mysql_options(&params, &host, port)?)
            .await
            .map(DbPool::MySQL)
            .map_err(|e| format!("MySQL connection failed: {e}"))
    };

    match result {
        Ok(pool) => Ok((pool, tunnel)),
        Err(e) => Err(tunnel.and_then(|t| t.last_error()).unwrap_or(e)),
    }
}

// ── Commands ────────────────────────────────────────────────────────

#[tauri::command]
pub async fn dbc_connect(
    app: AppHandle,
    state: tauri::State<'_, DbClientState>,
    params: ConnectParams,
) -> Result<String, String> {
    let pool_id = params.connection_id.clone();
    let (pool, tunnel) = open_pool(app, params, 5).await?;

    state.pools.lock().await.insert(pool_id.clone(), pool);
    let mut tunnels = state.tunnels.lock().await;
    match tunnel {
        Some(tunnel) => tunnels.insert(pool_id.clone(), tunnel),
        None => tunnels.remove(&pool_id),
    };

    Ok(pool_id)
}

#[tauri::command]
pub async fn dbc_disconnect(
    state: tauri::State<'_, DbClientState>,
    pool_id: String,
) -> Result<(), String> {
    let mut pools = state.pools.lock().await;
    if let Some(pool) = pools.remove(&pool_id) {
        match pool {
            DbPool::MySQL(p) => p.close().await,
            DbPool::Postgres(p) => p.close().await,
            DbPool::Sqlite(_) => { /* Arc<Database> drops automatically */ }
        }
    }
    state.tunnels.lock().await.remove(&pool_id);
    Ok(())
}

async fn test_connection(app: AppHandle, params: ConnectParams) -> Result<(), String> {
    let (pool, _tunnel) = open_pool(app, params, 1).await?;
    match pool {
        DbPool::MySQL(p) => p.close().await,
        DbPool::Postgres(p) => p.close().await,
        DbPool::Sqlite(db) => {
            let conn = db.connect().map_err(|e| e.to_string())?;
            conn.query("SELECT 1", ()).await.map_err(|e| e.to_string())?;
        }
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
    let pools = state.pools.lock().await;
    Ok(pools.contains_key(&pool_id))
}

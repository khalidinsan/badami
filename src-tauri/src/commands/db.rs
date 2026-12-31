use base64::Engine as _;
use libsql::{Builder, Connection, Database, SyncProtocol, Value};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tauri::{Emitter, Manager};
use tokio::sync::{Mutex, Notify};
use tokio::time::timeout;

const LOCAL_DB: &str = "badami.db";
pub(super) const REPLICA_DB: &str = "badami_sync.db";
const SYNC_CONFIG: &str = "sync-config.json";

/// Files SQLite and libsql keep next to a database. They belong together: the
/// WAL can hold rows that are not in the main file yet.
pub(super) const SIDECARS: [&str; 5] = ["", "-wal", "-shm", "-info", "-client_wal_index"];

const SYNC_TIMEOUT: Duration = Duration::from_secs(60);
const STARTUP_SYNC_TIMEOUT: Duration = Duration::from_secs(20);
pub(super) const TRANSFER_TIMEOUT: Duration = Duration::from_secs(300);
const AFTER_WRITE_TIMEOUT: Duration = Duration::from_secs(10);
const RECONNECT_DELAY: Duration = Duration::from_secs(30);

pub struct DbInner {
    pub db: Arc<Database>,
    pub conn: Connection,
    /// The replica is the active database. False while a synced setup waits for
    /// its first download, and when sync is off.
    pub sync_enabled: bool,
    /// Set together with `sync_enabled`.
    server: Option<Arc<Server>>,
    /// `badami.db` while the replica is active. Device tables stay in there and
    /// are never synced.
    device: Option<Connection>,
}

impl DbInner {
    pub fn local(db: Database, conn: Connection) -> Self {
        DbInner {
            db: Arc::new(db),
            conn,
            sync_enabled: false,
            server: None,
            device: None,
        }
    }

    /// The parts that stay when the replica is closed to rename its files.
    pub(super) fn into_parts(self) -> (Option<Arc<Server>>, Option<Connection>) {
        (self.server, self.device)
    }

    pub(super) fn synced(
        db: Database,
        conn: Connection,
        (server, device): (Option<Arc<Server>>, Option<Connection>),
    ) -> Self {
        DbInner { db: Arc::new(db), conn, sync_enabled: true, server, device }
    }

    /// Address and token of the sync server.
    pub(super) fn server(&self) -> Option<(String, String)> {
        let server = self.server.as_ref()?;
        Some((server.url.clone(), server.token.clone()))
    }

    /// Fails when a device table can't be reached, instead of sending its rows
    /// to the server.
    fn conn_for(&self, sql: &str) -> Result<&Connection, String> {
        if !self.sync_enabled || !uses_device_table(sql) {
            return Ok(&self.conn);
        }
        self.device
            .as_ref()
            .ok_or_else(|| "The local database can't be opened. Restart Badami to try again.".into())
    }
}

/// Rows of a table as they are stored.
#[derive(Clone, PartialEq)]
pub struct Table {
    pub name: String,
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
}

pub struct DbState {
    pub inner: Arc<Mutex<Option<DbInner>>>,
    migrations: std::sync::OnceLock<Vec<String>>,
    config: std::sync::Mutex<Option<SyncConfig>>,
    status: std::sync::Mutex<SyncStatus>,
    /// Replica version that the UI was last told about.
    seen: std::sync::Mutex<Vec<u8>>,
    /// Held while syncing or switching databases. Always taken before `inner`.
    pub(super) sync_lock: Mutex<()>,
    /// Makes the sync worker look at the settings again.
    wake: Notify,
    /// The token could not be read. The worker stops then, because each try can
    /// show a keychain prompt; "Sync now" tries again.
    token_missing: std::sync::atomic::AtomicBool,
    #[cfg(test)]
    pub faults: std::sync::Mutex<tests::Faults>,
}

impl DbState {
    pub fn new() -> Self {
        DbState {
            inner: Arc::new(Mutex::new(None)),
            migrations: std::sync::OnceLock::new(),
            config: std::sync::Mutex::new(None),
            status: std::sync::Mutex::new(SyncStatus::default()),
            seen: std::sync::Mutex::new(Vec::new()),
            sync_lock: Mutex::new(()),
            wake: Notify::new(),
            token_missing: Default::default(),
            #[cfg(test)]
            faults: Default::default(),
        }
    }

    /// Run all statements, or none of them. Nothing else can use the connection
    /// in between. Returns the number of changed rows.
    pub async fn run_transaction(
        &self,
        statements: Vec<(String, Vec<Value>)>,
    ) -> Result<u64, String> {
        #[cfg(test)]
        let statements = tests::before_transaction(self, statements).await?;
        #[cfg(test)]
        tests::log(self, &statements);
        let guard = self.inner.lock().await;
        let inner = guard.as_ref().ok_or("Database not initialized")?;
        let Some(server) = &inner.server else {
            let result = transaction(&inner.conn, statements)
                .await
                .map_err(|e| explain_write_error(inner, e));
            #[cfg(test)]
            tests::after_transaction(self, &result)?;
            return result;
        };
        if statements.iter().any(|(sql, _)| uses_device_table(sql)) {
            return Err("Device tables can't be part of a synced transaction".into());
        }
        let changed = server.transaction(statements, true).await?;
        #[cfg(test)]
        tests::after_transaction(self, &Ok(changed))?;
        self.pull_after_write(inner).await;
        Ok(changed)
    }

    /// A setting that stays on this device.
    pub async fn device_setting(&self, key: &str) -> Result<Option<String>, String> {
        const SQL: &str = "SELECT value FROM device_settings WHERE key = ?";
        let guard = self.inner.lock().await;
        let conn = guard.as_ref().ok_or("Database not initialized")?.conn_for(SQL)?;
        let mut rows =
            conn.query(SQL, vec![Value::from(key)]).await.map_err(|e| e.to_string())?;
        match rows.next().await.map_err(|e| e.to_string())? {
            Some(row) => row.get(0).map(Some).map_err(|e| e.to_string()),
            None => Ok(None),
        }
    }

    /// `None` removes it.
    pub async fn set_device_setting(&self, key: &str, value: Option<&str>) -> Result<(), String> {
        let (sql, params) = match value {
            Some(value) => (
                "INSERT OR REPLACE INTO device_settings (key, value) VALUES (?, ?)",
                vec![Value::from(key), Value::from(value)],
            ),
            None => ("DELETE FROM device_settings WHERE key = ?", vec![Value::from(key)]),
        };
        let guard = self.inner.lock().await;
        let inner = guard.as_ref().ok_or("Database not initialized")?;
        let conn = inner.conn_for(sql)?;
        #[cfg(test)]
        tests::log(self, &[(sql.to_string(), params.clone())]);
        conn.execute(sql, params)
            .await
            .map(|_| ())
            .map_err(|e| explain_write_error(inner, e.to_string()))
    }

    /// Read whole tables, or the rows that a WHERE clause selects with `?1`. It is
    /// one statement, so nothing can change between two of the tables. Tables that
    /// don't exist yet are left out.
    pub async fn snapshot(
        &self,
        tables: &[(&str, &str)],
        param: Option<&str>,
    ) -> Result<Vec<Table>, String> {
        let guard = self.inner.lock().await;
        let conn = &guard.as_ref().ok_or("Database not initialized")?.conn;
        let mut result = Vec::new();
        let mut filters = Vec::new();
        for (name, filter) in tables {
            let columns: Vec<String> =
                list_columns(conn, name).await?.into_iter().map(|(name, _)| name).collect();
            if !columns.is_empty() {
                result.push(Table { name: name.to_string(), columns, rows: Vec::new() });
                filters.push(filter);
            }
        }
        let width = result.iter().map(|table| table.columns.len()).max().unwrap_or(0);
        let selects: Vec<String> = result
            .iter()
            .zip(filters)
            .enumerate()
            .map(|(index, (table, filter))| {
                let mut columns: Vec<String> =
                    table.columns.iter().map(|name| format!("\"{name}\"")).collect();
                columns.resize(width, "NULL".to_string());
                format!("SELECT {index}, {} FROM \"{}\" {filter}", columns.join(", "), table.name)
            })
            .collect();
        let params: Vec<Value> = param.map(Value::from).into_iter().collect();
        let failed = |e| format!("Couldn't read the database: {e}");
        let mut rows = conn.query(&selects.join(" UNION ALL "), params).await.map_err(failed)?;
        while let Some(row) = rows.next().await.map_err(failed)? {
            let index: i64 = row.get(0).map_err(failed)?;
            let table = &mut result[index as usize];
            let values = (1..=table.columns.len() as i32).map(|i| row.get_value(i));
            table.rows.push(values.collect::<Result<_, _>>().map_err(failed)?);
        }
        Ok(result)
    }

    pub fn is_sync_set_up(&self) -> bool {
        self.config().is_some()
    }

    /// Showing `badami.db` although sync is on, because the replica is missing.
    pub async fn is_stale_copy(&self) -> bool {
        let is_replica = self.inner.lock().await.as_ref().is_some_and(|inner| inner.sync_enabled);
        self.config().is_some() && !is_replica
    }

    /// The check of a changed vault has to ask the server that got it.
    async fn refuse_unchecked_vault(&self) -> Result<(), String> {
        match self.device_setting(super::vault_change::MARKER).await {
            Ok(Some(_)) => Err("The last change of your vault isn't checked yet, and that needs the \
                                sync server. Open Credentials to finish it, then turn sync off."
                .into()),
            other => other.map(|_| ()),
        }
    }

    /// The time in seconds that the sync server has. `None` when sync is off.
    pub async fn server_time(&self) -> Result<Option<i64>, String> {
        let server = match self.inner.lock().await.as_ref() {
            Some(inner) => inner.server.clone(),
            None => None,
        };
        let Some(server) = server else { return Ok(None) };
        const NOW: &str = "SELECT CAST(strftime('%s', 'now') AS INTEGER)";
        match timeout(AFTER_WRITE_TIMEOUT, scalar(&server.connect()?, NOW)).await {
            Ok(Ok(Value::Integer(now))) => Ok(Some(now)),
            Ok(Err(e)) => Err(e),
            _ => Err("The sync server can't be reached.".into()),
        }
    }

    /// While the replica is active, `badami.db` still has the vault from before
    /// sync, which an older password or none opens. Delete it and queue a scrub.
    pub async fn drop_stale_vault(&self) -> Result<(), String> {
        let guard = self.inner.lock().await;
        let Some(device) = guard.as_ref().and_then(|inner| inner.device.as_ref()) else {
            return Ok(());
        };
        // Chats and notices can name items. Turning sync off brings them from the replica.
        const TABLES: [&str; 9] = [
            "credential_fields", "credential_totp", "credential_env_vars", "credential_history",
            "credentials", "vault_config", "ai_messages", "ai_conversations", "notifications",
        ];
        let checks = TABLES.map(|table| format!("EXISTS (SELECT 1 FROM {table})")).join(" OR ");
        if scalar(device, &format!("SELECT {checks}")).await? != Value::Integer(1) {
            return Ok(());
        }
        let mut statements: Vec<_> = TABLES.map(|table| (format!("DELETE FROM {table}"), vec![])).into();
        statements.push(super::vault::scrub_statement());
        transaction(device, statements).await.map(|_| ())
    }

    /// Write `badami.db` again without the text that changed and deleted rows left
    /// in it. A replica stays as it is: libsql counts the pages of its file and WAL
    /// to know what it already has.
    pub async fn scrub(&self) -> Result<(), String> {
        let guard = self.inner.lock().await;
        let inner = guard.as_ref().ok_or("Database not initialized")?;
        let conn = match inner.sync_enabled {
            true => inner.device.as_ref().ok_or("The local database can't be opened.")?,
            false => &inner.conn,
        };
        conn.execute("VACUUM", ()).await.map_err(|e| e.to_string())?;
        // The WAL still has the old pages, and stays as large as it once was
        match scalar(conn, "PRAGMA wal_checkpoint(TRUNCATE)").await? {
            Value::Integer(0) => Ok(()),
            _ => Err("The database is in use.".into()),
        }
    }

    /// Bring in what other devices changed, before a change that builds on it.
    /// Does nothing when sync is off.
    pub async fn pull_latest(&self) -> Result<(), String> {
        let _sync = self.sync_lock.lock().await;
        #[cfg(test)]
        if self.faults.lock().unwrap().offline {
            return Err("offline".into());
        }
        let db = match self.inner.lock().await.as_ref() {
            Some(inner) if inner.sync_enabled => inner.db.clone(),
            _ => return Ok(()),
        };
        match timeout(SYNC_TIMEOUT, db.sync()).await {
            Ok(Ok(_)) => Ok(()),
            Ok(Err(e)) if !is_network_error(&e.to_string()) => {
                Err(format!("Couldn't get the latest changes from the sync server: {e}"))
            }
            _ => Err("The sync server can't be reached. Check your connection and try again.".into()),
        }
    }

    fn read_token(&self) -> Result<String, String> {
        let token = get_sync_token_from_keychain();
        self.token_missing.store(token.is_err(), std::sync::atomic::Ordering::Relaxed);
        token
    }

    /// Writes of a replica go to the server. Bring them back, so the next read
    /// sees them. They are saved already, so a failure here is not a failed
    /// write; the worker tries again.
    async fn pull_after_write(&self, inner: &DbInner) {
        let pull = timeout(AFTER_WRITE_TIMEOUT, inner.db.sync()).await;
        if !matches!(pull, Ok(Ok(_))) {
            eprintln!("[sync] a change was saved, but could not be downloaded yet");
            self.status.lock().unwrap().status = "offline";
            self.wake.notify_one();
        }
    }

    fn migrations(&self) -> &[String] {
        self.migrations.get().map_or(&[], Vec::as_slice)
    }

    fn config(&self) -> Option<SyncConfig> {
        self.config.lock().unwrap().clone()
    }

    /// Remember the sync status, and tell every window.
    fn report(&self, app: &tauri::AppHandle, update: impl FnOnce(&mut SyncStatus)) {
        let snapshot = {
            let mut status = self.status.lock().unwrap();
            status.error = None;
            status.changed = false;
            update(&mut status);
            status.clone()
        };
        let _ = app.emit("sync-status-changed", snapshot);
    }

    fn report_error(&self, app: &tauri::AppHandle, error: &str) {
        eprintln!("[sync] {error}");
        self.report(app, |s| {
            s.status = if is_network_error(error) { "offline" } else { "error" };
            s.error = Some(error.to_string());
        });
    }

    /// Whether the replica changed since the last call.
    fn replica_changed(&self, dir: &Path) -> bool {
        let marker = replica_marker(dir);
        let mut seen = self.seen.lock().unwrap();
        let changed = *seen != marker;
        *seen = marker;
        changed
    }
}

#[derive(Serialize, Clone)]
struct SyncStatus {
    status: &'static str,
    last_synced_at: Option<String>,
    duration_ms: Option<u64>,
    error: Option<String>,
    /// The sync brought in rows, so open screens are out of date.
    changed: bool,
}

impl Default for SyncStatus {
    fn default() -> Self {
        SyncStatus {
            status: "disabled",
            last_synced_at: None,
            duration_ms: None,
            error: None,
            changed: false,
        }
    }
}

#[derive(Serialize)]
pub struct SyncInfo {
    /// Sync is set up on this device, even when the server can't be reached.
    enabled: bool,
    /// Showing `badami.db` without allowing changes, because the synced
    /// database still has to be downloaded.
    read_only: bool,
    url: String,
    interval_minutes: u64,
    sync_db_size: u64,
    #[serde(flatten)]
    status: SyncStatus,
}

#[derive(Serialize)]
pub struct DbInitResult {
    pub sync: SyncInfo,
    /// The database opened, but something needs attention.
    pub warning: Option<String>,
}

#[derive(Serialize)]
pub struct DbExecuteResult {
    pub rows_affected: u64,
    pub last_insert_id: Option<i64>,
}

// ── Value conversion helpers ───────────────────────────────────────

fn json_to_libsql_value(val: &serde_json::Value) -> Value {
    match val {
        serde_json::Value::Null => Value::Null,
        serde_json::Value::Bool(b) => Value::Integer(if *b { 1 } else { 0 }),
        serde_json::Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Value::Integer(i)
            } else if let Some(f) = n.as_f64() {
                Value::Real(f)
            } else {
                Value::Null
            }
        }
        serde_json::Value::String(s) => Value::Text(s.clone()),
        _ => Value::Text(val.to_string()),
    }
}

fn libsql_value_to_json(val: Value) -> serde_json::Value {
    match val {
        Value::Null => serde_json::Value::Null,
        Value::Integer(i) => serde_json::json!(i),
        Value::Real(f) => serde_json::json!(f),
        Value::Text(s) => serde_json::Value::String(s),
        Value::Blob(b) => serde_json::Value::String(
            base64::engine::general_purpose::STANDARD.encode(b),
        ),
    }
}

// ── Errors ─────────────────────────────────────────────────────────

/// The request never reached the server.
fn is_unreachable(error: &str) -> bool {
    let error = error.to_lowercase();
    ["error trying to connect", "dns error", "connection refused", "can't be reached"]
        .iter()
        .any(|part| error.contains(part))
}

fn is_network_error(error: &str) -> bool {
    let lower = error.to_lowercase();
    is_unreachable(error)
        || ["dispatch error", "connection closed", "connection reset", "connection dropped", "timed out"]
            .iter()
            .any(|part| lower.contains(part))
}

pub const NOT_SAVED: &str =
    "Not saved. The sync server can't be reached. Check your connection and try again.";
pub const MAYBE_SAVED: &str = "The connection dropped while saving, so the change may or may not \
    be saved. Check it before you try again.";

fn explain_write_error(inner: &DbInner, error: String) -> String {
    if error.contains("readonly database") {
        "Not saved. This is a read-only copy until the synced database can be downloaded.".into()
    } else if inner.sync_enabled && is_unreachable(&error) {
        NOT_SAVED.into()
    } else if inner.sync_enabled && is_network_error(&error) {
        MAYBE_SAVED.into()
    } else {
        error
    }
}

// ── Sync server ────────────────────────────────────────────────────

/// Direct access to the synced database, without the replica.
pub(super) struct Server {
    db: Database,
    http: reqwest::Client,
    url: String,
    token: String,
}

impl Server {
    async fn new(url: &str, token: &str) -> Result<Self, String> {
        Ok(Server {
            db: Builder::new_remote(url.to_string(), token.to_string())
                .build()
                .await
                .map_err(|e| e.to_string())?,
            http: reqwest::Client::builder()
                .timeout(SYNC_TIMEOUT)
                .build()
                .map_err(|e| e.to_string())?,
            url: url.trim_end_matches('/').replacen("libsql://", "https://", 1),
            token: token.to_string(),
        })
    }

    fn connect(&self) -> Result<Connection, String> {
        self.db.connect().map_err(|e| e.to_string())
    }

    /// Run all statements or none, in one request. Turso cancels transactions
    /// that stay open for some seconds, which one request per statement would
    /// reach on a slow connection. libsql has no batch with parameters.
    async fn transaction(
        &self,
        statements: Vec<(String, Vec<Value>)>,
        foreign_keys: bool,
    ) -> Result<u64, String> {
        let response = self
            .http
            .post(format!("{}/v3/pipeline", self.url))
            .bearer_auth(&self.token)
            .json(&hrana_transaction(statements, foreign_keys))
            .send()
            .await
            .map_err(|e| if e.is_connect() { NOT_SAVED } else { MAYBE_SAVED })?;
        let status = response.status();
        let body = response.text().await.map_err(|_| MAYBE_SAVED)?;
        if status.is_server_error() {
            // Also from a proxy that stopped waiting
            return Err(MAYBE_SAVED.into());
        }
        if !status.is_success() {
            return Err(format!("The sync server answered {status}: {body}"));
        }
        hrana_result(&serde_json::from_str(&body).map_err(|_| MAYBE_SAVED)?)
    }
}

fn hrana_transaction(statements: Vec<(String, Vec<Value>)>, foreign_keys: bool) -> serde_json::Value {
    use serde_json::json;

    let arg = |value: Value| match value {
        Value::Null => json!({ "type": "null" }),
        Value::Integer(i) => json!({ "type": "integer", "value": i.to_string() }),
        Value::Real(f) => json!({ "type": "float", "value": f }),
        Value::Text(s) => json!({ "type": "text", "value": s }),
        Value::Blob(b) => json!({
            "type": "blob",
            "base64": base64::engine::general_purpose::STANDARD_NO_PAD.encode(b),
        }),
    };
    let mut queue = vec![("BEGIN IMMEDIATE".to_string(), vec![])];
    if !foreign_keys {
        // Does nothing inside a transaction
        queue.insert(0, ("PRAGMA foreign_keys=OFF".to_string(), vec![]));
    }
    queue.extend(statements);
    queue.push(("COMMIT".to_string(), vec![]));

    let commit = queue.len() - 1;
    let mut steps: Vec<_> = queue
        .into_iter()
        .enumerate()
        .map(|(i, (sql, params))| {
            let args: Vec<_> = params.into_iter().map(arg).collect();
            let mut step = json!({ "stmt": { "sql": sql, "args": args } });
            if i > 0 {
                step["condition"] = json!({ "type": "ok", "step": i - 1 });
            }
            step
        })
        .collect();
    steps.push(json!({
        "stmt": { "sql": "ROLLBACK" },
        "condition": { "type": "not", "cond": { "type": "ok", "step": commit } },
    }));
    json!({ "requests": [{ "type": "batch", "batch": { "steps": steps } }, { "type": "close" }] })
}

/// The number of changed rows, or the error that stopped the transaction.
fn hrana_result(response: &serde_json::Value) -> Result<u64, String> {
    let batch = &response["results"][0];
    let result = &batch["response"]["result"];
    let step_errors = result["step_errors"].as_array().into_iter().flatten();
    if let Some(error) = std::iter::once(&batch["error"]).chain(step_errors).find(|e| !e.is_null()) {
        return Err(error["message"].as_str().unwrap_or("Unknown server error").to_string());
    }
    let steps = result["step_results"]
        .as_array()
        .ok_or(MAYBE_SAVED)?;
    Ok(steps
        .iter()
        .filter_map(|step| step["affected_row_count"].as_u64())
        .sum())
}

// ── Sync config (persisted alongside DB, not inside DB) ──────────

#[derive(serde::Serialize, serde::Deserialize, Clone)]
struct SyncConfig {
    url: String,
    sync_interval_minutes: u64,
    /// Local Dev rows that older versions kept in the replica were moved.
    #[serde(default)]
    local_dev_moved: bool,
}

fn read_sync_config(dir: &Path) -> Result<Option<SyncConfig>, String> {
    let path = dir.join(SYNC_CONFIG);
    let content = match std::fs::read_to_string(&path) {
        Ok(content) => content,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("Can't read {}: {e}", path.display())),
    };
    // Treating a damaged file as "sync is off" would show the old local data.
    serde_json::from_str(&content).map(Some).map_err(|e| {
        format!(
            "The sync settings in {} are damaged ({e}). Remove that file to open the local database.",
            path.display()
        )
    })
}

fn write_sync_config(dir: &Path, config: &SyncConfig) -> Result<(), String> {
    let content = serde_json::to_string(config).map_err(|e| e.to_string())?;
    let temp = dir.join(format!("{SYNC_CONFIG}.tmp"));
    std::fs::write(&temp, content)
        .and_then(|()| std::fs::rename(&temp, dir.join(SYNC_CONFIG)))
        .map_err(|e| format!("Can't save the sync settings: {e}"))
}

// ── Database files ─────────────────────────────────────────────────

pub(super) fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

fn move_db(from: &Path, to: &Path) -> std::io::Result<()> {
    for (i, suffix) in SIDECARS.iter().enumerate() {
        match std::fs::rename(sidecar(from, suffix), sidecar(to, suffix)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                for moved in &SIDECARS[..i] {
                    let _ = std::fs::rename(sidecar(to, moved), sidecar(from, moved));
                }
                return Err(e);
            }
            _ => {}
        }
    }
    Ok(())
}

fn backup_path(path: &Path) -> PathBuf {
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S%3f");
    sidecar(path, &format!(".bak-{stamp}"))
}

/// Rename a database with all its files. Returns the new path, or `None` when
/// there was nothing to move.
fn set_aside(path: &Path) -> Result<Option<PathBuf>, String> {
    if !SIDECARS.iter().any(|suffix| sidecar(path, suffix).exists()) {
        return Ok(None);
    }
    let backup = backup_path(path);
    move_db(path, &backup).map_err(|e| format!("Can't set {} aside: {e}", path.display()))?;
    eprintln!("[db] kept {} as {}", path.display(), backup.display());
    Ok(Some(backup))
}

/// Changes whenever new frames arrive: libsql writes its position on the server
/// into these files.
fn replica_marker(dir: &Path) -> Vec<u8> {
    let path = dir.join(REPLICA_DB);
    let mut marker = std::fs::read(sidecar(&path, "-info")).unwrap_or_default();
    marker.extend(std::fs::read(sidecar(&path, "-client_wal_index")).unwrap_or_default());
    marker
}

// ── Transactions ───────────────────────────────────────────────────

async fn transaction(
    conn: &Connection,
    statements: Vec<(String, Vec<Value>)>,
) -> Result<u64, String> {
    conn.execute("BEGIN IMMEDIATE", ()).await.map_err(|e| e.to_string())?;
    let run = async {
        let mut changed = 0;
        for (sql, params) in statements {
            changed += conn.execute(&sql, params).await.map_err(|e| e.to_string())?;
        }
        Ok(changed)
    };
    let result = run.await;
    finish(conn, result).await
}

/// Commit when `result` is fine, roll back otherwise.
async fn finish<T>(conn: &Connection, result: Result<T, String>) -> Result<T, String> {
    let result = match result {
        Ok(value) => conn
            .execute("COMMIT", ())
            .await
            .map(|_| value)
            .map_err(|e| e.to_string()),
        Err(e) => Err(e),
    };
    if result.is_err() && !conn.is_autocommit() {
        let _ = conn.execute("ROLLBACK", ()).await;
    }
    result
}

/// Begin a transaction that may rebuild tables or insert children before their
/// parents. The pragma does nothing inside a transaction, and on a server it
/// only counts for the same batch.
async fn begin_bulk(conn: &Connection) -> Result<(), String> {
    let begun = conn
        .execute_batch("PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE")
        .await
        .map(|_| ())
        .map_err(|e| e.to_string());
    if begun.is_err() {
        let _ = conn.execute("PRAGMA foreign_keys=ON", ()).await;
    }
    begun
}

async fn finish_bulk<T>(conn: &Connection, result: Result<T, String>) -> Result<T, String> {
    let result = finish(conn, result).await;
    let _ = conn.execute("PRAGMA foreign_keys=ON", ()).await;
    result
}

// ── Migrations ─────────────────────────────────────────────────────

/// Split a script on the semicolons outside comments and strings, and drop the
/// comments.
fn split_statements(sql: &str) -> Vec<String> {
    let mut statements = Vec::new();
    let mut current = String::new();
    let mut quote = None;
    let mut chars = sql.chars().peekable();
    while let Some(c) = chars.next() {
        match quote {
            Some(q) => {
                current.push(c);
                if c == q {
                    quote = None;
                }
            }
            None if c == '-' && chars.peek() == Some(&'-') => {
                for c in chars.by_ref() {
                    if c == '\n' {
                        current.push('\n');
                        break;
                    }
                }
            }
            None if c == ';' => statements.push(std::mem::take(&mut current)),
            None => {
                if matches!(c, '\'' | '"') {
                    quote = Some(c);
                }
                current.push(c);
            }
        }
    }
    statements.push(current);
    statements
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

async fn applied_migrations(conn: &Connection) -> std::collections::HashSet<i64> {
    let mut applied = std::collections::HashSet::new();
    // Fails when the table does not exist yet
    if let Ok(mut rows) = conn.query("SELECT idx FROM __migrations", ()).await {
        while let Ok(Some(row)) = rows.next().await {
            if let Ok(idx) = row.get::<i64>(0) {
                applied.insert(idx);
            }
        }
    }
    applied
}

async fn has_pending_migrations(conn: &Connection, migrations: &[String]) -> bool {
    let applied = applied_migrations(conn).await;
    (0..migrations.len() as i64).any(|idx| !applied.contains(&idx))
}

/// Run the migrations that are not in `__migrations` yet. Each one is applied
/// completely, together with its mark, or not at all. Stops at the first
/// failure, because later migrations can depend on it.
async fn run_pending_migrations(conn: &Connection, migrations: &[String]) -> Result<(), String> {
    conn.execute(
        "CREATE TABLE IF NOT EXISTS __migrations \
         (idx INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
        (),
    )
    .await
    .map_err(|e| format!("Can't prepare the database for updates: {e}"))?;

    let applied = applied_migrations(conn).await;
    for (idx, sql) in migrations.iter().enumerate() {
        if applied.contains(&(idx as i64)) {
            continue;
        }
        begin_bulk(conn).await?;
        let result = apply_migration(conn, idx, sql).await;
        finish_bulk(conn, result)
            .await
            .map_err(|e| format!("Database update {} failed: {e}", idx + 1))?;
    }
    Ok(())
}

async fn apply_migration(conn: &Connection, idx: usize, sql: &str) -> Result<(), String> {
    for statement in split_statements(sql) {
        if let Err(e) = conn.execute(&statement, ()).await {
            // The schema already has it, for example from another device
            let e = e.to_string();
            if !e.contains("duplicate column name") && !e.contains("already exists") {
                return Err(e);
            }
        }
    }
    conn.execute(
        "INSERT OR IGNORE INTO __migrations (idx, applied_at) VALUES (?, datetime('now'))",
        vec![Value::Integer(idx as i64)],
    )
    .await
    .map(|_| ())
    .map_err(|e| e.to_string())
}

// ── Copying data between the local and the synced database ─────────

/// Settings that only older versions used. Sync is configured per device in
/// `sync-config.json`.
const LEGACY_SYNC_SETTINGS: &str =
    "('sync_enabled', 'sync_turso_url', 'sync_interval_minutes')";

/// Hold API keys. Older versions kept them here; the UI moves them to
/// `device_settings`, and until then they must not be uploaded.
const SECRET_SETTINGS: &str = "('ai_providers', 'openrouter_api_key')";

/// Rows per INSERT. Uploads need one request for each statement.
const COPY_BATCH_ROWS: usize = 100;
const COPY_BATCH_BYTES: usize = 256 * 1024;

fn is_user_table(name: &str) -> bool {
    !is_device_table(name)
        && !["sqlite_", "libsql_", "_"].iter().any(|prefix| name.starts_with(prefix))
}

/// Tables that describe this machine or hold its keys, and never sync.
fn is_device_table(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    name.starts_with("local_dev_") || name.starts_with("device_")
}

/// Whether a statement reads or writes a device table. Looks only at the names
/// after FROM, JOIN, INTO and UPDATE, so texts and columns don't count.
fn uses_device_table(sql: &str) -> bool {
    let mut names_table = false;
    let mut rest = sql;
    while let Some(first) = rest.chars().next() {
        let is_word = |c: char| c.is_alphanumeric() || c == '_';
        let (token, quoted, end) = if matches!(first, '\'' | '"' | '`') {
            let end = rest[1..].find(first).map_or(rest.len(), |i| i + 2);
            (rest[1..end].trim_end_matches(first), true, end)
        } else if is_word(first) {
            let end = rest.find(|c| !is_word(c)).unwrap_or(rest.len());
            (&rest[..end], false, end)
        } else {
            names_table &= first.is_whitespace();
            rest = &rest[first.len_utf8()..];
            continue;
        };
        if names_table && first != '\'' && is_device_table(token) {
            return true;
        }
        names_table = !quoted
            && ["from", "join", "into", "update"].iter().any(|word| token.eq_ignore_ascii_case(word));
        rest = &rest[end..];
    }
    false
}

/// Tables with the SQL that created them.
pub(super) async fn list_tables(conn: &Connection) -> Result<Vec<(String, String)>, String> {
    let mut rows = conn
        .query("SELECT name, sql FROM sqlite_master WHERE type = 'table'", ())
        .await
        .map_err(|e| format!("Can't list the tables: {e}"))?;
    let mut tables = Vec::new();
    while let Some(row) = rows.next().await.map_err(|e| e.to_string())? {
        let name: String = row.get(0).map_err(|e| e.to_string())?;
        let sql: Option<String> = row.get(1).map_err(|e| e.to_string())?;
        tables.push((name, sql.unwrap_or_default()));
    }
    Ok(tables)
}

/// Column names, and whether each is part of the primary key. Empty when the
/// table does not exist.
async fn list_columns(conn: &Connection, table: &str) -> Result<Vec<(String, bool)>, String> {
    let mut rows = conn
        .query(&format!("PRAGMA table_info(\"{table}\")"), ())
        .await
        .map_err(|e| format!("Can't read the columns of {table}: {e}"))?;
    let mut columns = Vec::new();
    while let Some(row) = rows.next().await.map_err(|e| e.to_string())? {
        let name: String = row.get(1).map_err(|e| e.to_string())?;
        let pk: i64 = row.get(5).map_err(|e| e.to_string())?;
        columns.push((name, pk > 0));
    }
    Ok(columns)
}

/// Where copied rows go.
enum Target<'a> {
    /// The caller has begun a transaction.
    Local(&'a Connection),
    /// Each write is a transaction of its own.
    Server(&'a Server),
}

impl Target<'_> {
    async fn write(&self, sql: String, values: Vec<Value>) -> Result<(), String> {
        self.write_all(vec![(sql, values)]).await
    }

    /// Run all statements or none.
    async fn write_all(&self, statements: Vec<(String, Vec<Value>)>) -> Result<(), String> {
        match self {
            Target::Local(conn) if conn.is_autocommit() => transaction(conn, statements).await?,
            Target::Local(conn) => {
                for (sql, values) in statements {
                    conn.execute(&sql, values).await.map_err(|e| e.to_string())?;
                }
                0
            }
            Target::Server(server) => server.transaction(statements, false).await?,
        };
        Ok(())
    }
}

/// Reads the rows of a query in parts that fit in one INSERT.
struct Batches {
    rows: libsql::Rows,
    columns: usize,
    done: bool,
}

impl Batches {
    async fn open(
        conn: &Connection,
        table: &str,
        columns: &[(String, bool)],
        filter: &str,
        params: Vec<Value>,
    ) -> Result<Self, String> {
        let sql = format!("SELECT {} FROM \"{table}\" {filter}", quoted_names(columns));
        let rows = conn
            .query(&sql, params)
            .await
            .map_err(|e| format!("Can't copy {table}: {e}"))?;
        Ok(Batches { rows, columns: columns.len(), done: false })
    }

    async fn next(&mut self) -> Result<Option<Vec<Vec<Value>>>, String> {
        let mut batch = Vec::new();
        let mut bytes = 0;
        while !self.done && batch.len() < COPY_BATCH_ROWS && bytes < COPY_BATCH_BYTES {
            let Some(row) = self.rows.next().await.map_err(|e| e.to_string())? else {
                self.done = true;
                break;
            };
            let mut values = Vec::with_capacity(self.columns);
            for i in 0..self.columns {
                let value = row.get_value(i as i32).map_err(|e| e.to_string())?;
                bytes += match &value {
                    Value::Text(text) => text.len(),
                    Value::Blob(blob) => blob.len(),
                    _ => 8,
                };
                values.push(value);
            }
            batch.push(values);
        }
        Ok((!batch.is_empty()).then_some(batch))
    }
}

fn quoted_names(columns: &[(String, bool)]) -> String {
    let names: Vec<String> = columns.iter().map(|(name, _)| format!("\"{name}\"")).collect();
    names.join(", ")
}

fn insert_statement(
    verb: &str,
    table: &str,
    columns: &[(String, bool)],
    batch: Vec<Vec<Value>>,
    conflict: &str,
) -> (String, Vec<Value>) {
    let names = quoted_names(columns);
    let row = format!("({})", vec!["?"; columns.len()].join(", "));
    let rows = vec![row.as_str(); batch.len()].join(", ");
    (
        format!("{verb} INTO \"{table}\" ({names}) VALUES {rows} {conflict}"),
        batch.into_iter().flatten().collect(),
    )
}

/// Copy the rows of one table. `verb` is the kind of INSERT, `filter` a WHERE
/// clause for the source, and `conflict` an ON CONFLICT clause.
async fn copy_rows(
    src: &Connection,
    dst: &Target<'_>,
    table: &str,
    columns: &[(String, bool)],
    verb: &str,
    filter: &str,
    conflict: &str,
) -> Result<(), String> {
    let mut batches = Batches::open(src, table, columns, filter, vec![]).await?;
    while let Some(batch) = batches.next().await? {
        let (sql, values) = insert_statement(verb, table, columns, batch, conflict);
        dst.write(sql, values)
            .await
            .map_err(|e| format!("Can't copy {table}: {e}"))?;
    }
    Ok(())
}

/// Make `dst` hold exactly the synced data of `src`, deletions included. When
/// anything fails, `dst` stays as it was.
async fn replace_data(src: &Connection, dst: &Connection) -> Result<(), String> {
    begin_bulk(dst).await?;
    let copy = async {
        for (table, create_sql) in list_tables(src).await? {
            if !is_user_table(&table) {
                continue;
            }
            let columns = list_columns(src, &table).await?;
            let existing = list_columns(dst, &table).await?;
            if columns.iter().any(|column| !existing.iter().any(|(name, _)| *name == column.0)) {
                // A newer version on another device changed this table
                dst.execute(&format!("DROP TABLE IF EXISTS \"{table}\""), ())
                    .await
                    .map_err(|e| e.to_string())?;
                dst.execute(&create_sql, ()).await.map_err(|e| e.to_string())?;
            } else {
                dst.execute(&format!("DELETE FROM \"{table}\""), ())
                    .await
                    .map_err(|e| e.to_string())?;
            }
            copy_rows(src, &Target::Local(dst), &table, &columns, "INSERT", "", "").await?;
        }
        Ok(())
    };
    let result = copy.await;
    finish_bulk(dst, result).await
}

/// Rows that belong to a parent and have no time of their own. Every write to
/// them sets `updated_at` of the parent, so the newer parent has the newer rows.
struct Child {
    table: &'static str,
    parent_column: &'static str,
    /// The newer side replaces all rows. Otherwise rows of both sides are kept,
    /// because other tables refer to them.
    replace: bool,
    /// What to do when both sides have the same version of the parent: an ON
    /// CONFLICT clause for adding the missing rows, or `None` to add nothing.
    /// Older versions of the app did not always update the parent.
    same_version: Option<&'static str>,
}

const fn child(table: &'static str, parent_column: &'static str) -> Child {
    Child { table, parent_column, replace: true, same_version: Some("") }
}

const UNITS: [(&str, &[Child]); 4] = [
    (
        "credentials",
        &[
            Child { same_version: None, ..child("credential_fields", "credential_id") },
            Child { same_version: None, ..child("credential_env_vars", "credential_id") },
            Child { same_version: None, ..child("credential_totp", "credential_id") },
            // Old values of both sides are worth keeping
            Child { replace: false, ..child("credential_history", "credential_id") },
        ],
    ),
    (
        "tasks",
        &[
            child("task_labels", "task_id"),
            Child {
                // Sending a reminder is not an edit of the task
                same_version: Some(
                    "ON CONFLICT(id) DO UPDATE SET is_sent = MAX(is_sent, excluded.is_sent)",
                ),
                ..child("reminders", "task_id")
            },
        ],
    ),
    ("api_environments", &[child("api_env_variables", "environment_id")]),
    (
        "api_collections",
        &[
            child("api_collection_variables", "collection_id"),
            Child { replace: false, ..child("api_folders", "collection_id") },
        ],
    ),
];

/// `updated_at` of each row, by id.
type Versions = serde_json::Map<String, serde_json::Value>;

async fn read_versions(conn: &Connection, table: &str) -> Result<Versions, String> {
    let mut rows = conn
        .query(&format!("SELECT id, updated_at FROM \"{table}\""), ())
        .await
        .map_err(|e| e.to_string())?;
    let mut versions = Versions::new();
    while let Some(row) = rows.next().await.map_err(|e| e.to_string())? {
        let id: String = row.get(0).map_err(|e| e.to_string())?;
        let updated_at: String = row.get(1).map_err(|e| e.to_string())?;
        versions.insert(id, updated_at.into());
    }
    Ok(versions)
}

fn json_list<'a>(ids: impl Iterator<Item = &'a String>) -> Value {
    Value::Text(serde_json::json!(ids.collect::<Vec<_>>()).to_string())
}

/// Statements that put a batch of parents and all their rows on the server.
/// They fail when the server got a version in the meantime that is `newer_op`
/// than the local one.
async fn unit_statements(
    local: &Connection,
    parent: &str,
    columns: &[(String, bool)],
    children: &[Child],
    batch: Vec<Vec<Value>>,
    newer_op: &str,
) -> Result<Vec<(String, Vec<Value>)>, String> {
    let column = |name: &str| columns.iter().position(|(column, _)| column == name).unwrap_or(0);
    let (id, updated_at) = (column("id"), column("updated_at"));
    let versions: Versions = batch
        .iter()
        .filter_map(|row| match (&row[id], &row[updated_at]) {
            (Value::Text(id), Value::Text(version)) => Some((id.clone(), version.clone().into())),
            _ => None,
        })
        .collect();
    let ids = json_list(versions.keys());
    // A new vault replaces rows of the same version too: a changed master password
    // encrypts the names again without an edit
    let conflict = keep_newer_clause(parent, columns, if newer_op == ">" { ">=" } else { ">" });

    let mut statements = vec![
        (
            format!(
                "UPDATE \"{parent}\" SET created_at = NULL \
                 WHERE id IN (SELECT key FROM json_each(?1)) AND updated_at {newer_op} \
                 (SELECT value FROM json_each(?1) AS v WHERE v.key = \"{parent}\".id)"
            ),
            vec![Value::Text(serde_json::Value::Object(versions).to_string())],
        ),
        insert_statement("INSERT", parent, columns, batch, &conflict),
    ];
    for child in children {
        let filter =
            format!("WHERE \"{}\" IN (SELECT value FROM json_each(?))", child.parent_column);
        if child.replace {
            statements.push((
                format!("DELETE FROM \"{}\" {filter}", child.table),
                vec![ids.clone()],
            ));
        }
        let columns = list_columns(local, child.table).await?;
        let mut rows =
            Batches::open(local, child.table, &columns, &filter, vec![ids.clone()]).await?;
        while let Some(batch) = rows.next().await? {
            statements.push(insert_statement("INSERT OR REPLACE", child.table, &columns, batch, ""));
        }
    }
    Ok(statements)
}

fn explain_guard(error: String) -> String {
    if error.contains("NOT NULL") && error.contains("created_at") {
        return "Another device changed the synced data during the upload. Try again.".into();
    }
    error
}

/// Merge parents together with their rows. The newer version of a parent brings
/// all of its rows.
async fn merge_unit(
    local: &Connection,
    remote: &Connection,
    target: &Target<'_>,
    parent: &str,
    columns: &[(String, bool)],
    children: &[Child],
) -> Result<(), String> {
    let mine = read_versions(local, parent).await?;
    let theirs = read_versions(remote, parent).await?;
    let is_newer = |id: &String| {
        theirs.get(id).is_none_or(|version| mine[id].as_str() > version.as_str())
    };
    let newer = json_list(mine.keys().filter(|id| is_newer(id)));

    let filter = "WHERE id IN (SELECT value FROM json_each(?))";
    let mut parents = Batches::open(local, parent, columns, filter, vec![newer]).await?;
    while let Some(batch) = parents.next().await? {
        let statements =
            unit_statements(local, parent, columns, children, batch, ">=").await?;
        target
            .write_all(statements)
            .await
            .map_err(|e| format!("Can't copy {parent}: {}", explain_guard(e)))?;
    }

    for child in children {
        let Some(conflict) = child.same_version else { continue };
        let ids = json_list(mine.keys().filter(|id| {
            !is_newer(id) && (!child.replace || theirs.get(*id) == mine.get(*id))
        }));
        let filter =
            format!("WHERE \"{}\" IN (SELECT value FROM json_each(?))", child.parent_column);
        let columns = list_columns(local, child.table).await?;
        let mut rows = Batches::open(local, child.table, &columns, &filter, vec![ids]).await?;
        while let Some(batch) = rows.next().await? {
            let (sql, values) =
                insert_statement("INSERT OR IGNORE", child.table, &columns, batch, conflict);
            target
                .write(sql, values)
                .await
                .map_err(|e| format!("Can't copy {}: {e}", child.table))?;
        }
    }
    Ok(())
}

/// Add the local data to the synced database. A row that both have keeps the
/// newer version; without a timestamp the server wins. See `UNITS` for rows that
/// belong to another one.
///
/// Not one transaction, because the server limits how long that can take. A
/// merge that was cut off can be repeated: `settings` and `vault_config` come
/// first, so the checks still find a server that is not in use yet.
async fn merge_data(
    local: &Connection,
    remote: &Connection,
    target: &Target<'_>,
) -> Result<(), String> {
    let mut tables = list_tables(local).await?;
    tables.retain(|(name, _)| is_user_table(name));
    tables.sort_by_key(|(name, _)| match name.as_str() {
        "settings" => 0,
        "vault_config" => 1,
        _ => 2,
    });
    let existing = list_tables(remote).await?;
    let vault = choose_vault(local, remote).await?;
    let use_local_settings = !is_in_use(remote, &existing).await?;

    for (table, create_sql) in &tables {
        if !existing.iter().any(|(name, _)| name == table) {
            target.write(create_sql.clone(), vec![]).await?;
        }
    }
    for (table, _) in &tables {
        let columns = list_columns(local, table).await?;
        if let Some((_, children)) = UNITS.iter().find(|(parent, _)| parent == table) {
            merge_unit(local, remote, target, table, &columns, children).await?;
            continue;
        }
        if UNITS.iter().any(|(_, children)| children.iter().any(|child| child.table == table)) {
            continue;
        }
        let (verb, filter, conflict) = match table.as_str() {
            "vault_config" => match &vault {
                VaultChoice::Server => continue,
                VaultChoice::Local => ("INSERT OR REPLACE", String::new(), String::new()),
                VaultChoice::ReplaceSecrets(ids, history) => {
                    replace_vault(local, remote, target, &columns, ids, history).await?;
                    continue;
                }
            },
            "settings" => (
                if use_local_settings { "INSERT OR REPLACE" } else { "INSERT OR IGNORE" },
                format!("WHERE key NOT IN {LEGACY_SYNC_SETTINGS} AND key NOT IN {SECRET_SETTINGS}"),
                String::new(),
            ),
            _ => ("INSERT OR IGNORE", String::new(), keep_newer_clause(table, &columns, ">")),
        };
        copy_rows(local, target, table, &columns, verb, &filter, &conflict).await?;
    }
    Ok(())
}

/// Whether the database has more than the rows that migrations create.
async fn is_in_use(conn: &Connection, tables: &[(String, String)]) -> Result<bool, String> {
    let checks: Vec<_> = tables
        .iter()
        .map(|(name, _)| name.as_str())
        .filter(|name| {
            is_user_table(name) && !["settings", "vault_config", "project_categories"].contains(name)
        })
        .map(|name| format!("EXISTS (SELECT 1 FROM \"{name}\")"))
        .collect();
    if checks.is_empty() {
        return Ok(false);
    }
    Ok(scalar(conn, &format!("SELECT {}", checks.join(" OR "))).await? == Value::Integer(1))
}

fn keep_newer_clause(table: &str, columns: &[(String, bool)], op: &str) -> String {
    let id_is_key = columns.iter().all(|(name, pk)| *pk == (name == "id"));
    if !id_is_key || !columns.iter().any(|(name, _)| name == "updated_at") {
        return String::new();
    }
    let updates: Vec<String> = columns
        .iter()
        .filter(|(_, pk)| !pk)
        .map(|(name, _)| format!("\"{name}\" = excluded.\"{name}\""))
        .collect();
    format!(
        "ON CONFLICT(\"id\") DO UPDATE SET {} WHERE excluded.\"updated_at\" {op} \"{table}\".\"updated_at\"",
        updates.join(", ")
    )
}

async fn scalar(conn: &Connection, sql: &str) -> Result<Value, String> {
    let mut rows = conn.query(sql, ()).await.map_err(|e| e.to_string())?;
    match rows.next().await.map_err(|e| e.to_string())? {
        Some(row) => row.get_value(0).map_err(|e| e.to_string()),
        None => Ok(Value::Null),
    }
}

const PASSWORD: &str = "SELECT has_master_password FROM vault_config";
const SALT: &str = "SELECT argon2_salt FROM vault_config";

const FORMAT: &str = "SELECT format FROM vault_config";

/// Plain items don't belong in a vault of format 2, whichever side has it.
async fn is_any_sealed(local: &Connection, remote: &Connection) -> Result<bool, String> {
    let sealed = Value::Integer(2);
    Ok(scalar(local, FORMAT).await? == sealed || scalar(remote, FORMAT).await? == sealed)
}

/// Credentials that need the vault they are in, apart from the ids in a JSON list.
/// In format 2 that is every one, and otherwise those with a secret.
fn bound_credentials(all: bool) -> String {
    let source = if all {
        "SELECT id AS credential_id FROM credentials"
    } else {
        "SELECT credential_id FROM credential_fields WHERE encrypted_value IS NOT NULL \
         UNION SELECT credential_id FROM credential_totp \
         UNION SELECT credential_id FROM credential_env_vars \
         UNION SELECT credential_id FROM credential_history"
    };
    format!(
        "SELECT credential_id FROM ({source}) \
         WHERE credential_id NOT IN (SELECT value FROM json_each(?))"
    )
}

#[derive(Debug)]
enum VaultChoice {
    Server,
    Local,
    /// The master password was changed on this device while sync was off. The
    /// vault moves to the server with these credentials, which are all that have
    /// secrets there.
    ReplaceSecrets(Value, Value),
}

/// The remote history identities we may replace, excluding no entries other than
/// the ones this device legitimately expired in favor of ten newer values.
async fn checked_history(local: &Connection, remote: &Connection) -> Result<Value, String> {
    const SQL: &str = "SELECT id, credential_id, field_key, seq FROM credential_history ORDER BY id";
    let read = |conn: Connection| async move {
        let mut rows = conn.query(SQL, ()).await?;
        let mut entries = Vec::new();
        while let Some(row) = rows.next().await? {
            let key = (row.get::<String>(1)?, row.get::<String>(2)?);
            entries.push((row.get::<String>(0)?, key, row.get::<i64>(3)?));
        }
        Ok::<_, libsql::Error>(entries)
    };
    let mine = read(local.clone()).await.map_err(|e| e.to_string())?;
    let theirs = read(remote.clone()).await.map_err(|e| e.to_string())?;
    if theirs.iter().any(|(id, key, seq)| {
        let newer = mine.iter().filter(|(_, other, other_seq)| other == key && other_seq > seq);
        !mine.iter().any(|(other, ..)| other == id)
            && newer.count() < super::credentials::HISTORY_LIMIT as usize
    }) {
        return Err("The synced database has old passwords that are missing on this device, \
            and they would be lost. Open Badami on your other device and copy the ones you \
            still need, then delete those items there and try again.".into());
    }
    Ok(json_list(theirs.iter().map(|(id, ..)| id)))
}

/// Whose vault settings to use. Every secret can only be read with the settings
/// it was encrypted under, so two different vaults can't be merged.
async fn choose_vault(local: &Connection, remote: &Connection) -> Result<VaultChoice, String> {
    let has_password = |value: Value| value == Value::Integer(1);
    let local_password = has_password(scalar(local, PASSWORD).await?);
    let remote_password = has_password(scalar(remote, PASSWORD).await?);
    let bound = bound_credentials(is_any_sealed(local, remote).await?);
    let count = format!("SELECT COUNT(*) FROM ({})", bound.replace('?', "'[]'"));
    let local_secrets = scalar(local, &count).await? != Value::Integer(0);
    let remote_secrets = scalar(remote, &count).await? != Value::Integer(0);

    if !remote_secrets {
        return Ok(if local_secrets || !remote_password {
            VaultChoice::Local
        } else {
            VaultChoice::Server
        });
    }
    let same_vault = local_password == remote_password
        && scalar(local, FORMAT).await? == scalar(remote, FORMAT).await?
        && (!local_password || scalar(local, SALT).await? == scalar(remote, SALT).await?);
    if same_vault || !local_secrets {
        return Ok(VaultChoice::Server);
    }
    if !local_password {
        // Its secrets can only be read on this device
        return Err("The synced database already has credentials with a master password. \
            Set a master password on this device under Settings, Credential Vault, and try again."
            .into());
    }

    let mine = read_versions(local, "credentials").await?;
    let theirs = read_versions(remote, "credentials").await?;
    let ids = json_list(mine.keys().filter(|id| {
        theirs.get(*id).is_none_or(|version| mine[*id].as_str() >= version.as_str())
    }));
    let names = format!(
        "SELECT group_concat(name, ', ') FROM \
         (SELECT COALESCE(NULLIF(name, ''), 'one with an encrypted name') AS name \
          FROM credentials WHERE id IN ({bound}) ORDER BY name LIMIT 5)"
    );
    let mut rows = remote.query(&names, vec![ids.clone()]).await.map_err(|e| e.to_string())?;
    let name = match rows.next().await.map_err(|e| e.to_string())? {
        Some(row) => row.get::<Option<String>>(0).map_err(|e| e.to_string())?,
        None => None,
    };
    match name {
        None => Ok(VaultChoice::ReplaceSecrets(ids, checked_history(local, remote).await?)),
        Some(name) => Err(format!(
            "The synced database uses a different master password. These credentials are missing \
             or older on this device, and their secrets would be lost: {name}. Get them from \
             your other device, save them here too, and try again."
        )),
    }
}

/// Put the vault of this device on the server, with all its secrets. All or
/// nothing: secrets of the old vault can't be read with the new settings.
async fn replace_vault(
    local: &Connection,
    remote: &Connection,
    target: &Target<'_>,
    vault_columns: &[(String, bool)],
    ids: &Value,
    history: &Value,
) -> Result<(), String> {
    let (_, children) = &UNITS[0];
    let mut statements = vec![(
        format!(
            "UPDATE vault_config SET created_at = NULL \
             WHERE argon2_salt IS NOT ? OR EXISTS ({})",
            bound_credentials(is_any_sealed(local, remote).await?)
        ),
        vec![scalar(remote, SALT).await?, ids.clone()],
    )];
    // `choose_vault` saw that this device has what counts. Stop if there is more.
    const HISTORY: &str = "SELECT json_group_array(id) FROM \
                           (SELECT id FROM credential_history ORDER BY id)";
    statements.push((
        format!("UPDATE vault_config SET created_at = NULL WHERE ({HISTORY}) IS NOT ?"),
        vec![history.clone()],
    ));
    statements.push(("DELETE FROM credential_history".to_string(), vec![]));
    let columns = list_columns(local, "credentials").await?;
    let filter = "WHERE id IN (SELECT value FROM json_each(?))";
    let mut credentials =
        Batches::open(local, "credentials", &columns, filter, vec![ids.clone()]).await?;
    while let Some(batch) = credentials.next().await? {
        statements
            .extend(unit_statements(local, "credentials", &columns, children, batch, ">").await?);
    }
    let mut vault = Batches::open(local, "vault_config", vault_columns, "", vec![]).await?;
    while let Some(batch) = vault.next().await? {
        statements.push(insert_statement("INSERT OR REPLACE", "vault_config", vault_columns, batch, ""));
    }
    target
        .write_all(statements)
        .await
        .map_err(|e| format!("Can't copy the credentials: {}", explain_guard(e)))
}

// ── Opening databases ──────────────────────────────────────────────

struct LocalDb {
    db: Database,
    conn: Connection,
    /// Set when the schema could not be updated completely.
    warning: Option<String>,
}

async fn open_local(dir: &Path, migrations: &[String]) -> Result<LocalDb, String> {
    let path = dir.join(LOCAL_DB);
    if sidecar(&path, "-client_wal_index").exists() {
        // An early version made this file a replica, which can't be opened as a
        // normal database.
        set_aside(&path)?;
    }

    let open = async {
        let db = Builder::new_local(&path).build().await?;
        let conn = db.connect()?;
        conn.busy_timeout(Duration::from_secs(5))?;
        // Returns a row, so it can't go through execute()
        conn.query("PRAGMA journal_mode=WAL", ()).await?.next().await?;
        conn.execute("PRAGMA foreign_keys=ON", ()).await?;
        // Overwrite what is deleted or replaced. Also returns a row.
        conn.query("PRAGMA secure_delete=ON", ()).await?.next().await?;
        Ok::<_, libsql::Error>((db, conn))
    };
    let (db, conn) = open
        .await
        .map_err(|e| format!("Can't open the database {}: {e}", path.display()))?;

    let warning = run_pending_migrations(&conn, migrations).await.err();
    if let Some(e) = &warning {
        if !applied_migrations(&conn).await.contains(&0) {
            return Err(e.clone());
        }
    }
    Ok(LocalDb { db, conn, warning })
}

pub(super) async fn is_intact(conn: &Connection) -> bool {
    // As a SELECT, because libsql sends the plain pragma to the server
    matches!(
        scalar(conn, "SELECT integrity_check FROM pragma_integrity_check(1)").await,
        Ok(Value::Text(result)) if result == "ok"
    )
}

/// Open the replica that is on disk. Needs no network, so the synced data can
/// always be read. Its writes go to the server.
pub(super) async fn open_existing_replica(
    dir: &Path,
    url: &str,
    token: &str,
) -> Result<(Database, Connection), String> {
    let path = dir.join(REPLICA_DB);
    let (url, token) = (url.to_string(), token.to_string());
    // Pulling after a write is up to `pull_after_write`: done by libsql, a failed
    // pull would look like a failed write.
    let db = if sidecar(&path, "-info").exists() {
        // `new_remote_replica` opens this same kind of database, but asks the
        // server first which kind it needs, and so fails when offline.
        Builder::new_synced_database(&path, url, token)
            .remote_writes(true)
            .read_your_writes(false)
            .build()
            .await
    } else {
        Builder::new_remote_replica(&path, url, token)
            .sync_protocol(SyncProtocol::V1)
            .read_your_writes(false)
            .build()
            .await
    }
    .map_err(|e| e.to_string())?;
    let conn = db.connect().map_err(|e| e.to_string())?;
    Ok((db, conn))
}

/// Download the synced database and put it in place. Until the download is
/// complete an existing replica is not touched; then it is kept under another
/// name.
async fn download_replica(
    dir: &Path,
    url: &str,
    token: &str,
) -> Result<(Database, Connection), String> {
    let path = dir.join(REPLICA_DB);
    let temp = sidecar(&path, ".download");
    for suffix in SIDECARS {
        // Left over from a download that was cut off, and never in use
        let _ = std::fs::remove_file(sidecar(&temp, suffix));
    }
    let download = async {
        let db = Builder::new_remote_replica(&temp, url.to_string(), token.to_string())
            .build()
            .await?;
        db.sync().await
    };
    timeout(TRANSFER_TIMEOUT, download)
        .await
        .map_err(|_| "The sync server timed out")?
        .map_err(|e| e.to_string())?;

    let previous = set_aside(&path)?;
    if let Err(e) = move_db(&temp, &path) {
        if let Some(previous) = previous {
            let _ = move_db(&previous, &path);
        }
        return Err(format!("Can't save the synced database: {e}"));
    }
    open_existing_replica(dir, url, token).await
}

/// Open the synced database, downloading it when it is missing or damaged.
async fn open_replica(
    dir: &Path,
    url: &str,
    token: &str,
) -> Result<(Database, Connection), String> {
    super::db_replica::resume(dir, url, token).await?;
    if !dir.join(REPLICA_DB).exists() {
        return download_replica(dir, url, token).await;
    }
    match open_existing_replica(dir, url, token).await {
        Ok((db, conn)) => {
            if is_intact(&conn).await {
                return Ok((db, conn));
            }
        }
        // In use or unreachable, not broken
        Err(e) if e.contains("locked") || e.contains("busy") || is_network_error(&e) => {
            return Err(e)
        }
        Err(e) => eprintln!("[sync] can't open the replica: {e}"),
    }
    eprintln!("[sync] the replica is damaged; downloading it again");
    match download_replica(dir, url, token).await {
        Ok(opened) => Ok(opened),
        // A damaged copy may still be readable, which beats old data
        Err(e) => open_existing_replica(dir, url, token).await.map_err(|_| e),
    }
}

/// Everything needed to work with the synced database.
async fn open_synced(dir: &Path, state: &DbState, token: &str) -> Result<DbInner, String> {
    let mut config = state.config().ok_or("Sync is not set up")?;
    let (db, conn) = open_replica(dir, &config.url, token).await?;
    let server = Server::new(&config.url, token).await?;

    let device = match open_local(dir, state.migrations()).await {
        Ok(local) => {
            // Local Dev rows may point to projects that only exist in the replica
            let _ = local.conn.execute("PRAGMA foreign_keys=OFF", ()).await;
            if !config.local_dev_moved {
                let moved = move_local_dev(&conn, &local.conn).await.and_then(|()| {
                    config.local_dev_moved = true;
                    write_sync_config(dir, &config)?;
                    *state.config.lock().unwrap() = Some(config);
                    Ok(())
                });
                if let Err(e) = moved {
                    eprintln!("[db] Local Dev rows are still in the replica: {e}");
                }
            }
            Some(local.conn)
        }
        Err(e) => {
            eprintln!("[db] {e}");
            None
        }
    };

    Ok(DbInner {
        db: Arc::new(db),
        conn,
        sync_enabled: true,
        server: Some(Arc::new(server)),
        device,
    })
}

/// Older versions kept Local Dev rows in the replica. Bring them back to this
/// device, next to the rows from before sync was turned on.
async fn move_local_dev(replica: &Connection, local: &Connection) -> Result<(), String> {
    begin_bulk(local).await?;
    let copy = async {
        for (table, _) in list_tables(replica).await? {
            if table.starts_with("local_dev_") {
                let columns = list_columns(replica, &table).await?;
                copy_rows(replica, &Target::Local(local), &table, &columns, "INSERT OR REPLACE", "", "").await?;
            }
        }
        Ok(())
    };
    finish(local, copy.await).await
}

// ── Syncing ────────────────────────────────────────────────────────

/// Pull the changes of other devices, and tell the windows how it went.
async fn sync_now(app: &tauri::AppHandle, state: &DbState) -> Result<(), String> {
    let _sync = state.sync_lock.lock().await;
    sync_locked(app, state, SYNC_TIMEOUT).await
}

/// Like `sync_now`, for callers that hold `sync_lock`.
async fn sync_locked(
    app: &tauri::AppHandle,
    state: &DbState,
    limit: Duration,
) -> Result<(), String> {
    let dir = data_dir(app)?;
    state.report(app, |s| s.status = "syncing");
    let start = std::time::Instant::now();
    let result = pull(&dir, state, limit).await;
    match &result {
        Ok(()) => {
            let changed = state.replica_changed(&dir);
            state.report(app, |s| {
                s.status = "synced";
                s.last_synced_at = Some(chrono::Utc::now().to_rfc3339());
                s.duration_ms = Some(start.elapsed().as_millis() as u64);
                s.changed = changed;
            });
        }
        Err(e) => state.report_error(app, e),
    }
    result
}

async fn pull(dir: &Path, state: &DbState, limit: Duration) -> Result<(), String> {
    let replica = {
        let guard = state.inner.lock().await;
        guard
            .as_ref()
            .and_then(|inner| Some((inner.db.clone(), inner.server.clone()?)))
            .filter(|(_, server)| !server.token.is_empty())
    };
    let (db, server) = match replica {
        Some(replica) => replica,
        None => {
            // At startup the download failed or the token could not be read. No
            // change could be saved since then, so opening it again loses nothing.
            let token = state.read_token()?;
            let opened = open_synced(dir, state, &token).await?;
            let replica = (opened.db.clone(), opened.server.clone().ok_or("No sync server")?);
            *state.inner.lock().await = Some(opened);
            state.seen.lock().unwrap().clear();
            replica
        }
    };

    let sync = || async {
        match timeout(limit, db.sync()).await {
            Ok(result) => result.map(|_| ()).map_err(|e| e.to_string()),
            Err(_) => Err("The sync server timed out".to_string()),
        }
    };
    sync().await?;

    let pending = {
        let guard = state.inner.lock().await;
        let inner = guard.as_ref().ok_or("Database not initialized")?;
        has_pending_migrations(&inner.conn, state.migrations()).await
    };
    if pending {
        // On the server, which knows what other devices already applied
        let conn = server.connect()?;
        timeout(limit, run_pending_migrations(&conn, state.migrations()))
            .await
            .map_err(|_| "The sync server timed out")??;
        sync().await?;
    }
    Ok(())
}

async fn next_sync_delay(state: &DbState) -> Option<Duration> {
    let minutes = state.config()?.sync_interval_minutes;
    if state.token_missing.load(std::sync::atomic::Ordering::Relaxed) {
        return None;
    }
    let has_replica = matches!(&*state.inner.lock().await, Some(inner) if inner.sync_enabled);
    if !has_replica {
        return Some(RECONNECT_DELAY);
    }
    if minutes == 0 {
        return None;
    }
    let offline = state.status.lock().unwrap().status == "offline";
    Some(if offline { RECONNECT_DELAY } else { Duration::from_secs(minutes * 60) })
}

/// Syncs on the chosen interval for as long as the app runs.
async fn sync_worker(app: tauri::AppHandle, mut due: bool) {
    let state = app.state::<DbState>();
    loop {
        if due {
            // The status event reports a failure
            let _ = sync_now(&app, &state).await;
        }
        due = match next_sync_delay(&state).await {
            Some(delay) => tokio::select! {
                _ = tokio::time::sleep(delay) => true,
                _ = state.wake.notified() => false,
            },
            None => {
                state.wake.notified().await;
                false
            }
        };
    }
}

fn data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|e| format!("Can't find the data folder: {e}"))
}

async fn sync_info(app: &tauri::AppHandle, state: &DbState) -> Result<SyncInfo, String> {
    let config = state.config();
    let has_replica = matches!(&*state.inner.lock().await, Some(inner) if inner.sync_enabled);
    let status = state.status.lock().unwrap().clone();
    Ok(SyncInfo {
        enabled: config.is_some(),
        read_only: config.is_some() && !has_replica,
        interval_minutes: config.as_ref().map_or(5, |c| c.sync_interval_minutes),
        url: config.map(|c| c.url).unwrap_or_default(),
        sync_db_size: std::fs::metadata(data_dir(app)?.join(REPLICA_DB)).map_or(0, |m| m.len()),
        status,
    })
}

// ── Commands ───────────────────────────────────────────────────────

/// Open the database.
///
/// - Sync is off: `badami.db`.
/// - Sync is on: the replica `badami_sync.db`, without waiting for the network.
/// - Sync is on, but there is no usable replica and the server can't be
///   reached: `badami.db`, read-only. Changes made there would be lost when the
///   replica arrives.
#[tauri::command]
pub async fn db_init(
    app: tauri::AppHandle,
    migrations: Vec<String>,
    state: tauri::State<'_, DbState>,
) -> Result<DbInitResult, String> {
    // Other windows, and a reload, use the database that is already open
    let is_open = state.inner.lock().await.is_some();
    let mut warning = None;
    if !is_open {
        let _sync = state.sync_lock.lock().await;
        if state.inner.lock().await.is_none() {
            let _ = state.migrations.set(migrations);
            warning = open_at_startup(&app, &state).await?;
        }
    }
    Ok(DbInitResult {
        sync: sync_info(&app, &state).await?,
        warning,
    })
}

/// Returns a warning when the database opened but needs attention.
async fn open_at_startup(app: &tauri::AppHandle, state: &DbState) -> Result<Option<String>, String> {
    let dir = data_dir(app)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Can't create {}: {e}", dir.display()))?;
    *state.config.lock().unwrap() = read_sync_config(&dir)?;

    let mut warning = None;
    let mut sync_first = false;
    if state.config().is_none() {
        let local = open_local(&dir, state.migrations()).await?;
        warning = local.warning;
        *state.inner.lock().await = Some(DbInner::local(local.db, local.conn));
    } else {
        // Without a token the replica can still be read
        let token = state.read_token();
        let opened = match timeout(
            STARTUP_SYNC_TIMEOUT,
            open_synced(&dir, state, token.as_deref().unwrap_or_default()),
        )
        .await
        {
            Ok(result) => result,
            Err(_) => Err("The sync server timed out".into()),
        };
        match opened {
            Ok(inner) => {
                let pending = has_pending_migrations(&inner.conn, state.migrations()).await;
                sync_first = sync_on_launch(&inner.conn).await;
                *state.inner.lock().await = Some(inner);
                state.replica_changed(&dir);
                if let Err(e) = &token {
                    state.report_error(app, e);
                    sync_first = false;
                } else if pending {
                    // Screens need the new columns, so this can't wait. A failure
                    // is reported in the sync status and tried again later.
                    let _ = sync_locked(app, state, STARTUP_SYNC_TIMEOUT).await;
                    sync_first = false;
                } else {
                    state.report(app, |s| s.status = "pending");
                }
            }
            Err(e) => {
                let local = open_local(&dir, state.migrations()).await?;
                local
                    .conn
                    .execute("PRAGMA query_only=ON", ())
                    .await
                    .map_err(|e| e.to_string())?;
                *state.inner.lock().await = Some(DbInner::local(local.db, local.conn));
                state.report_error(app, &e);
                sync_first = token.is_ok();
            }
        }
    }
    tauri::async_runtime::spawn(sync_worker(app.clone(), sync_first));
    Ok(warning)
}

async fn sync_on_launch(conn: &Connection) -> bool {
    let value = scalar(conn, "SELECT value FROM settings WHERE key = 'sync_on_launch'").await;
    !matches!(value, Ok(Value::Text(value)) if value == "false")
}

/// Execute a SELECT query and return rows as JSON objects.
#[tauri::command]
pub async fn db_query(
    sql: String,
    params: Vec<serde_json::Value>,
    state: tauri::State<'_, DbState>,
) -> Result<Vec<serde_json::Value>, String> {
    let inner = state.inner.lock().await;
    let inner = inner.as_ref().ok_or("Database not initialized")?;

    let libsql_params: Vec<Value> = params.iter().map(json_to_libsql_value).collect();

    let mut rows = inner
        .conn_for(&sql)?
        .query(&sql, libsql_params)
        .await
        .map_err(|e| format!("Query error: {e}"))?;

    let col_count = rows.column_count();
    // Normalize column names to lowercase — libSQL returns reserved keywords
    // like "key" as "KEY" (uppercased), which breaks TypeScript property access.
    let col_names: Vec<String> = (0..col_count)
        .map(|i| rows.column_name(i).unwrap_or("").to_lowercase())
        .collect();

    let mut result = Vec::new();
    while let Some(row) = rows.next().await.map_err(|e| format!("Row read error: {e}"))? {
        let mut obj = serde_json::Map::new();
        for (i, name) in col_names.iter().enumerate() {
            let val = row
                .get_value(i as i32)
                .map_err(|e| format!("Value read error: {e}"))?;
            obj.insert(name.clone(), libsql_value_to_json(val));
        }
        result.push(serde_json::Value::Object(obj));
    }

    Ok(result)
}

/// Execute a write statement (INSERT/UPDATE/DELETE) and return affected rows.
#[tauri::command]
pub async fn db_execute(
    sql: String,
    params: Vec<serde_json::Value>,
    state: tauri::State<'_, DbState>,
) -> Result<DbExecuteResult, String> {
    let inner = state.inner.lock().await;
    let inner = inner.as_ref().ok_or("Database not initialized")?;
    let conn = inner.conn_for(&sql)?;
    let is_synced = inner.sync_enabled && std::ptr::eq(conn, &inner.conn);

    let libsql_params: Vec<Value> = params.iter().map(json_to_libsql_value).collect();

    let rows_affected = conn
        .execute(&sql, libsql_params)
        .await
        .map_err(|e| explain_write_error(inner, format!("Execute error: {e}")))?;
    if is_synced {
        state.pull_after_write(inner).await;
    }

    // Get last insert rowid
    let last_insert_id = match conn.query("SELECT last_insert_rowid()", ()).await {
        Ok(mut rows) => {
            if let Ok(Some(row)) = rows.next().await {
                row.get::<i64>(0).ok()
            } else {
                None
            }
        }
        Err(_) => None,
    };

    Ok(DbExecuteResult {
        rows_affected,
        last_insert_id,
    })
}

/// Execute a batch of SQL statements (for migrations).
#[tauri::command]
pub async fn db_execute_batch(
    sql: String,
    state: tauri::State<'_, DbState>,
) -> Result<(), String> {
    let inner = state.inner.lock().await;
    let inner = inner.as_ref().ok_or("Database not initialized")?;
    if inner.sync_enabled && uses_device_table(&sql) {
        return Err("Device tables can't be part of a synced batch".into());
    }
    inner
        .conn
        .execute_batch(&sql)
        .await
        .map_err(|e| explain_write_error(inner, format!("Batch execute error: {e}")))?;
    if inner.sync_enabled {
        state.pull_after_write(inner).await;
    }
    Ok(())
}

/// Sync now, or try again to reach the server.
#[tauri::command]
pub async fn db_sync(
    state: tauri::State<'_, DbState>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    if state.config().is_none() {
        return Err("Sync is not set up".into());
    }
    sync_now(&app, &state).await?;
    // Start the interval again from here
    state.wake.notify_one();
    Ok(())
}

/// Turn on sync: upload the local data, download the synced database, and
/// switch to it. Until the last step nothing changes on this device. `token` is
/// left out to use the one in the keychain.
#[tauri::command]
pub async fn db_enable_sync(
    url: String,
    token: Option<String>,
    sync_interval_minutes: u64,
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
) -> Result<(), String> {
    let _sync = state.sync_lock.lock().await;
    if state.config().is_some() {
        return Err("Sync is already on".into());
    }
    let dir = data_dir(&app)?;
    let is_new_token = token.is_some();
    let token = match token {
        Some(token) => {
            // First, so nothing is uploaded when it can't be kept
            save_sync_token(&token)?;
            token
        }
        None => get_sync_token_from_keychain()?,
    };
    let result = enable_sync(url, token, sync_interval_minutes, &app, &state, &dir).await;
    if result.is_err() && is_new_token {
        delete_sync_token();
    }
    result
}

async fn enable_sync(
    url: String,
    token: String,
    sync_interval_minutes: u64,
    app: &tauri::AppHandle,
    state: &DbState,
    dir: &Path,
) -> Result<(), String> {
    // Held until the switch, so no change can miss the upload
    let mut guard = state.inner.lock().await;
    let local = &guard.as_ref().ok_or("Database not initialized")?.conn;

    let server = Server::new(&url, &token).await?;
    let conn = server.connect()?;
    let upload = async {
        run_pending_migrations(&conn, state.migrations()).await?;
        merge_data(local, &conn, &Target::Server(&server)).await
    };
    timeout(TRANSFER_TIMEOUT, upload)
        .await
        .map_err(|_| "The sync server timed out")??;

    // An older replica may belong to another server
    let (db, conn) = download_replica(dir, &url, &token).await?;
    let device = open_local(dir, state.migrations()).await?.conn;
    let _ = device.execute("PRAGMA foreign_keys=OFF", ()).await;

    let config = SyncConfig {
        url,
        sync_interval_minutes,
        local_dev_moved: true,
    };
    write_sync_config(dir, &config)?;
    state.token_missing.store(false, std::sync::atomic::Ordering::Relaxed);

    *guard = Some(DbInner {
        db: Arc::new(db),
        conn,
        sync_enabled: true,
        server: Some(Arc::new(server)),
        device: Some(device),
    });
    drop(guard);
    *state.config.lock().unwrap() = Some(config);
    state.replica_changed(dir);
    state.report(app, |s| {
        s.status = "synced";
        s.last_synced_at = Some(chrono::Utc::now().to_rfc3339());
        s.duration_ms = None;
        s.changed = true;
    });
    state.wake.notify_one();
    Ok(())
}

/// Go on with the same synced database and a new access token.
#[tauri::command]
pub async fn db_change_sync_token(
    token: String,
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
) -> Result<(), String> {
    let _sync = state.sync_lock.lock().await;
    let url = state.config().ok_or("Sync is not set up")?.url;
    // First, so a wrong token never replaces the one in use
    test_sync_connection(url, token.clone()).await?;
    save_sync_token(&token)?;
    state.token_missing.store(false, std::sync::atomic::Ordering::Relaxed);
    use_token(&data_dir(&app)?, &state, &token).await?;
    sync_locked(&app, &state, SYNC_TIMEOUT).await?;
    state.wake.notify_one();
    Ok(())
}

/// Prepare a read-only device fallback before closing the replica. A second
/// I/O failure during recovery must not leave the application uninitialized.
pub(super) async fn close_replica(
    dir: &Path, slot: &mut Option<DbInner>,
) -> Result<(Option<Arc<Server>>, Option<Connection>), String> {
    let db = Builder::new_local(dir.join(LOCAL_DB)).build().await.map_err(|e| e.to_string())?;
    let conn = db.connect().map_err(|e| e.to_string())?;
    conn.execute("PRAGMA query_only=ON", ()).await.map_err(|e| e.to_string())?;
    scalar(&conn, "SELECT count(*) FROM sqlite_schema").await?;
    Ok(slot.replace(DbInner::local(db, conn)).unwrap().into_parts())
}

/// Open the replica again with another token. Everything waits meanwhile.
async fn use_token(dir: &Path, state: &DbState, token: &str) -> Result<(), String> {
    let mut guard = state.inner.lock().await;
    if !matches!(&*guard, Some(inner) if inner.sync_enabled) {
        // There is no replica yet. The next sync downloads it with this token.
        return Ok(());
    }
    // Closed first: two connections must not follow the server in the same file
    let url = state.config().ok_or("Sync is not set up")?.url;
    let server = Arc::new(Server::new(&url, token).await?);
    let (old, device) = close_replica(dir, &mut guard).await?;
    match open_existing_replica(dir, &url, token).await {
        Ok((db, conn)) => *guard = Some(DbInner::synced(db, conn, (Some(server), device))),
        Err(error) => {
            if let Some(server) = old.as_ref() {
                if let Ok((db, conn)) = open_existing_replica(dir, &url, &server.token).await {
                    *guard = Some(DbInner::synced(db, conn, (old, device)));
                }
            }
            return Err(error);
        }
    }
    Ok(())
}

/// Turn off sync: copy the synced data to `badami.db` and switch to it. When
/// the last sync or the copy fails, sync stays on and nothing changes.
/// `skip_last_sync` goes on with what this device already has.
#[tauri::command]
pub async fn db_disable_sync(
    skip_last_sync: bool,
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
    vault: tauri::State<'_, super::vault::VaultState>,
) -> Result<(), String> {
    disable_sync(&data_dir(&app)?, skip_last_sync, &state, &vault).await?;
    delete_sync_token();
    state.report(&app, |s| *s = SyncStatus { changed: true, ..Default::default() });
    state.wake.notify_one();
    Ok(())
}

async fn disable_sync(
    dir: &Path,
    skip_last_sync: bool,
    state: &DbState,
    vault: &super::vault::VaultState,
) -> Result<(), String> {
    // No change of the vault can start between the check and the switch. Changes of the
    // vault take these two in the same order.
    let _writes = vault.writes.lock().await;
    let _sync = state.sync_lock.lock().await;
    if state.config().is_none() {
        return Err("Sync is not on".into());
    }
    state.refuse_unchecked_vault().await?;
    let mut guard = state.inner.lock().await;
    let current = guard.as_ref().ok_or("Database not initialized")?;

    // Without a replica, `badami.db` is what the user sees already
    if current.sync_enabled && !skip_last_sync {
        // The UI looks for this text, to offer `skip_last_sync`
        timeout(STARTUP_SYNC_TIMEOUT, current.db.sync())
            .await
            .map_err(|_| "The last sync failed: the sync server timed out".to_string())?
            .map_err(|e| format!("The last sync failed: {e}"))?;
    }
    let local = open_local(dir, state.migrations()).await?;
    if current.sync_enabled {
        let backup = backup_path(&dir.join(LOCAL_DB));
        copy_to_local(&current.conn, &local.conn, &backup).await?;
    }
    local
        .conn
        .execute(&format!("DELETE FROM settings WHERE key IN {LEGACY_SYNC_SETTINGS}"), ())
        .await
        .map_err(|e| e.to_string())?;

    // From here on the next start opens `badami.db`
    std::fs::remove_file(dir.join(SYNC_CONFIG))
        .map_err(|e| format!("Can't remove the sync settings: {e}"))?;
    *guard = Some(DbInner::local(local.db, local.conn));
    drop(guard);
    *state.config.lock().unwrap() = None;
    Ok(())
}

/// Replace the local data with the synced data. The local database can hold
/// rows that never reached the server, so it is saved to `backup` first.
async fn copy_to_local(
    replica: &Connection,
    local: &Connection,
    backup: &Path,
) -> Result<(), String> {
    local
        .execute("VACUUM INTO ?", vec![Value::Text(backup.to_string_lossy().into_owned())])
        .await
        .map_err(|e| format!("Can't back up the local database: {e}"))?;
    replace_data(replica, local).await
}

/// Change how often to sync. 0 means only by hand.
#[tauri::command]
pub async fn db_set_sync_interval(
    minutes: u64,
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
) -> Result<(), String> {
    let _sync = state.sync_lock.lock().await;
    let mut config = state.config().ok_or("Sync is not set up")?;
    config.sync_interval_minutes = minutes;
    write_sync_config(&data_dir(&app)?, &config)?;
    *state.config.lock().unwrap() = Some(config);
    state.wake.notify_one();
    Ok(())
}

/// How sync is set up on this device, and how it is doing.
#[tauri::command]
pub async fn db_get_sync_status(
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
) -> Result<SyncInfo, String> {
    sync_info(&app, &state).await
}

/// Show the folder with the databases and their backups.
#[tauri::command]
pub fn open_data_folder(app: tauri::AppHandle) -> Result<(), String> {
    open_folder(&data_dir(&app)?)
}

pub fn open_folder(folder: &Path) -> Result<(), String> {
    let opener = if cfg!(target_os = "macos") {
        "open"
    } else if cfg!(target_os = "windows") {
        "explorer"
    } else {
        "xdg-open"
    };
    std::process::Command::new(opener)
        .arg(folder)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Can't open the folder: {e}"))
}

// ── Sync token (keychain) ──────────────────────────────────────────

fn sync_token_entry() -> Result<keyring::Entry, String> {
    crate::commands::credential::keychain_entry("badami-turso", "auth-token").map_err(|e| format!("Keychain: {e}"))
}

/// Reads the token back, because a system without a supported keychain accepts
/// it and stores nothing.
fn save_sync_token(token: &str) -> Result<(), String> {
    sync_token_entry()?
        .set_password(token)
        .map_err(|e| format!("Can't save the access token to the keychain: {e}"))?;
    if sync_token_entry()?.get_password().ok().as_deref() != Some(token) {
        return Err("The system keychain didn't keep the access token".into());
    }
    Ok(())
}

fn delete_sync_token() {
    if let Ok(entry) = sync_token_entry() {
        let _ = entry.delete_credential();
    }
}

fn get_sync_token_from_keychain() -> Result<String, String> {
    sync_token_entry()?
        .get_password()
        .map_err(|e| match e {
            keyring::Error::NoEntry => "The access token is missing from the keychain".to_string(),
            e => format!("Can't read the access token from the keychain: {e}"),
        })
}

#[tauri::command]
pub async fn test_sync_connection(url: String, token: String) -> Result<serde_json::Value, String> {
    let start = std::time::Instant::now();

    // Try connecting as remote (not replica — just test connectivity)
    let conn = Server::new(&url, &token).await?.connect()?;
    timeout(Duration::from_secs(15), conn.query("SELECT 1", ()))
        .await
        .map_err(|_| "The sync server timed out")?
        .map_err(|e| e.to_string())?;

    Ok(serde_json::json!({
        "ok": true,
        "latency_ms": start.elapsed().as_millis() as u64,
    }))
}

// ── Turso Platform API helpers ─────────────────────────────────────

/// Fetch organizations for the given Platform API token.
#[tauri::command]
pub async fn turso_list_organizations(
    platform_token: String,
) -> Result<serde_json::Value, String> {
    let client = reqwest::Client::new();
    let resp = client
        .get("https://api.turso.tech/v1/organizations")
        .header("Authorization", format!("Bearer {platform_token}"))
        .send()
        .await
        .map_err(|e| format!("Request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("API error ({status}): {body}"));
    }

    resp.json::<serde_json::Value>()
        .await
        .map_err(|e| format!("Parse error: {e}"))
}

/// Fetch available regions from Turso Platform API.
#[tauri::command]
pub async fn turso_list_regions(
    platform_token: String,
) -> Result<serde_json::Value, String> {
    let client = reqwest::Client::new();
    let resp = client
        .get("https://api.turso.tech/v1/locations")
        .header("Authorization", format!("Bearer {platform_token}"))
        .send()
        .await
        .map_err(|e| format!("Request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("API error ({status}): {body}"));
    }

    resp.json::<serde_json::Value>()
        .await
        .map_err(|e| format!("Parse error: {e}"))
}

/// Create a new Turso database via Platform API.
#[tauri::command]
pub async fn turso_create_database(
    platform_token: String,
    org_slug: String,
    db_name: String,
    region: String,
) -> Result<serde_json::Value, String> {
    let client = reqwest::Client::new();
    let resp = client
        .post(format!(
            "https://api.turso.tech/v1/organizations/{org_slug}/databases"
        ))
        .header("Authorization", format!("Bearer {platform_token}"))
        .json(&serde_json::json!({
            "name": db_name,
            "group": "default",
            "primary": region,
        }))
        .send()
        .await
        .map_err(|e| format!("Request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("API error ({status}): {body}"));
    }

    resp.json::<serde_json::Value>()
        .await
        .map_err(|e| format!("Parse error: {e}"))
}

/// Generate an auth token for a Turso database.
#[tauri::command]
pub async fn turso_create_token(
    platform_token: String,
    org_slug: String,
    db_name: String,
) -> Result<serde_json::Value, String> {
    let client = reqwest::Client::new();
    let resp = client
        .post(format!(
            "https://api.turso.tech/v1/organizations/{org_slug}/databases/{db_name}/auth/tokens"
        ))
        .header("Authorization", format!("Bearer {platform_token}"))
        .json(&serde_json::json!({}))
        .send()
        .await
        .map_err(|e| format!("Request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("API error ({status}): {body}"));
    }

    resp.json::<serde_json::Value>()
        .await
        .map_err(|e| format!("Parse error: {e}"))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub struct TempDir(pub PathBuf);

    impl TempDir {
        pub fn new() -> Self {
            use std::sync::atomic::{AtomicU32, Ordering};
            static NEXT: AtomicU32 = AtomicU32::new(0);
            let name = format!(
                "badami-db-test-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            );
            let dir = std::env::temp_dir().join(name);
            std::fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// The migrations that ship with the app.
    pub fn migrations() -> Vec<String> {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/db/migrations");
        let mut files: Vec<_> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|path| path.extension().is_some_and(|ext| ext == "sql"))
            .collect();
        files.sort();
        files.iter().map(|path| std::fs::read_to_string(path).unwrap()).collect()
    }

    /// Version 1.20 had the migrations up to 026.
    const LAST_OF_1_20: usize = 26;

    /// What goes wrong with the next transaction.
    #[derive(Default)]
    pub struct Faults {
        /// It fails after this many statements
        pub fail_after: Option<usize>,
        /// Another computer writes this just before it
        pub others: Vec<(String, Vec<Value>)>,
        /// The connection drops before it is sent
        pub lose_request: bool,
        /// The connection drops before the answer comes
        pub lose_answer: bool,
        /// The app is killed after it was committed
        pub abort: bool,
        /// Nothing can be downloaded. Stays until it is unset.
        pub offline: bool,
        /// The same, from the next transaction on
        pub offline_later: bool,
        /// Behave like a synced vault, where an answer proves little
        pub synced: bool,
        /// The next transaction only arrives with `release`, or at the one after it
        pub hold: bool,
        pub release_at_next: bool,
        pub held: Option<Vec<(String, Vec<Value>)>>,
        /// It was saved, and the answer is this error
        pub wrong_answer: Option<String>,
        /// Every statement that was sent
        pub log: Vec<String>,
    }

    pub async fn may_disable_sync(state: &DbState) -> Result<(), String> {
        state.refuse_unchecked_vault().await
    }

    /// Turn sync off without its last sync, as the command does.
    pub async fn turn_off_sync(dir: &Path, state: &DbState, vault: &super::super::vault::VaultState) -> Result<(), String> {
        let config = SyncConfig { url: String::new(), sync_interval_minutes: 0, local_dev_moved: true };
        write_sync_config(dir, &config)?;
        *state.config.lock().unwrap() = Some(config);
        disable_sync(dir, true, state, vault).await
    }

    pub async fn change_token(dir: &Path, state: &DbState, token: &str) -> Result<(), String> {
        use_token(dir, state, token).await
    }

    /// The server gets to a request that it didn't answer in time.
    pub async fn release(state: &DbState) -> Result<u64, String> {
        let held = state.faults.lock().unwrap().held.take().unwrap();
        let guard = state.inner.lock().await;
        let inner = guard.as_ref().unwrap();
        match &inner.server {
            Some(server) => server.transaction(held, true).await,
            None => transaction(&inner.conn, held).await,
        }
    }

    pub async fn before_transaction(
        state: &DbState,
        mut statements: Vec<(String, Vec<Value>)>,
    ) -> Result<Vec<(String, Vec<Value>)>, String> {
        let (others, fail_after, is_lost) = {
            let mut faults = state.faults.lock().unwrap();
            let others = std::mem::take(&mut faults.others);
            faults.offline |= std::mem::take(&mut faults.offline_later);
            (others, faults.fail_after.take(), std::mem::take(&mut faults.lose_request))
        };
        if !others.is_empty() {
            let guard = state.inner.lock().await;
            let inner = guard.as_ref().unwrap();
            match &inner.server {
                Some(server) => server.transaction(others, true).await?,
                None => transaction(&inner.conn, others).await?,
            };
        }
        if std::mem::take(&mut state.faults.lock().unwrap().release_at_next) {
            release(state).await.unwrap();
        }
        if is_lost {
            return Err(MAYBE_SAVED.into());
        }
        {
            let mut faults = state.faults.lock().unwrap();
            if std::mem::take(&mut faults.hold) {
                faults.held = Some(statements);
                return Err(MAYBE_SAVED.into());
            }
        }
        if let Some(count) = fail_after.filter(|count| *count < statements.len()) {
            statements.truncate(count);
            statements.push(("INSERT INTO interrupted VALUES (1)".into(), vec![]));
        }
        Ok(statements)
    }

    pub fn log(state: &DbState, statements: &[(String, Vec<Value>)]) {
        let line = |(sql, params): &(String, Vec<Value>)| {
            let sql = sql.split_whitespace().collect::<Vec<_>>().join(" ");
            match params.first() {
                Some(Value::Text(key)) if sql.contains("device_settings") => format!("{sql} [{key}]"),
                _ => sql,
            }
        };
        state.faults.lock().unwrap().log.extend(statements.iter().map(line));
    }

    /// A synced computer with the schema of version 1.20, on the server too.
    pub async fn turn_on_old_sync(state: &DbState, dir: &Path, url: &str) -> Result<(), String> {
        let mut old = migrations();
        old.truncate(LAST_OF_1_20);
        let _ = state.migrations.set(old);
        {
            let guard = state.inner.lock().await;
            let local = &guard.as_ref().unwrap().conn;
            let server = Server::new(url, "").await?;
            let conn = server.connect()?;
            run_pending_migrations(&conn, state.migrations()).await?;
            for (table, _) in list_tables(local).await? {
                if is_user_table(&table) {
                    let columns = list_columns(local, &table).await?;
                    let target = Target::Server(&server);
                    copy_rows(local, &target, &table, &columns, "INSERT OR REPLACE", "", "").await?;
                }
            }
        }
        drop(download_replica(dir, url, "").await?);
        *state.config.lock().unwrap() =
            Some(SyncConfig { url: url.into(), sync_interval_minutes: 0, local_dev_moved: true });
        let opened = open_synced(dir, state, "").await?;
        *state.inner.lock().await = Some(opened);
        Ok(())
    }

    /// `badami.db` of version 1.20.
    pub async fn old_local_database(dir: &Path) -> DbState {
        let mut old = migrations();
        old.truncate(LAST_OF_1_20);
        let local = open_local(dir, &old).await.unwrap();
        let state = DbState::new();
        *state.inner.lock().await = Some(DbInner::local(local.db, local.conn));
        state
    }

    /// What the app does with a replica at its start: open it, and update the server.
    pub async fn start_synced(dir: &Path, url: &str) -> DbState {
        let state = reopen_synced(dir, url).await;
        // Without a token `pull` asks the keychain
        let opened = open_synced(dir, &state, "test").await.unwrap();
        *state.inner.lock().await = Some(opened);
        pull(dir, &state, SYNC_TIMEOUT).await.unwrap();
        state
    }

    /// Every row of every table, as text.
    pub async fn dump(conn: &Connection) -> Vec<String> {
        let mut lines = Vec::new();
        for (table, _) in list_tables(conn).await.unwrap() {
            let columns = list_columns(conn, &table).await.unwrap();
            let mut rows = conn.query(&format!("SELECT * FROM \"{table}\""), ()).await.unwrap();
            while let Some(row) = rows.next().await.unwrap() {
                let values: Vec<_> = columns
                    .iter()
                    .enumerate()
                    .map(|(i, (name, _))| (name, row.get_value(i as i32).unwrap()))
                    .filter(|(_, value)| *value != Value::Null)
                    .map(|(name, value)| format!("{name}={value:?}"))
                    .collect();
                lines.push(format!("{table}: {}", values.join(", ")));
            }
        }
        lines.sort();
        lines
    }

    /// The dumps of the server and of `badami.db`.
    pub async fn dumps(state: &DbState) -> (Vec<String>, Vec<String>) {
        let guard = state.inner.lock().await;
        let inner = guard.as_ref().unwrap();
        let server = inner.server.as_ref().unwrap().connect().unwrap();
        (dump(&server).await, dump(inner.device.as_ref().unwrap()).await)
    }

    #[track_caller]
    pub fn use_of_keychain_stops<T>(run: impl FnOnce() -> T) {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(run));
        let panic = result.err().expect("it went on");
        assert_eq!(panic.downcast_ref::<&str>(), Some(&"a test wants the system keychain"));
    }

    pub fn sync_token_stops() {
        use_of_keychain_stops(|| DbState::new().read_token());
        use_of_keychain_stops(|| save_sync_token("x"));
        use_of_keychain_stops(delete_sync_token);
    }

    /// The replica without `badami.db`, as when that can't be opened.
    pub async fn without_device(state: &DbState) {
        state.inner.lock().await.as_mut().unwrap().device = None;
    }

    pub fn after_transaction(state: &DbState, result: &Result<u64, String>) -> Result<(), String> {
        let mut faults = state.faults.lock().unwrap();
        if result.is_ok() && faults.abort {
            std::process::abort();
        }
        if let Some(error) = faults.wrong_answer.take_if(|_| result.is_ok()) {
            return Err(error);
        }
        match result.is_ok() && std::mem::take(&mut faults.lose_answer) {
            true => Err(MAYBE_SAVED.into()),
            false => Ok(()),
        }
    }

    /// A database in memory with every migration.
    pub async fn memory_database() -> DbState {
        let db = Builder::new_local(":memory:").build().await.unwrap();
        let conn = db.connect().unwrap();
        run_pending_migrations(&conn, &migrations()).await.unwrap();
        let state = DbState::new();
        *state.inner.lock().await = Some(DbInner::local(db, conn));
        state
    }

    /// Open the synced database of a folder again, like a new start of the app.
    pub async fn reopen_synced(dir: &Path, url: &str) -> DbState {
        let state = DbState::new();
        let _ = state.migrations.set(migrations());
        *state.config.lock().unwrap() =
            Some(SyncConfig { url: url.into(), sync_interval_minutes: 0, local_dev_moved: true });
        let opened = open_synced(dir, &state, "").await.unwrap();
        *state.inner.lock().await = Some(opened);
        state
    }

    /// `badami.db` as the app shows it when sync is on but the replica is missing.
    pub async fn stale_copy(dir: &Path) -> DbState {
        let state = local_database(dir).await;
        *state.config.lock().unwrap() =
            Some(SyncConfig { url: "x".into(), sync_interval_minutes: 0, local_dev_moved: true });
        state
    }

    /// Use the database of `replica` as if it was synced, next to `badami.db` in `dir`.
    pub async fn beside_replica(replica: DbState, dir: &Path) -> DbState {
        let device = open_local(dir, &migrations()).await.unwrap().conn;
        device.execute("PRAGMA foreign_keys=OFF", ()).await.unwrap();
        {
            let mut guard = replica.inner.lock().await;
            let inner = guard.as_mut().unwrap();
            inner.sync_enabled = true;
            inner.device = Some(device);
        }
        replica
    }

    /// `badami.db` in a folder, opened and updated like the app does it.
    pub async fn local_database(dir: &Path) -> DbState {
        let local = open_local(dir, &migrations()).await.unwrap();
        assert_eq!(local.warning, None);
        let state = DbState::new();
        *state.inner.lock().await = Some(DbInner::local(local.db, local.conn));
        state
    }

    /// Upload `badami.db`, download the replica and switch to it, like
    /// `enable_sync` without the app.
    pub async fn turn_on_sync(state: &DbState, dir: &Path, url: &str) -> Result<(), String> {
        let _ = state.migrations.set(migrations());
        {
            let guard = state.inner.lock().await;
            let server = Server::new(url, "").await?;
            let conn = server.connect()?;
            run_pending_migrations(&conn, state.migrations()).await?;
            merge_data(&guard.as_ref().unwrap().conn, &conn, &Target::Server(&server)).await?;
        }
        drop(download_replica(dir, url, "").await?);
        *state.config.lock().unwrap() =
            Some(SyncConfig { url: url.into(), sync_interval_minutes: 0, local_dev_moved: true });
        let opened = open_synced(dir, state, "").await?;
        *state.inner.lock().await = Some(opened);
        Ok(())
    }

    /// Merge a device into a server as turning on sync does.
    pub async fn merge_into(local: &DbState, server: &DbState) -> Result<(), String> {
        let (local, server) = (local.inner.lock().await, server.inner.lock().await);
        let server = &server.as_ref().unwrap().conn;
        merge_data(&local.as_ref().unwrap().conn, server, &Target::Local(server)).await
    }

    async fn connect(path: &Path) -> Connection {
        let db = Builder::new_local(path).build().await.unwrap();
        let conn = db.connect().unwrap();
        conn.execute("PRAGMA foreign_keys=ON", ()).await.unwrap();
        conn
    }

    async fn migrated(path: &Path) -> Connection {
        let conn = connect(path).await;
        run_pending_migrations(&conn, &migrations()).await.unwrap();
        conn
    }

    async fn add_task(conn: &Connection, id: &str, title: &str, updated_at: &str) {
        conn.execute(
            "INSERT INTO tasks (id, title, created_at, updated_at) VALUES (?, ?, 'x', ?)",
            vec![id, title, updated_at].into_iter().map(Value::from).collect::<Vec<_>>(),
        )
        .await
        .unwrap();
    }

    async fn text(conn: &Connection, sql: &str) -> String {
        match scalar(conn, sql).await.unwrap() {
            Value::Text(text) => text,
            Value::Integer(n) => n.to_string(),
            other => format!("{other:?}"),
        }
    }

    const TITLES: &str = "SELECT group_concat(title, ',') FROM (SELECT title FROM tasks ORDER BY id)";

    #[test]
    fn semicolons_in_comments_and_strings_do_not_split() {
        let sql = "-- one; two\nINSERT INTO a VALUES ('x;y', '--'); -- end;\n\nDROP TABLE b;\n";
        assert_eq!(
            split_statements(sql),
            ["INSERT INTO a VALUES ('x;y', '--')", "DROP TABLE b"]
        );
    }

    #[tokio::test]
    async fn shipped_migrations_all_apply_to_a_new_database() {
        let dir = TempDir::new();
        let conn = migrated(&dir.0.join("a.db")).await;
        assert!(!has_pending_migrations(&conn, &migrations()).await);
        let port = "SELECT value FROM local_dev_settings WHERE key = 'https_port'";
        assert_eq!(text(&conn, port).await, "8443");
        assert!(is_intact(&conn).await);
    }

    #[tokio::test]
    async fn pending_migrations_keep_the_rows_of_an_older_database() {
        let dir = TempDir::new();
        let conn = connect(&dir.0.join("a.db")).await;
        let all = migrations();
        run_pending_migrations(&conn, &all[..6]).await.unwrap();
        conn.execute_batch(
            "INSERT INTO projects (id, name, created_at, updated_at) VALUES ('p', 'P', 'x', 'x');
             INSERT INTO server_credentials (id, project_id, name, protocol, host, port, username, auth_type, created_at, updated_at)
               VALUES ('s', 'p', 'S', 'ssh', 'h', 22, 'u', 'password', 'x', 'x');
             INSERT INTO file_bookmarks (id, server_id, name, remote_path, created_at)
               VALUES ('b', 's', 'B', '/', 'x');",
        )
        .await
        .unwrap();
        add_task(&conn, "t", "old", "1").await;

        run_pending_migrations(&conn, &all).await.unwrap();

        assert_eq!(text(&conn, TITLES).await, "old");
        assert_eq!(text(&conn, "SELECT name FROM server_credentials").await, "S");
        // 007 rebuilds the table that bookmarks refer to
        assert_eq!(text(&conn, "SELECT name FROM file_bookmarks").await, "B");
        assert_eq!(text(&conn, "SELECT COUNT(verifier) FROM vault_config").await, "0");
        assert_eq!(text(&conn, "PRAGMA foreign_keys").await, "1");
    }

    #[tokio::test]
    async fn a_failed_migration_is_undone_and_not_marked() {
        let dir = TempDir::new();
        let conn = connect(&dir.0.join("a.db")).await;
        let good = "CREATE TABLE a (x TEXT)".to_string();
        let broken = "INSERT INTO a VALUES ('half'); INSERT INTO missing VALUES (1)".to_string();
        let last = "CREATE TABLE b (x TEXT)".to_string();

        let error = run_pending_migrations(&conn, &[good.clone(), broken, last.clone()])
            .await
            .unwrap_err();
        assert!(error.contains("update 2") && error.contains("missing"), "{error}");
        assert_eq!(applied_migrations(&conn).await, [0].into());
        assert_eq!(text(&conn, "SELECT COUNT(*) FROM a").await, "0");

        let fixed = "INSERT INTO a VALUES ('whole'); ALTER TABLE a ADD COLUMN x TEXT".to_string();
        run_pending_migrations(&conn, &[good, fixed, last]).await.unwrap();
        assert_eq!(applied_migrations(&conn).await, [0, 1, 2].into());
        assert_eq!(text(&conn, "SELECT x FROM a").await, "whole");
    }

    #[tokio::test]
    async fn turning_sync_off_keeps_what_changed_during_sync() {
        let dir = TempDir::new();
        let local = migrated(&dir.0.join("local.db")).await;
        let replica = migrated(&dir.0.join("replica.db")).await;
        add_task(&local, "1", "stale", "1").await;
        add_task(&local, "2", "deleted during sync", "1").await;
        add_task(&replica, "1", "edited", "2").await;
        add_task(&replica, "3", "new", "2").await;
        replica
            .execute_batch(
                "INSERT INTO labels (id, name) VALUES ('l', 'L');
                 INSERT INTO task_labels (task_id, label_id) VALUES ('3', 'l');
                 UPDATE settings SET value = 'light' WHERE key = 'app_theme';
                 UPDATE local_dev_settings SET value = 'other' WHERE key = 'tld';
                 INSERT INTO device_settings VALUES ('ai_providers', 'other device');
                 ALTER TABLE tasks ADD COLUMN from_newer_version TEXT DEFAULT 'kept';",
            )
            .await
            .unwrap();
        for i in 0..250 {
            add_task(&replica, &format!("4-{i:03}"), "many", "2").await;
        }

        local
            .execute("INSERT INTO device_settings VALUES ('ai_providers', 'mine')", ())
            .await
            .unwrap();

        let backup = dir.0.join("backup.db");
        copy_to_local(&replica, &local, &backup).await.unwrap();

        assert_eq!(text(&local, "SELECT value FROM device_settings").await, "mine");
        assert_eq!(text(&local, "SELECT title FROM tasks WHERE id = '1'").await, "edited");
        assert_eq!(text(&local, "SELECT COUNT(*) FROM tasks").await, "252");
        assert_eq!(text(&local, "SELECT COUNT(*) FROM tasks WHERE id = '2'").await, "0");
        assert_eq!(text(&local, "SELECT from_newer_version FROM tasks LIMIT 1").await, "kept");
        assert_eq!(text(&local, "SELECT label_id FROM task_labels").await, "l");
        let theme = "SELECT value FROM settings WHERE key = 'app_theme'";
        assert_eq!(text(&local, theme).await, "light");
        let tld = "SELECT value FROM local_dev_settings WHERE key = 'tld'";
        assert_eq!(text(&local, tld).await, "test");
        assert_eq!(text(&connect(&backup).await, TITLES).await, "stale,deleted during sync");
    }

    #[test]
    fn device_tables_are_found_by_table_name_only() {
        for sql in [
            "select * from \"device_settings\"",
            "insert into \"device_settings\" (\"key\", \"value\") values (?, ?)",
            "INSERT OR REPLACE INTO device_settings VALUES (1)",
            "update \"local_dev_sites\" set \"name\" = ?",
            "delete\nfrom local_dev_sites",
            "SELECT * FROM (SELECT 1) JOIN Device_Settings",
        ] {
            assert!(uses_device_table(sql), "{sql}");
        }
        for sql in [
            "select \"device_name\" from \"servers\" where \"device_id\" = ?",
            "insert into notes values ('copied from device_settings', 'it''s from local_dev_sites')",
            "update tasks set title = 'from ''device_settings'",
            "insert into a (x) values (1) on conflict (x) do update set device_name = 1",
            "select \"from\", device_x from tasks",
        ] {
            assert!(!uses_device_table(sql), "{sql}");
        }
    }

    #[tokio::test]
    async fn device_rows_never_reach_the_synced_database() {
        let dir = TempDir::new();
        let local = migrated(&dir.0.join("local.db")).await;
        let replica = migrated(&dir.0.join("replica.db")).await;
        let mut inner = DbInner::local(
            Builder::new_local(dir.0.join("replica.db")).build().await.unwrap(),
            replica.clone(),
        );
        inner.sync_enabled = true;
        let insert = "insert into \"device_settings\" values ('ai_providers', 'secret')";

        // Without the local database the write fails instead of leaking
        assert!(inner.conn_for(insert).is_err());

        inner.device = Some(local.clone());
        inner.conn_for(insert).unwrap().execute(insert, ()).await.unwrap();
        let count = "SELECT COUNT(*) FROM device_settings";
        assert_eq!(text(&local, count).await, "1");
        assert_eq!(text(&replica, count).await, "0");

        // Turning sync on, with a key that was not moved out of `settings` yet
        local
            .execute("INSERT INTO settings VALUES ('openrouter_api_key', 'secret')", ())
            .await
            .unwrap();
        merge_data(&local, &replica, &Target::Local(&replica)).await.unwrap();
        assert_eq!(text(&replica, count).await, "0");
        let key = "SELECT COUNT(*) FROM settings WHERE value = 'secret'";
        assert_eq!(text(&replica, key).await, "0");
    }

    #[tokio::test]
    async fn a_failed_copy_changes_nothing() {
        let dir = TempDir::new();
        let local = migrated(&dir.0.join("local.db")).await;
        let replica = migrated(&dir.0.join("replica.db")).await;
        add_task(&local, "1", "local", "1").await;
        add_task(&replica, "1", "synced", "2").await;
        add_task(&replica, "2", "blocked", "2").await;
        local
            .execute(
                "CREATE TRIGGER block BEFORE INSERT ON tasks WHEN NEW.title = 'blocked' \
                 BEGIN SELECT RAISE(ABORT, 'disk full'); END",
                (),
            )
            .await
            .unwrap();

        let error = replace_data(&replica, &local).await.unwrap_err();

        assert!(error.contains("disk full"), "{error}");
        assert_eq!(text(&local, TITLES).await, "local");
        assert_eq!(text(&replica, TITLES).await, "synced,blocked");
        assert!(local.is_autocommit());
        assert_eq!(text(&local, "PRAGMA foreign_keys").await, "1");
    }

    #[tokio::test]
    async fn turning_sync_on_keeps_the_newer_version_of_a_row() {
        let dir = TempDir::new();
        let local = migrated(&dir.0.join("local.db")).await;
        let server = migrated(&dir.0.join("server.db")).await;
        add_task(&local, "1", "local is newer", "2").await;
        add_task(&server, "1", "old", "1").await;
        add_task(&local, "2", "old", "1").await;
        add_task(&server, "2", "server is newer", "2").await;
        add_task(&local, "3", "only local", "1").await;
        local
            .execute("UPDATE settings SET value = 'true' WHERE key = 'sync_enabled'", ())
            .await
            .unwrap();

        merge_data(&local, &server, &Target::Local(&server)).await.unwrap();

        assert_eq!(text(&server, TITLES).await, "local is newer,server is newer,only local");
        let flag = "SELECT value FROM settings WHERE key = 'sync_enabled'";
        assert_eq!(text(&server, flag).await, "false");
    }

    #[tokio::test]
    async fn only_the_first_device_brings_its_settings() {
        let dir = TempDir::new();
        let first = migrated(&dir.0.join("first.db")).await;
        let second = migrated(&dir.0.join("second.db")).await;
        let server = migrated(&dir.0.join("server.db")).await;
        add_task(&first, "1", "T", "1").await;
        let light = "UPDATE settings SET value = 'light' WHERE key = 'app_theme'";
        first.execute(light, ()).await.unwrap();

        merge_data(&first, &server, &Target::Local(&server)).await.unwrap();
        merge_data(&second, &server, &Target::Local(&server)).await.unwrap();

        let theme = "SELECT value FROM settings WHERE key = 'app_theme'";
        assert_eq!(text(&server, theme).await, "light");
    }

    #[test]
    fn a_server_transaction_commits_or_rolls_back() {
        let request = hrana_transaction(
            vec![("INSERT INTO a VALUES (?, ?)".into(), vec![Value::Integer(1), Value::Null])],
            false,
        );
        let steps = request["requests"][0]["batch"]["steps"].as_array().unwrap();
        let sql: Vec<_> = steps.iter().map(|s| s["stmt"]["sql"].as_str().unwrap()).collect();
        assert_eq!(
            sql,
            [
                "PRAGMA foreign_keys=OFF",
                "BEGIN IMMEDIATE",
                "INSERT INTO a VALUES (?, ?)",
                "COMMIT",
                "ROLLBACK"
            ]
        );
        assert_eq!(steps[3]["condition"], serde_json::json!({ "type": "ok", "step": 2 }));
        assert_eq!(steps[4]["condition"]["cond"]["step"], 3);

        let failed = serde_json::json!({ "results": [{ "type": "ok", "response": { "result": {
            "step_results": [{ "affected_row_count": 0 }, null, null, null],
            "step_errors": [null, { "message": "UNIQUE failed" }, null, null],
        } } }] });
        assert_eq!(hrana_result(&failed), Err("UNIQUE failed".into()));
    }

    /// Needs a libsql-server that checks tokens (`--auth-jwt-key-file`), and a
    /// token it accepts in `BADAMI_TEST_TOKEN`.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn a_new_token_replaces_a_revoked_one() {
        let url = std::env::var("BADAMI_TEST_AUTH_SERVER").unwrap();
        let good = std::env::var("BADAMI_TEST_TOKEN").unwrap();
        let revoked = "eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.e30.AAAA";
        assert!(test_sync_connection(url.clone(), revoked.into()).await.is_err());
        test_sync_connection(url.clone(), good.clone()).await.unwrap();

        let dir = TempDir::new();
        let conn = Server::new(&url, &good).await.unwrap().connect().unwrap();
        run_pending_migrations(&conn, &migrations()).await.unwrap();
        let state = DbState::new();
        let _ = state.migrations.set(migrations());
        *state.config.lock().unwrap() =
            Some(SyncConfig { url: url.clone(), sync_interval_minutes: 0, local_dev_moved: true });
        *state.inner.lock().await = Some(open_synced(&dir.0, &state, &good).await.unwrap());
        let add = |id: &'static str| {
            let state = &state;
            async move {
                let guard = state.inner.lock().await;
                let sql = "INSERT INTO settings (key, value) VALUES (?, 'x')";
                guard.as_ref().unwrap().conn.execute(sql, vec![Value::Text(id.into())]).await
            }
        };
        let id = |name: &str| -> &'static str {
            Box::leak(format!("{name}-{}", dir.0.display()).into_boxed_str())
        };
        add(id("before")).await.unwrap();

        // Like a start of the app after the token was revoked
        use_token(&dir.0, &state, revoked).await.unwrap();
        assert!(pull(&dir.0, &state, SYNC_TIMEOUT).await.is_err());
        assert!(add(id("refused")).await.is_err());

        use_token(&dir.0, &state, &good).await.unwrap();
        pull(&dir.0, &state, SYNC_TIMEOUT).await.unwrap();
        add(id("after")).await.unwrap();
        let count = format!("SELECT COUNT(*) FROM settings WHERE key LIKE '%{}'", dir.0.display());
        assert_eq!(text(&conn, &count).await, "2");
        pull(&dir.0, &state, SYNC_TIMEOUT).await.unwrap();
        assert_eq!(text(&state.inner.lock().await.as_ref().unwrap().conn, &count).await, "2");
    }

    /// Needs a running libsql-server:
    /// `docker run --rm -p 8099:8080 ghcr.io/tursodatabase/libsql-server`, then
    /// `BADAMI_TEST_SERVER=http://127.0.0.1:8099 cargo test --lib real_server -- --ignored`
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn real_server_round_trip() {
        let url = std::env::var("BADAMI_TEST_SERVER").unwrap();
        let dir = TempDir::new();
        let local = migrated(&dir.0.join("local.db")).await;
        for i in 0..250 {
            add_task(&local, &format!("{i:03}"), "it's; \"quoted\"", "1").await;
        }
        // The child is uploaded before its parent
        local
            .execute_batch(
                "UPDATE tasks SET parent_id = '249' WHERE id = '000';
                 INSERT INTO pem_keys (id, alias, encrypted_data, iv, created_at) VALUES ('k', 'K', x'00ff10', x'01', 'x');",
            )
            .await
            .unwrap();

        let server = Server::new(&url, "").await.unwrap();
        let conn = server.connect().unwrap();
        run_pending_migrations(&conn, &migrations()).await.unwrap();
        merge_data(&local, &conn, &Target::Server(&server)).await.unwrap();
        merge_data(&local, &conn, &Target::Server(&server)).await.unwrap();

        let (db, replica) = download_replica(&dir.0, &url, "").await.unwrap();
        assert_eq!(text(&replica, "SELECT COUNT(*) FROM tasks").await, "250");
        assert_eq!(text(&replica, "SELECT title FROM tasks LIMIT 1").await, "it's; \"quoted\"");
        assert_eq!(text(&replica, "SELECT hex(encrypted_data) FROM pem_keys").await, "00FF10");
        assert!(!has_pending_migrations(&replica, &migrations()).await);

        let insert = |id: &str| {
            let sql = "INSERT INTO labels (id, name) VALUES (?, ?)".to_string();
            (sql, vec![Value::from(id), Value::from(id)])
        };
        assert!(server.transaction(vec![insert("a"), insert("a")], true).await.is_err());
        assert_eq!(server.transaction(vec![insert("a"), insert("b")], true).await, Ok(2));
        replica.execute("INSERT INTO labels (id, name) VALUES ('c', 'c')", ()).await.unwrap();
        db.sync().await.unwrap();
        assert_eq!(text(&replica, "SELECT COUNT(*) FROM labels").await, "3");

        drop((db, replica));
        let (_db, replica) = open_replica(&dir.0, &url, "").await.unwrap();
        copy_to_local(&replica, &local, &dir.0.join("backup.db")).await.unwrap();
        assert_eq!(text(&local, "SELECT COUNT(*) FROM labels").await, "3");
    }

    async fn add_vault(conn: &Connection, salt: &str, id: &str) {
        conn.execute_batch(&format!(
            "UPDATE vault_config SET has_master_password = 1, argon2_salt = '{salt}';
             INSERT INTO credentials (id, type, name, created_at, updated_at) VALUES ('{id}', 'login', 'C', 'x', 'x');
             INSERT INTO credential_fields (id, credential_id, field_key, field_label, encrypted_value)
               VALUES ('{id}', '{id}', 'password', 'Password', '[1]');"
        ))
        .await
        .unwrap();
    }

    /// Set the password field the way `credential_save` does.
    async fn set_secret(conn: &Connection, id: &str, secret: &str, updated_at: &str) {
        conn.execute_batch(&format!(
            "INSERT INTO credentials (id, type, name, created_at, updated_at)
               VALUES ('{id}', 'login', 'Name of {id}', 'x', '{updated_at}')
               ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at;
             DELETE FROM credential_fields WHERE credential_id = '{id}';
             INSERT INTO credential_fields (id, credential_id, field_key, field_label, encrypted_value)
               VALUES ('{id}-{secret}', '{id}', 'password', 'Password', '{secret}');
             INSERT INTO credential_env_vars (id, credential_id, var_key, encrypted_value, iv)
               VALUES ('var-{id}', '{id}', 'KEY', '{secret}', 'iv')
               ON CONFLICT(id) DO UPDATE SET encrypted_value = excluded.encrypted_value;"
        ))
        .await
        .unwrap();
    }

    const SECRETS_OF_ALL: &str = "SELECT group_concat(secret, ',') FROM ( \
        SELECT credential_id || '=' || encrypted_value AS secret FROM credential_fields \
        UNION ALL SELECT credential_id || '=' || encrypted_value FROM credential_env_vars \
        ORDER BY secret)";

    #[tokio::test]
    async fn the_newer_credential_brings_all_its_secrets() {
        let dir = TempDir::new();
        let local = migrated(&dir.0.join("local.db")).await;
        let server = migrated(&dir.0.join("server.db")).await;
        set_secret(&server, "a", "old", "1").await;
        set_secret(&local, "a", "new", "2").await;
        set_secret(&server, "b", "new", "2").await;
        set_secret(&local, "b", "old", "1").await;
        set_secret(&local, "c", "mine", "1").await;

        merge_data(&local, &server, &Target::Local(&server)).await.unwrap();
        merge_data(&local, &server, &Target::Local(&server)).await.unwrap();

        let expected = "a=new,a=new,b=new,b=new,c=mine,c=mine";
        assert_eq!(text(&server, SECRETS_OF_ALL).await, expected);
    }

    #[tokio::test]
    async fn rows_without_a_time_follow_their_parent() {
        let dir = TempDir::new();
        let local = migrated(&dir.0.join("local.db")).await;
        let server = migrated(&dir.0.join("server.db")).await;
        for conn in [&local, &server] {
            add_task(conn, "edited", "T", "1").await;
            add_task(conn, "same", "T", "1").await;
            conn.execute_batch(
                "INSERT INTO labels (id, name) VALUES ('l1', '1'), ('l2', '2');
                 INSERT INTO task_labels VALUES ('edited', 'l1');
                 INSERT INTO reminders VALUES ('r', 'same', 'x', 0, 'x');
                 INSERT INTO api_collections (id, name, created_at, updated_at) VALUES ('c', 'C', 'x', '1');
                 INSERT INTO api_folders (id, collection_id, name) VALUES ('f', 'c', 'old');
                 INSERT INTO api_collection_variables (id, collection_id, var_key) VALUES ('v1', 'c', 'OLD');",
            )
            .await
            .unwrap();
        }
        local
            .execute_batch(
                "UPDATE tasks SET updated_at = '2' WHERE id = 'edited';
                 DELETE FROM task_labels;
                 INSERT INTO task_labels VALUES ('edited', 'l2'), ('same', 'l1');
                 UPDATE reminders SET is_sent = 1;
                 UPDATE api_collections SET updated_at = '2';
                 UPDATE api_folders SET name = 'new';
                 DELETE FROM api_collection_variables;
                 INSERT INTO api_collection_variables (id, collection_id, var_key) VALUES ('v2', 'c', 'NEW');",
            )
            .await
            .unwrap();
        // Requests of other devices may be in it
        server
            .execute("INSERT INTO api_folders (id, collection_id, name) VALUES ('g', 'c', 'other')", ())
            .await
            .unwrap();

        merge_data(&local, &server, &Target::Local(&server)).await.unwrap();

        let labels = "SELECT group_concat(task_id || label_id, ',') FROM (SELECT * FROM task_labels ORDER BY 1)";
        assert_eq!(text(&server, labels).await, "editedl2,samel1");
        assert_eq!(text(&server, "SELECT is_sent FROM reminders").await, "1");
        let folders = "SELECT group_concat(name, ',') FROM (SELECT name FROM api_folders ORDER BY id)";
        assert_eq!(text(&server, folders).await, "new,other");
        assert_eq!(text(&server, "SELECT var_key FROM api_collection_variables").await, "NEW");
    }

    async fn set_salt(conn: &Connection, salt: &str) {
        let sql = "UPDATE vault_config SET has_master_password = 1, argon2_salt = ?";
        conn.execute(sql, vec![Value::from(salt)]).await.unwrap();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_failed_token_reopen_keeps_a_read_only_database() {
        let dir = TempDir::new();
        let url = "http://127.0.0.1:1";
        let state = local_database(&dir.0).await;
        {
            let mut guard = state.inner.lock().await;
            let inner = guard.as_mut().unwrap();
            add_task(&inner.conn, "local", "device copy", "1").await;
            inner.server = Some(Arc::new(Server::new(url, "old").await.unwrap()));
            inner.sync_enabled = true;
        }
        *state.config.lock().unwrap() =
            Some(SyncConfig { url: url.into(), sync_interval_minutes: 0, local_dev_moved: true });
        // Neither token can reopen the replica.
        std::fs::create_dir(dir.0.join(REPLICA_DB)).unwrap();
        assert!(use_token(&dir.0, &state, "new").await.is_err());
        assert!(state.is_stale_copy().await);
        let guard = state.inner.lock().await;
        let conn = &guard.as_ref().unwrap().conn;
        assert_eq!(text(conn, TITLES).await, "device copy");
        assert!(conn.execute("DELETE FROM tasks", ()).await.is_err());
    }

    #[tokio::test]
    async fn replacement_preserves_history_written_after_the_check() {
        let dir = TempDir::new();
        let local = migrated(&dir.0.join("local.db")).await;
        let server = migrated(&dir.0.join("server.db")).await;
        add_vault(&local, "new", "a").await;
        add_vault(&server, "old", "a").await;
        let VaultChoice::ReplaceSecrets(ids, history) = choose_vault(&local, &server).await.unwrap()
            else { panic!("expected a replacement") };
        server.execute("INSERT INTO credential_history VALUES ('late','a','password','secret','iv','now',1)", ()).await.unwrap();
        let columns = list_columns(&local, "vault_config").await.unwrap();
        let target = Target::Local(&server);
        assert!(replace_vault(&local, &server, &target, &columns, &ids, &history).await.is_err());
        assert_eq!(text(&server, "SELECT encrypted_value FROM credential_history").await, "secret");
        assert_eq!(text(&server, SALT).await, "old");
    }

    #[tokio::test]
    async fn chats_and_notices_are_read_from_the_replica_and_come_back_from_it() {
        const ROWS: &str = "INSERT INTO ai_conversations (id) VALUES ('c'); \
            INSERT INTO ai_messages (id, conversation_id, role, content) VALUES ('m', 'c', 'user', 'kept'); \
            INSERT INTO notifications (id, type, title, body, created_at) VALUES ('n', 't', 'T', 'kept', '');";
        let dir = TempDir::new();
        let state = beside_replica(memory_database().await, &dir.0).await;
        state.drop_stale_vault().await.unwrap();
        let guard = state.inner.lock().await;
        let inner = guard.as_ref().unwrap();
        inner.conn.execute_batch(ROWS).await.unwrap();
        for table in ["ai_messages", "ai_conversations", "notifications"] {
            // Every statement about them goes to the replica
            let conn = inner.conn_for(&format!("SELECT * FROM {table}")).unwrap();
            assert_eq!(text(conn, &format!("SELECT count(*) FROM {table}")).await, "1");
        }
        let local = migrated(&dir.0.join("other.db")).await;
        copy_to_local(&inner.conn, &local, &dir.0.join("backup.db")).await.unwrap();
        assert_eq!(text(&local, "SELECT content FROM ai_messages").await, "kept");
        assert_eq!(text(&local, "SELECT body FROM notifications").await, "kept");
        assert_eq!(text(&local, "SELECT count(*) FROM ai_conversations").await, "1");
    }

    #[tokio::test]
    async fn scrub_survives_exit_after_deleting_stale_rows() {
        const DRIVER: &str = "BADAMI_TEST_SCRUB_EXIT_DIR";
        if let Some(dir) = std::env::var_os(DRIVER) {
            let db = beside_replica(memory_database().await, Path::new(&dir)).await;
            db.drop_stale_vault().await.unwrap();
            std::process::exit(73); // No destructors or scrub.
        }
        let dir = TempDir::new();
        let db = migrated(&dir.0.join(LOCAL_DB)).await;
        add_vault(&db, "old", "stale").await;
        drop(db);
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .arg("scrub_survives_exit_after_deleting_stale_rows").env(DRIVER, &dir.0)
            .status().unwrap();
        assert_eq!(child.code(), Some(73));
        let reopened = local_database(&dir.0).await;
        assert_eq!(text(&reopened.inner.lock().await.as_ref().unwrap().conn, "SELECT count(*) FROM credentials").await, "0");
        assert_eq!(reopened.device_setting("vault_scrub").await.unwrap().as_deref(), Some("1"));
    }

    #[tokio::test]
    async fn a_master_password_changed_while_sync_was_off_moves_to_the_server() {
        let dir = TempDir::new();
        let local = migrated(&dir.0.join("local.db")).await;
        let server = migrated(&dir.0.join("server.db")).await;
        set_salt(&server, "old").await;
        set_secret(&server, "a", "old-key", "1").await;
        set_secret(&server, "b", "old-key", "1").await;
        // A new master password encrypts everything again without an edit
        set_salt(&local, "new").await;
        set_secret(&local, "a", "new-key", "1").await;
        set_secret(&local, "b", "new-key", "2").await;

        // Fails after the secrets were written
        let trigger = "CREATE TRIGGER fail BEFORE INSERT ON vault_config \
                       BEGIN SELECT RAISE(ABORT, 'connection lost'); END";
        server.execute(trigger, ()).await.unwrap();
        assert!(merge_data(&local, &server, &Target::Local(&server)).await.is_err());
        assert_eq!(text(&server, SALT).await, "old");
        let old = "a=old-key,a=old-key,b=old-key,b=old-key";
        assert_eq!(text(&server, SECRETS_OF_ALL).await, old);

        server.execute("DROP TRIGGER fail", ()).await.unwrap();
        merge_data(&local, &server, &Target::Local(&server)).await.unwrap();
        assert_eq!(text(&server, SALT).await, "new");
        let new = "a=new-key,a=new-key,b=new-key,b=new-key";
        assert_eq!(text(&server, SECRETS_OF_ALL).await, new);
    }

    #[tokio::test]
    async fn a_vault_with_secrets_that_only_the_server_has_is_not_replaced() {
        let dir = TempDir::new();
        let local = migrated(&dir.0.join("local.db")).await;
        let server = migrated(&dir.0.join("server.db")).await;
        set_salt(&server, "old").await;
        set_salt(&local, "new").await;
        set_secret(&local, "a", "new-key", "1").await;
        set_secret(&server, "a", "edited-elsewhere", "2").await;

        let error = merge_data(&local, &server, &Target::Local(&server)).await.unwrap_err();
        assert!(error.contains("Name of a"), "{error}");

        set_secret(&local, "a", "new-key", "3").await;
        set_secret(&server, "b", "old-key", "1").await;
        let error = merge_data(&local, &server, &Target::Local(&server)).await.unwrap_err();
        assert!(error.contains("Name of b") && !error.contains("Name of a"), "{error}");
        assert_eq!(text(&server, SALT).await, "old");

        // Saved by another device between the check and the upload
        let ids = json_list(["a".to_string()].iter());
        let columns = list_columns(&local, "vault_config").await.unwrap();
        let target = Target::Local(&server);
        let error = replace_vault(&local, &server, &target, &columns, &ids, &Value::from("[]")).await.unwrap_err();
        assert!(error.contains("Another device"), "{error}");
        assert_eq!(text(&server, SALT).await, "old");
    }

    #[tokio::test]
    async fn turning_sync_on_keeps_the_vault_that_has_secrets() {
        let dir = TempDir::new();
        let first = migrated(&dir.0.join("first.db")).await;
        let server = migrated(&dir.0.join("server.db")).await;
        add_vault(&first, "salt-1", "c1").await;
        merge_data(&first, &server, &Target::Local(&server)).await.unwrap();
        let salt = "SELECT argon2_salt FROM vault_config";
        assert_eq!(text(&server, salt).await, "salt-1");

        // A new device without secrets takes over the vault of the server
        let second = migrated(&dir.0.join("second.db")).await;
        merge_data(&second, &server, &Target::Local(&server)).await.unwrap();
        assert_eq!(text(&server, salt).await, "salt-1");

        let third = migrated(&dir.0.join("third.db")).await;
        add_vault(&third, "salt-3", "c3").await;
        let error = merge_data(&third, &server, &Target::Local(&server)).await.unwrap_err();
        assert!(error.contains("different master password"), "{error}");
        assert_eq!(text(&server, "SELECT COUNT(*) FROM credentials").await, "1");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_existing_replica_opens_without_the_network() {
        let dir = TempDir::new();
        let path = dir.0.join(REPLICA_DB);
        let conn = migrated(&path).await;
        add_task(&conn, "1", "synced", "1").await;
        drop(conn);
        std::fs::write(
            sidecar(&path, "-info"),
            r#"{"hash":3278479626,"version":0,"durable_frame_num":0,"generation":1}"#,
        )
        .unwrap();

        let (db, conn) = open_replica(&dir.0, "http://127.0.0.1:1", "").await.unwrap();

        assert_eq!(text(&conn, TITLES).await, "synced");
        let write = conn.execute("DELETE FROM tasks", ()).await.unwrap_err().to_string();
        assert!(is_network_error(&write), "{write}");
        let sync = db.sync().await.map(|_| ()).unwrap_err().to_string();
        assert!(is_network_error(&sync), "{sync}");
        assert_eq!(text(&conn, TITLES).await, "synced");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_damaged_replica_is_not_deleted_when_the_server_is_unreachable() {
        let dir = TempDir::new();
        let path = dir.0.join(REPLICA_DB);
        std::fs::write(&path, "not a database").unwrap();
        std::fs::write(sidecar(&path, "-wal"), "wal").unwrap();
        std::fs::write(sidecar(&path, "-info"), "{}").unwrap();

        assert!(open_replica(&dir.0, "http://127.0.0.1:1", "").await.is_err());

        assert_eq!(std::fs::read_to_string(&path).unwrap(), "not a database");
        assert_eq!(std::fs::read_to_string(sidecar(&path, "-wal")).unwrap(), "wal");
    }

    #[test]
    fn a_database_is_set_aside_with_all_its_files() {
        let dir = TempDir::new();
        let path = dir.0.join("a.db");
        assert_eq!(set_aside(&path).unwrap(), None);
        std::fs::write(&path, "db").unwrap();
        std::fs::write(sidecar(&path, "-wal"), "wal").unwrap();

        let backup = set_aside(&path).unwrap().unwrap();

        assert!(!path.exists() && !sidecar(&path, "-wal").exists());
        assert_eq!(std::fs::read_to_string(&backup).unwrap(), "db");
        assert_eq!(std::fs::read_to_string(sidecar(&backup, "-wal")).unwrap(), "wal");
    }

    #[tokio::test]
    async fn run_transaction_is_all_or_nothing() {
        let dir = TempDir::new();
        let local = open_local(&dir.0, &migrations()).await.unwrap();
        assert_eq!(local.warning, None);
        let state = DbState::new();
        *state.inner.lock().await = Some(DbInner::local(local.db, local.conn));
        let insert = |id: &str| {
            (
                "INSERT INTO labels (id, name) VALUES (?, ?)".to_string(),
                vec![Value::from(id), Value::from(id)],
            )
        };

        assert!(state.run_transaction(vec![insert("a"), insert("a")]).await.is_err());
        assert_eq!(state.run_transaction(vec![insert("a"), insert("b")]).await, Ok(2));
    }
}

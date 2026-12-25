use super::db::DbState;
use aes_gcm::{
    aead::{Aead, KeyInit, OsRng},
    Aes256Gcm, Nonce,
};
use argon2::{Algorithm, Argon2, Params, Version};
use libsql::Value;
use rand::RngCore;
use serde::Serialize;
use std::sync::{Mutex, MutexGuard};

const APP_SECRET: &str = "badami-credential-vault-v1";
const VERIFIER_TEXT: &str = "badami-vault-verifier-v1";

// Error codes that the UI matches on. Every other error is text for the user.
const WRONG_PASSWORD: &str = "WRONG_PASSWORD";
const DEVICE_KEY_MISSING: &str = "DEVICE_KEY_MISSING";

const PASSWORD_CHANGED: &str =
    "The master password was changed on another device. Unlock again.";
const ROWS_CHANGED: &str =
    "Some credentials changed at the same time, so nothing was saved. Try again.";
const PASSWORD_UNPROVEN: &str = "There are no saved secrets to check this password against, and it \
    couldn't be turned off. Check your connection and try again.";

/// Tables encrypted with the vault key, and the column with the encrypted value.
const VAULT_TABLES: &[(&str, &str)] = &[
    ("credential_fields", "encrypted_value"),
    ("credential_totp", "encrypted_secret"),
    ("credential_env_vars", "encrypted_value"),
];
/// Encrypted with the device key, so servers connect while the vault is locked.
const PEM_TABLES: &[(&str, &str)] = &[("pem_keys", "encrypted_data")];

pub type Key = [u8; 32];
pub type Statement = (String, Vec<Value>);

// ─── Device key ─────────────────────────────────────────────────────

/// Where the random key of this computer is kept. It encrypts the vault while
/// no master password is set, and saved PEM keys always.
trait DeviceKeyStore: Send + Sync {
    /// `None` only when the store is readable and has no key.
    fn load(&self) -> Result<Option<Key>, String>;
    /// Make the key. Only call this after `load` returned `None`.
    fn create(&self) -> Result<Key, String>;
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
struct SystemKeyStore;

#[cfg(any(target_os = "macos", target_os = "windows"))]
impl SystemKeyStore {
    fn entry() -> Result<keyring::Entry, String> {
        keyring::Entry::new("Badami", "vault-device-key")
            .map_err(|e| format!("Couldn't open the system keychain: {e}"))
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
impl DeviceKeyStore for SystemKeyStore {
    fn load(&self) -> Result<Option<Key>, String> {
        match Self::entry()?.get_secret() {
            Ok(secret) => Key::try_from(secret)
                .map(Some)
                .map_err(|_| "The vault key in the system keychain is damaged.".to_string()),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(format!(
                "Couldn't read the vault key from the system keychain: {e}"
            )),
        }
    }

    fn create(&self) -> Result<Key, String> {
        let mut key = [0u8; 32];
        OsRng.fill_bytes(&mut key);
        Self::entry()?
            .set_secret(&key)
            .map_err(|e| format!("Couldn't save the vault key in the system keychain: {e}"))?;
        // Nothing may be encrypted with a key that was not really stored.
        if self.load()? != Some(key) {
            return Err("The system keychain didn't keep the vault key.".to_string());
        }
        Ok(key)
    }
}

/// `keyring` has no persistent backend here, so the key stays derived.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
struct SystemKeyStore;

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
impl DeviceKeyStore for SystemKeyStore {
    fn load(&self) -> Result<Option<Key>, String> {
        derive_hostname_key().map(Some)
    }

    fn create(&self) -> Result<Key, String> {
        derive_hostname_key()
    }
}

// ─── Key derivation ─────────────────────────────────────────────────

fn argon2_key(secret: &[u8], salt: &[u8], memory_kib: u32, passes: u32) -> Result<Key, String> {
    // Real cost would make unoptimised tests take minutes
    let memory_kib = if cfg!(test) { 64 } else { memory_kib };
    let failed = |e| format!("Couldn't derive the vault key: {e}");
    let params = Params::new(memory_kib, passes, 1, Some(32)).map_err(failed)?;
    let mut key = [0u8; 32];
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(secret, salt, &mut key)
        .map_err(failed)?;
    Ok(key)
}

/// The key of versions that had no device key. It changes with the hostname.
fn derive_hostname_key() -> Result<Key, String> {
    let hostname = hostname::get()
        .map(|h| h.to_string_lossy().to_string())
        .unwrap_or_else(|_| "unknown-host".to_string());
    argon2_key(
        format!("{APP_SECRET}:{hostname}").as_bytes(),
        b"badami-machine-salt-v1",
        19456,
        2,
    )
}

async fn hostname_key() -> Result<Key, String> {
    tokio::task::spawn_blocking(derive_hostname_key)
        .await
        .map_err(|e| e.to_string())?
}

async fn password_key(password: String, salt: Vec<u8>) -> Result<Key, String> {
    tokio::task::spawn_blocking(move || argon2_key(password.as_bytes(), &salt, 65536, 3))
        .await
        .map_err(|e| e.to_string())?
}

// ─── Encryption ─────────────────────────────────────────────────────

fn encrypt_bytes(plaintext: &[u8], key: &Key) -> Result<(Vec<u8>, Vec<u8>), String> {
    let mut iv = [0u8; 12];
    OsRng.fill_bytes(&mut iv);
    let encrypted = Aes256Gcm::new(key.into())
        .encrypt(Nonce::from_slice(&iv), plaintext)
        .map_err(|e| format!("Encryption failed: {e}"))?;
    Ok((encrypted, iv.to_vec()))
}

/// `None` when the key is not the one the data was encrypted with.
fn decrypt_bytes(encrypted: &[u8], iv: &[u8], key: &Key) -> Option<Vec<u8>> {
    if iv.len() != 12 {
        return None;
    }
    Aes256Gcm::new(key.into())
        .decrypt(Nonce::from_slice(iv), encrypted)
        .ok()
}

pub fn encrypt_value(plaintext: &str, key: &Key) -> Result<(Vec<u8>, Vec<u8>), String> {
    encrypt_bytes(plaintext.as_bytes(), key)
}

pub fn decrypt_value(encrypted: &[u8], iv: &[u8], key: &Key) -> Result<String, String> {
    decrypt_bytes(encrypted, iv, key)
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .ok_or_else(|| "This value can't be decrypted with the vault's key.".to_string())
}

// ─── Stored form ────────────────────────────────────────────────────

/// Encrypted values are stored as JSON text, such as "[1,2,3]".
pub fn bytes_to_value(bytes: &[u8]) -> Value {
    Value::Text(serde_json::json!(bytes).to_string())
}

/// Read JSON text, and the plain blobs that the column type suggests.
pub fn value_to_bytes(value: Value) -> Vec<u8> {
    match value {
        Value::Text(text) => serde_json::from_str(&text).unwrap_or_default(),
        Value::Blob(blob) => serde_json::from_slice(&blob).unwrap_or(blob),
        _ => Vec::new(),
    }
}

fn text_or_null(text: Option<String>) -> Value {
    text.map_or(Value::Null, Value::Text)
}

pub fn timestamp() -> Value {
    Value::Text(chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
}

pub async fn query(
    db: &DbState,
    sql: &str,
    params: Vec<Value>,
) -> Result<Vec<Vec<Value>>, String> {
    let guard = db.inner.lock().await;
    let inner = guard.as_ref().ok_or("Database not initialized")?;
    let failed = |e| format!("Couldn't read the vault: {e}");
    let mut rows = inner.conn.query(sql, params).await.map_err(failed)?;
    let columns = rows.column_count();
    let mut result = Vec::new();
    while let Some(row) = rows.next().await.map_err(failed)? {
        result.push(
            (0..columns)
                .map(|i| row.get_value(i).map_err(failed))
                .collect::<Result<_, _>>()?,
        );
    }
    Ok(result)
}

async fn is_synced(db: &DbState) -> bool {
    db.inner.lock().await.as_ref().is_some_and(|inner| inner.sync_enabled)
}

struct SecretRow {
    table: &'static str,
    column: &'static str,
    id: Value,
    encrypted: Vec<u8>,
    iv: Vec<u8>,
    /// The iv as stored. It is new for every write, so it tells versions apart.
    stored_iv: Value,
}

impl SecretRow {
    fn open(&self, key: &Key) -> Option<Vec<u8>> {
        decrypt_bytes(&self.encrypted, &self.iv, key)
    }

    fn open_any(&self, keys: &[Key]) -> Option<Vec<u8>> {
        keys.iter().find_map(|key| self.open(key))
    }

    /// Leaves the row alone when it changed since it was read.
    fn update(&self, plaintext: &[u8], key: &Key) -> Result<Statement, String> {
        let (encrypted, iv) = encrypt_bytes(plaintext, key)?;
        Ok((
            format!(
                "UPDATE {} SET {} = ?, iv = ? WHERE id = ? AND iv IS ?",
                self.table, self.column
            ),
            vec![
                bytes_to_value(&encrypted),
                bytes_to_value(&iv),
                self.id.clone(),
                self.stored_iv.clone(),
            ],
        ))
    }
}

async fn read_rows(
    db: &DbState,
    tables: &[(&'static str, &'static str)],
) -> Result<Vec<SecretRow>, String> {
    let mut result = Vec::new();
    for &(table, column) in tables {
        let sql = format!(
            "SELECT id, {column}, iv FROM {table} WHERE {column} IS NOT NULL AND iv IS NOT NULL"
        );
        for row in query(db, &sql, vec![]).await? {
            let [id, encrypted, iv] = <[Value; 3]>::try_from(row).map_err(|_| "Unexpected row")?;
            result.push(SecretRow {
                table,
                column,
                id,
                encrypted: value_to_bytes(encrypted),
                iv: value_to_bytes(iv.clone()),
                stored_iv: iv,
            });
        }
    }
    Ok(result)
}

// The replica can be behind the server, so what a transaction relies on is
// checked inside it. The guards break a NOT NULL constraint when the check
// fails, which undoes the transaction. `VaultState::write_failed` explains them.

/// Stop unless the master password is still the one with this salt.
fn salt_guard(salt: &Value) -> Statement {
    (
        "UPDATE vault_config SET created_at = NULL WHERE argon2_salt IS NOT ?".to_string(),
        vec![salt.clone()],
    )
}

/// Stop unless the vault holds exactly these rows, unchanged.
fn row_guards(rows: &[SecretRow]) -> Vec<Statement> {
    let counts = VAULT_TABLES.iter().map(|&(table, column)| {
        let count = rows.iter().filter(|row| row.table == table).count();
        (
            format!(
                "UPDATE vault_config SET updated_at = NULL WHERE ? <> (SELECT COUNT(*) \
                 FROM {table} WHERE {column} IS NOT NULL AND iv IS NOT NULL)"
            ),
            vec![Value::Integer(count as i64)],
        )
    });
    let versions = rows.iter().map(|row| {
        (
            format!(
                "UPDATE vault_config SET updated_at = NULL \
                 WHERE NOT EXISTS (SELECT 1 FROM {} WHERE id = ? AND iv IS ?)",
                row.table
            ),
            vec![row.id.clone(), row.stored_iv.clone()],
        )
    });
    counts.chain(versions).collect()
}

struct VaultConfig {
    has_password: bool,
    /// As stored, to compare and guard with
    salt: Value,
    /// Encrypted text and iv. Only when it belongs to the present salt: versions
    /// without a verifier change the password and leave the old one behind.
    verifier: Option<(Vec<u8>, Vec<u8>)>,
}

impl VaultConfig {
    async fn read(db: &DbState) -> Result<Self, String> {
        let select = |columns: &str| {
            format!("SELECT has_master_password, argon2_salt, {columns} FROM vault_config \
                     WHERE id = 'singleton'")
        };
        let rows = match query(db, &select("verifier, verifier_iv, verifier_salt"), vec![]).await {
            // The migration needs the server, which can be out of reach
            Err(e) if e.contains("no such column") => {
                query(db, &select("NULL, NULL, NULL"), vec![]).await
            }
            rows => rows,
        };
        let Some(row) = rows?.pop() else {
            return Ok(Self { has_password: false, salt: Value::Null, verifier: None });
        };
        let [has_password, salt, verifier, iv, verifier_salt] =
            <[Value; 5]>::try_from(row).map_err(|_| "Unexpected row")?;
        Ok(Self {
            has_password: matches!(has_password, Value::Integer(1)),
            verifier: (verifier != Value::Null && verifier_salt == salt)
                .then(|| (value_to_bytes(verifier), value_to_bytes(iv))),
            salt,
        })
    }

    async fn key(&self, password: String) -> Result<Key, String> {
        password_key(password, value_to_bytes(self.salt.clone())).await
    }

    /// The verifier proves the password. So does any row it opens: vaults from
    /// before the verifier have nothing else, and those versions accepted every
    /// password, so rows saved after a typo still need that one.
    fn proves(&self, rows: &[SecretRow], key: &Key) -> bool {
        let verified = matches!(&self.verifier, Some((encrypted, iv))
            if decrypt_bytes(encrypted, iv, key).is_some());
        verified || rows.iter().any(|row| row.open(key).is_some())
    }

    /// Nothing was encrypted with the master password, so no entered password
    /// can be checked: there are no secrets, or an older version was interrupted
    /// while removing the password, or saved everything without it.
    fn password_unused(&self, rows: &[SecretRow], computer_keys: &[Key]) -> bool {
        self.has_password
            && self.verifier.is_none()
            && rows.iter().all(|row| row.open_any(computer_keys).is_some())
    }
}

/// Save the password settings. `password` is the new salt and key, if there is one.
fn config_statement(
    password: Option<(&[u8], &Key)>,
    hint: Option<String>,
) -> Result<Statement, String> {
    let (salt, verifier, verifier_iv) = match password {
        Some((salt, key)) => {
            let (encrypted, iv) = encrypt_value(VERIFIER_TEXT, key)?;
            (bytes_to_value(salt), bytes_to_value(&encrypted), bytes_to_value(&iv))
        }
        None => (Value::Null, Value::Null, Value::Null),
    };
    Ok((
        "INSERT INTO vault_config (id, has_master_password, password_hint, argon2_salt, \
           verifier, verifier_iv, verifier_salt, created_at, updated_at) \
         VALUES ('singleton', ?1, ?2, ?3, ?4, ?5, ?3, ?6, ?6) \
         ON CONFLICT (id) DO UPDATE SET \
           has_master_password = excluded.has_master_password, \
           password_hint = excluded.password_hint, \
           argon2_salt = excluded.argon2_salt, \
           verifier = excluded.verifier, \
           verifier_iv = excluded.verifier_iv, \
           verifier_salt = excluded.verifier_salt, \
           updated_at = excluded.updated_at"
            .to_string(),
        vec![
            Value::Integer(password.is_some().into()),
            text_or_null(hint),
            salt,
            verifier,
            verifier_iv,
            timestamp(),
        ],
    ))
}

// ─── State ──────────────────────────────────────────────────────────

enum Session {
    /// `init` has not succeeded yet, so there is no key to use
    Uninitialised,
    Locked,
    Unlocked {
        key: Key,
        /// Other keys of this computer. Rows can't always be moved to `key`.
        computer_keys: Vec<Key>,
    },
}

struct VaultInner {
    session: Session,
    /// The settings that the session belongs to
    has_password: bool,
    salt: Value,
    unreadable: usize,
    password_dropped: bool,
}

/// Holds the vault key in memory while the vault is unlocked.
pub struct VaultState {
    inner: Mutex<VaultInner>,
    /// Held by everything that changes the key or writes encrypted rows, so no
    /// row is written with a key that is just being replaced.
    pub writes: tokio::sync::Mutex<()>,
    device_keys: Box<dyn DeviceKeyStore>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct VaultStatus {
    pub is_locked: bool,
    /// Stored secrets that no known key can decrypt. They are left as they are.
    pub unreadable: usize,
    /// A master password was set but encrypted nothing, so it was turned off.
    pub password_dropped: bool,
}

impl VaultInner {
    fn status(&self) -> VaultStatus {
        VaultStatus {
            is_locked: matches!(self.session, Session::Locked),
            unreadable: self.unreadable,
            password_dropped: self.password_dropped,
        }
    }
}

impl VaultState {
    pub fn new() -> Self {
        Self::with_key_store(Box::new(SystemKeyStore))
    }

    fn with_key_store(device_keys: Box<dyn DeviceKeyStore>) -> Self {
        Self {
            inner: Mutex::new(VaultInner {
                session: Session::Uninitialised,
                has_password: false,
                salt: Value::Null,
                unreadable: 0,
                password_dropped: false,
            }),
            writes: tokio::sync::Mutex::new(()),
            device_keys,
        }
    }

    fn inner(&self) -> Result<MutexGuard<'_, VaultInner>, String> {
        self.inner.lock().map_err(|e| format!("Lock error: {e}"))
    }

    pub fn get_key(&self) -> Result<Key, String> {
        match self.inner()?.session {
            Session::Unlocked { key, .. } => Ok(key),
            Session::Locked => {
                Err("Vault is locked. Open Credentials to unlock it, then try again.".to_string())
            }
            Session::Uninitialised => {
                Err("The vault isn't open. Open Credentials to see why, then try again.".to_string())
            }
        }
    }

    pub fn decrypt(&self, encrypted: &[u8], iv: &[u8]) -> Result<String, String> {
        let key = self.get_key()?;
        let inner = self.inner()?;
        let others: &[Key] = match &inner.session {
            Session::Unlocked { computer_keys, .. } => computer_keys,
            _ => &[],
        };
        others
            .iter()
            .find_map(|other| decrypt_value(encrypted, iv, other).ok())
            .map_or_else(|| decrypt_value(encrypted, iv, &key), Ok)
    }

    /// The key to save secrets with, and the statement that has to come first in
    /// their transaction. Hold `writes`, and pass a failure to `write_failed`.
    pub fn write_session(&self) -> Result<(Key, Statement), String> {
        let key = self.get_key()?;
        Ok((key, salt_guard(&self.inner()?.salt)))
    }

    /// Text for a failed transaction. After a failed guard, the replica is
    /// brought up to date, which locks the vault if the password changed.
    pub async fn write_failed(&self, db: &DbState, error: String) -> String {
        let text = if error.contains("vault_config.created_at") {
            PASSWORD_CHANGED
        } else if error.contains("vault_config.updated_at") {
            ROWS_CHANGED
        } else {
            return error;
        };
        let refreshed = match db.pull_latest().await {
            Ok(()) => self.init_locked(db).await.map(|_| ()),
            Err(e) => Err(e),
        };
        if let Err(e) = refreshed {
            eprintln!("[vault] couldn't refresh after a rejected write: {e}");
        }
        text.to_string()
    }

    fn start_session(
        &self,
        session: Session,
        config: VaultConfig,
        unreadable: usize,
    ) -> Result<VaultStatus, String> {
        let mut inner = self.inner()?;
        inner.session = session;
        inner.has_password = config.has_password;
        inner.salt = config.salt;
        inner.unreadable = unreadable;
        Ok(inner.status())
    }

    /// The device key, made on first use. Fails when there is none but PEM keys
    /// need one: it is lost, and only the user can decide to go on without it.
    async fn device_key(&self, db: &DbState) -> Result<Key, String> {
        if let Some(key) = self.device_keys.load()? {
            return Ok(key);
        }
        let old_key = super::credential::legacy_pem_key();
        let rows = read_rows(db, PEM_TABLES).await?;
        if rows.iter().any(|row| row.open(&old_key).is_none()) {
            return Err(DEVICE_KEY_MISSING.to_string());
        }
        self.device_keys.create()
    }

    /// Keys of this computer that rows may still carry.
    async fn computer_keys(&self) -> Result<Vec<Key>, String> {
        let mut keys = vec![hostname_key().await?];
        // Only used to rescue rows, so an unreadable keychain is no reason to stop
        keys.extend(self.device_keys.load().ok().flatten());
        Ok(keys)
    }

    /// Statements that move rows with another key of this computer to `key`, and
    /// the number of rows that no key opens.
    fn repairs(
        rows: &[SecretRow],
        key: &Key,
        computer_keys: &[Key],
    ) -> Result<(Vec<Statement>, usize), String> {
        let mut statements = Vec::new();
        let mut unreadable = 0;
        for row in rows.iter().filter(|row| row.open(key).is_none()) {
            match row.open_any(computer_keys) {
                Some(plaintext) => statements.push(row.update(&plaintext, key)?),
                None => unreadable += 1,
            }
        }
        Ok((statements, unreadable))
    }

    /// Improve what is stored. The vault works without it, so a failure must not
    /// keep it shut, such as when the sync server can't be reached.
    async fn try_write(db: &DbState, salt: &Value, statements: Vec<Statement>) -> bool {
        if statements.is_empty() {
            return true;
        }
        let mut transaction = vec![salt_guard(salt)];
        transaction.extend(statements);
        let result = db.run_transaction(transaction).await;
        if let Err(e) = &result {
            eprintln!("[vault] couldn't update the stored vault: {e}");
        }
        result.is_ok()
    }

    /// Open the vault as the database describes it. Safe to call again, such as
    /// after the active database changed: an unlocked vault stays unlocked while
    /// its master password is still the same.
    pub async fn init(&self, db: &DbState) -> Result<VaultStatus, String> {
        let _guard = self.writes.lock().await;
        self.init_locked(db).await
    }

    /// `init` for callers that hold `writes`.
    async fn init_locked(&self, db: &DbState) -> Result<VaultStatus, String> {
        let config = VaultConfig::read(db).await?;
        {
            let mut inner = self.inner()?;
            if !matches!(inner.session, Session::Uninitialised) {
                if inner.has_password != config.has_password || inner.salt != config.salt {
                    inner.session = Session::Uninitialised;
                } else if inner.has_password {
                    return Ok(inner.status());
                }
            }
        }
        let status = self.open(db, config).await?;
        if let Err(e) = self.move_pem_keys(db).await {
            // Reading still falls back to the old key
            eprintln!("[vault] PEM keys keep their old key: {e}");
        }
        Ok(status)
    }

    async fn open(&self, db: &DbState, mut config: VaultConfig) -> Result<VaultStatus, String> {
        let rows = read_rows(db, VAULT_TABLES).await?;
        let mut computer_keys = self.computer_keys().await?;

        if config.has_password {
            // Turn an unused password off instead of trusting whatever is typed
            // first. The guards make sure that the server has no other secrets.
            let mut turn_off = row_guards(&rows);
            turn_off.push(config_statement(None, None)?);
            if !config.password_unused(&rows, &computer_keys)
                || !Self::try_write(db, &config.salt, turn_off).await
            {
                return self.start_session(Session::Locked, config, 0);
            }
            self.inner()?.password_dropped = true;
            config = VaultConfig { has_password: false, salt: Value::Null, verifier: None };
        }

        let key = match self.device_keys.load()? {
            Some(key) => key,
            None => {
                if !rows.is_empty() && rows.iter().all(|r| r.open_any(&computer_keys).is_none()) {
                    return Err(DEVICE_KEY_MISSING.to_string());
                }
                let key = self.device_keys.create()?;
                computer_keys.push(key);
                key
            }
        };
        let (statements, unreadable) = Self::repairs(&rows, &key, &computer_keys)?;
        // Another computer with this hostname may still need the shared rows
        if !is_synced(db).await {
            Self::try_write(db, &config.salt, statements).await;
        }
        self.start_session(Session::Unlocked { key, computer_keys }, config, unreadable)
    }

    /// Go on with a new device key after the old one was lost. Rows that need the
    /// old one stay as they are.
    async fn replace_device_key(&self, db: &DbState) -> Result<VaultStatus, String> {
        let _guard = self.writes.lock().await;
        if self.device_keys.load()?.is_none() {
            self.device_keys.create()?;
        }
        let config = VaultConfig::read(db).await?;
        if config.has_password {
            let inner = self.inner()?;
            // With a master password, only PEM keys use the device key
            if !matches!(inner.session, Session::Uninitialised) {
                return Ok(inner.status());
            }
        }
        self.open(db, config).await
    }

    async fn unlock(&self, db: &DbState, password: String) -> Result<VaultStatus, String> {
        let _guard = self.writes.lock().await;
        let computer_keys = self.computer_keys().await?;
        let mut config = VaultConfig::read(db).await?;
        let mut rows = read_rows(db, VAULT_TABLES).await?;
        if config.password_unused(&rows, &computer_keys) {
            // Turning it off failed earlier. The replica may also be out of date.
            db.pull_latest().await?;
            let status = self.open(db, VaultConfig::read(db).await?).await?;
            if !status.is_locked {
                return Ok(status);
            }
            config = VaultConfig::read(db).await?;
            rows = read_rows(db, VAULT_TABLES).await?;
            if config.password_unused(&rows, &computer_keys) {
                return Err(PASSWORD_UNPROVEN.to_string());
            }
        }
        if !config.has_password {
            return Err("This vault has no master password. Restart Badami to open it.".to_string());
        }
        let key = config.key(password).await?;
        if !config.proves(&rows, &key) {
            return Err(WRONG_PASSWORD.to_string());
        }

        let (statements, unreadable) = Self::repairs(&rows, &key, &computer_keys)?;
        Self::try_write(db, &config.salt, statements).await;
        if config.verifier.is_none() {
            let (encrypted, iv) = encrypt_value(VERIFIER_TEXT, &key)?;
            let statement = (
                "UPDATE vault_config SET verifier = ?, verifier_iv = ?, verifier_salt = ? \
                 WHERE id = 'singleton'"
                    .to_string(),
                vec![bytes_to_value(&encrypted), bytes_to_value(&iv), config.salt.clone()],
            );
            Self::try_write(db, &config.salt, vec![statement]).await;
        }
        self.start_session(Session::Unlocked { key, computer_keys }, config, unreadable)
    }

    async fn lock(&self) -> Result<(), String> {
        let _guard = self.writes.lock().await;
        let mut inner = self.inner()?;
        if !inner.has_password {
            return Err("Set a master password first to lock the vault.".to_string());
        }
        inner.session = Session::Locked;
        Ok(())
    }

    /// Set, change, or remove the master password. Everything is decrypted in
    /// memory first, then written with the new settings in one transaction, and
    /// only then the key is swapped. Any failure leaves the vault as it was.
    async fn rekey(
        &self,
        db: &DbState,
        current_password: Option<String>,
        new_password: Option<String>,
        hint: Option<String>,
    ) -> Result<VaultStatus, String> {
        let _guard = self.writes.lock().await;
        // Rows that this device doesn't know yet would keep the old key
        db.pull_latest().await?;
        let config = VaultConfig::read(db).await?;
        let session_changed = {
            let inner = self.inner()?;
            inner.has_password != config.has_password || inner.salt != config.salt
        };
        if session_changed {
            self.init_locked(db).await?;
            return Err(PASSWORD_CHANGED.to_string());
        }
        let rows = read_rows(db, VAULT_TABLES).await?;

        let session_key = self.get_key();
        let current_key = if config.has_password {
            let key = config.key(current_password.unwrap_or_default()).await?;
            if !config.proves(&rows, &key) && session_key != Ok(key) {
                return Err(WRONG_PASSWORD.to_string());
            }
            key
        } else {
            session_key?
        };
        let computer_keys = self.computer_keys().await?;
        let mut keys = vec![current_key];
        keys.extend(&computer_keys);

        let (new_key, new_salt) = match new_password {
            Some(password) => {
                let mut salt = vec![0u8; 32];
                OsRng.fill_bytes(&mut salt);
                (password_key(password, salt.clone()).await?, Some(salt))
            }
            None => {
                if is_synced(db).await {
                    return Err("Turn off sync first. Your other devices need the master \
                                password to read your credentials."
                        .to_string());
                }
                (self.device_key(db).await?, None)
            }
        };

        let mut updates = Vec::with_capacity(rows.len());
        for row in &rows {
            if let Some(plaintext) = row.open_any(&keys) {
                updates.push(row.update(&plaintext, &new_key)?);
            }
        }
        let unreadable = rows.len() - updates.len();
        let mut statements = vec![salt_guard(&config.salt)];
        statements.extend(row_guards(&rows));
        statements.extend(updates);
        let password = new_salt.as_deref().map(|salt| (salt, &new_key));
        statements.push(config_statement(password, hint)?);
        if let Err(e) = db.run_transaction(statements).await {
            return Err(self.write_failed(db, e).await);
        }

        self.inner()?.password_dropped = false;
        let config = VaultConfig {
            has_password: new_salt.is_some(),
            salt: new_salt.map_or(Value::Null, |salt| bytes_to_value(&salt)),
            verifier: None,
        };
        let session = Session::Unlocked { key: new_key, computer_keys };
        self.start_session(session, config, unreadable)
    }

    // ── PEM keys ────────────────────────────────────────────────────

    /// Move PEM keys from the hostname key to the device key.
    async fn move_pem_keys(&self, db: &DbState) -> Result<(), String> {
        // Another computer with this hostname may still need the shared rows
        if is_synced(db).await {
            return Ok(());
        }
        let rows = read_rows(db, PEM_TABLES).await?;
        let old_key = super::credential::legacy_pem_key();
        let movable: Vec<_> = rows
            .iter()
            .filter_map(|row| Some((row, row.open(&old_key)?)))
            .collect();
        if movable.is_empty() {
            return Ok(());
        }
        let key = self.device_key(db).await?;
        let statements = movable
            .iter()
            .map(|(row, plaintext)| row.update(plaintext, &key))
            .collect::<Result<_, _>>()?;
        db.run_transaction(statements).await.map(|_| ())
    }

    pub async fn encrypt_pem(
        &self,
        db: &DbState,
        content: &str,
    ) -> Result<(Vec<u8>, Vec<u8>), String> {
        let _guard = self.writes.lock().await;
        // Until the vault opened, a missing device key may mean a lost one
        if matches!(self.inner()?.session, Session::Uninitialised) {
            return Err("The vault isn't open. Open Credentials to see why, then try again.".into());
        }
        encrypt_value(content, &self.device_key(db).await?)
    }

    pub fn decrypt_pem(&self, encrypted: &[u8], iv: &[u8]) -> Result<String, String> {
        let stored = self.device_keys.load();
        let mut keys = vec![super::credential::legacy_pem_key()];
        keys.extend(stored.as_ref().ok().copied().flatten());
        keys.iter()
            .find_map(|key| decrypt_value(encrypted, iv, key).ok())
            .ok_or_else(|| match stored {
                Err(e) => e,
                Ok(_) => "This PEM key was saved on another computer or under an older computer \
                          name, so it can't be decrypted. Import the key file again."
                    .to_string(),
            })
    }
}

// ─── Tauri commands ─────────────────────────────────────────────────

#[tauri::command]
pub async fn vault_init(
    db: tauri::State<'_, DbState>,
    state: tauri::State<'_, VaultState>,
) -> Result<VaultStatus, String> {
    state.init(&db).await
}

#[tauri::command]
pub async fn vault_replace_device_key(
    db: tauri::State<'_, DbState>,
    state: tauri::State<'_, VaultState>,
) -> Result<VaultStatus, String> {
    state.replace_device_key(&db).await
}

/// Clear the key from memory.
#[tauri::command]
pub async fn vault_lock(state: tauri::State<'_, VaultState>) -> Result<(), String> {
    state.lock().await
}

#[tauri::command]
pub async fn vault_unlock(
    password: String,
    db: tauri::State<'_, DbState>,
    state: tauri::State<'_, VaultState>,
) -> Result<VaultStatus, String> {
    state.unlock(&db, password).await
}

/// `new_password: None` removes the master password.
#[tauri::command]
pub async fn vault_rekey(
    current_password: Option<String>,
    new_password: Option<String>,
    hint: Option<String>,
    db: tauri::State<'_, DbState>,
    state: tauri::State<'_, VaultState>,
) -> Result<VaultStatus, String> {
    state.rekey(&db, current_password, new_password, hint).await
}

#[cfg(test)]
pub(super) mod tests {
    use super::super::db::DbInner;
    use super::*;
    use std::sync::Arc;

    const SCHEMA: &str = include_str!("../../../src/db/migrations/008_credential_module.sql");
    const VERIFIER_SCHEMA: &str = include_str!("../../../src/db/migrations/023_vault_verifier.sql");

    #[derive(Default, Clone)]
    pub struct FakeKeyStore(Arc<Mutex<FakeKeychain>>);

    #[derive(Default)]
    struct FakeKeychain {
        key: Option<Key>,
        unreadable: bool,
    }

    impl DeviceKeyStore for FakeKeyStore {
        fn load(&self) -> Result<Option<Key>, String> {
            let keychain = self.0.lock().unwrap();
            if keychain.unreadable {
                return Err("keychain denied".into());
            }
            Ok(keychain.key)
        }
        fn create(&self) -> Result<Key, String> {
            let mut key = [0u8; 32];
            OsRng.fill_bytes(&mut key);
            self.0.lock().unwrap().key = Some(key);
            Ok(key)
        }
    }

    pub async fn database() -> DbState {
        let db = libsql::Builder::new_local(":memory:").build().await.unwrap();
        let conn = db.connect().unwrap();
        conn.execute_batch(
            "CREATE TABLE projects (id TEXT PRIMARY KEY);
             CREATE TABLE pem_keys (id TEXT PRIMARY KEY, encrypted_data BLOB, iv BLOB);",
        )
        .await
        .unwrap();
        conn.execute_batch(SCHEMA).await.unwrap();
        conn.execute_batch(VERIFIER_SCHEMA).await.unwrap();
        conn.execute(
            "INSERT INTO credentials (id, type, name, created_at, updated_at) \
             VALUES ('c', 'env_vars', 'Test', '', '')",
            (),
        )
        .await
        .unwrap();
        let state = DbState::new();
        *state.inner.lock().await = Some(DbInner::local(db, conn));
        state
    }

    pub async fn run(db: &DbState, sql: &str, params: Vec<Value>) {
        db.run_transaction(vec![(sql.to_string(), params)]).await.unwrap();
    }

    /// Store one secret in each vault table under `key`.
    async fn add_secrets(db: &DbState, name: &str, key: &Key) {
        let text = |s: &str| Value::Text(s.to_string());
        let (value, iv) = encrypt_value(name, key).unwrap();
        run(
            db,
            "INSERT INTO credential_fields (id, credential_id, field_key, field_label, \
             encrypted_value, iv) VALUES (?, 'c', 'password', 'Password', ?, ?)",
            vec![text(name), bytes_to_value(&value), bytes_to_value(&iv)],
        )
        .await;
        // A real blob, which must be readable too
        run(
            db,
            "INSERT INTO credential_env_vars (id, credential_id, var_key, encrypted_value, iv) \
             VALUES (?, 'c', 'KEY', ?, ?)",
            vec![text(name), Value::Blob(value.clone()), Value::Blob(iv.clone())],
        )
        .await;
        run(
            db,
            "INSERT OR IGNORE INTO credential_totp (id, credential_id, encrypted_secret, iv) \
             VALUES (?, 'c', ?, ?)",
            vec![text(name), bytes_to_value(&value), bytes_to_value(&iv)],
        )
        .await;
    }

    /// A vault as versions without a verifier left it. Returns its key.
    async fn legacy_password_vault(db: &DbState, password: &str) -> Key {
        let salt = vec![7u8; 32];
        run(
            db,
            "UPDATE vault_config SET has_master_password = 1, argon2_salt = ?",
            vec![bytes_to_value(&salt)],
        )
        .await;
        password_key(password.into(), salt).await.unwrap()
    }

    async fn open_count(db: &DbState, key: &Key) -> usize {
        let rows = read_rows(db, VAULT_TABLES).await.unwrap();
        rows.iter().filter(|row| row.open(key).is_some()).count()
    }

    async fn has_verifier(db: &DbState) -> bool {
        VaultConfig::read(db).await.unwrap().verifier.is_some()
    }

    pub fn vault() -> (VaultState, FakeKeyStore) {
        let store = FakeKeyStore::default();
        (VaultState::with_key_store(Box::new(store.clone())), store)
    }

    #[tokio::test]
    async fn no_key_before_init() {
        assert!(vault().0.get_key().is_err());
    }

    #[tokio::test]
    async fn legacy_vault_rejects_wrong_password_then_gets_verifier() {
        let db = database().await;
        let key = legacy_password_vault(&db, "right").await;
        add_secrets(&db, "a", &key).await;
        let (vault, _) = vault();
        assert!(vault.init(&db).await.unwrap().is_locked);

        assert_eq!(vault.unlock(&db, "wrong".into()).await, Err(WRONG_PASSWORD.into()));
        assert!(vault.get_key().is_err());
        assert!(!has_verifier(&db).await);

        vault.unlock(&db, "right".into()).await.unwrap();
        assert_eq!(vault.get_key().unwrap(), key);
        assert!(has_verifier(&db).await);
    }

    #[tokio::test]
    async fn verifier_rejects_wrong_password_without_rows() {
        let db = database().await;
        let (vault, _) = vault();
        vault.init(&db).await.unwrap();
        vault.rekey(&db, None, Some("right".into()), None).await.unwrap();
        vault.lock().await.unwrap();

        assert_eq!(vault.unlock(&db, "wrong".into()).await, Err(WRONG_PASSWORD.into()));
        assert!(vault.get_key().is_err());
        assert!(!vault.unlock(&db, "right".into()).await.unwrap().is_locked);
    }

    #[tokio::test]
    async fn rekey_keeps_every_secret_through_set_change_remove() {
        let db = database().await;
        let (vault, store) = vault();
        vault.init(&db).await.unwrap();
        add_secrets(&db, "a", &vault.get_key().unwrap()).await;
        let total = read_rows(&db, VAULT_TABLES).await.unwrap().len();

        vault.rekey(&db, None, Some("one".into()), Some("hint".into())).await.unwrap();
        assert_eq!(open_count(&db, &vault.get_key().unwrap()).await, total);

        let key = vault.get_key().unwrap();
        let wrong = vault.rekey(&db, Some("nope".into()), Some("two".into()), None).await;
        assert_eq!(wrong, Err(WRONG_PASSWORD.into()));
        assert_eq!(vault.get_key().unwrap(), key);

        vault.rekey(&db, Some("one".into()), Some("two".into()), None).await.unwrap();
        assert_ne!(vault.get_key().unwrap(), key);
        assert_eq!(open_count(&db, &vault.get_key().unwrap()).await, total);

        vault.rekey(&db, Some("two".into()), None, None).await.unwrap();
        assert_eq!(Some(vault.get_key().unwrap()), store.load().unwrap());
        assert_eq!(open_count(&db, &vault.get_key().unwrap()).await, total);
        for row in read_rows(&db, VAULT_TABLES).await.unwrap() {
            assert_eq!(row.open(&vault.get_key().unwrap()).unwrap(), b"a");
        }
    }

    #[tokio::test]
    async fn failed_write_keeps_old_key_and_rows() {
        let db = database().await;
        let (vault, _) = vault();
        vault.init(&db).await.unwrap();
        let key = vault.get_key().unwrap();
        add_secrets(&db, "a", &key).await;
        // The settings are written last, after every row
        run(
            &db,
            "CREATE TRIGGER fail BEFORE UPDATE ON vault_config \
             BEGIN SELECT RAISE(ABORT, 'disk full'); END",
            vec![],
        )
        .await;

        assert!(vault.rekey(&db, None, Some("one".into()), None).await.is_err());
        assert_eq!(vault.get_key().unwrap(), key);
        assert_eq!(open_count(&db, &key).await, 3);
        assert!(!VaultConfig::read(&db).await.unwrap().has_password);
    }

    #[tokio::test]
    async fn unlock_repairs_mixed_rows_and_keeps_unreadable_ones() {
        let db = database().await;
        let key = legacy_password_vault(&db, "right").await;
        add_secrets(&db, "master", &key).await;
        add_secrets(&db, "machine", &derive_hostname_key().unwrap()).await;
        add_secrets(&db, "lost", &[9; 32]).await;
        let (vault, _) = vault();
        assert!(vault.init(&db).await.unwrap().is_locked);

        // Field and variable of each set, and one TOTP secret
        assert_eq!(vault.unlock(&db, "right".into()).await.unwrap().unreadable, 2);
        assert_eq!(open_count(&db, &key).await, 5);

        vault.rekey(&db, Some("right".into()), Some("new".into()), None).await.unwrap();
        assert_eq!(open_count(&db, &vault.get_key().unwrap()).await, 5);
        assert_eq!(open_count(&db, &[9; 32]).await, 2);
    }

    #[tokio::test]
    async fn rows_saved_after_a_typo_open_with_that_password() {
        let db = database().await;
        let key = legacy_password_vault(&db, "right").await;
        add_secrets(&db, "real", &key).await;
        let typo = password_key("typo".into(), vec![7; 32]).await.unwrap();
        add_secrets(&db, "typo", &typo).await;
        let (vault, _) = vault();
        vault.init(&db).await.unwrap();

        // The typo gets the verifier first, but must not shut out the real password
        vault.unlock(&db, "typo".into()).await.unwrap();
        vault.unlock(&db, "right".into()).await.unwrap();
        assert_eq!(vault.get_key().unwrap(), key);
        assert_eq!(vault.unlock(&db, "wrong".into()).await, Err(WRONG_PASSWORD.into()));
        assert_eq!(vault.get_key().unwrap(), key);
    }

    #[tokio::test]
    async fn hostname_rows_move_to_device_key() {
        let db = database().await;
        add_secrets(&db, "a", &derive_hostname_key().unwrap()).await;
        let (vault, store) = vault();
        assert_eq!(vault.init(&db).await.unwrap().unreadable, 0);
        assert_eq!(open_count(&db, &store.load().unwrap().unwrap()).await, 3);
    }

    #[tokio::test]
    async fn lost_or_unreadable_device_key_is_reported() {
        let db = database().await;
        add_secrets(&db, "a", &[9; 32]).await;
        let (vault, store) = vault();

        store.0.lock().unwrap().unreadable = true;
        assert_eq!(vault.init(&db).await, Err("keychain denied".into()));
        store.0.lock().unwrap().unreadable = false;
        assert_eq!(vault.init(&db).await, Err(DEVICE_KEY_MISSING.into()));
        assert!(store.load().unwrap().is_none());
        assert!(vault.get_key().is_err());

        assert_eq!(vault.replace_device_key(&db).await.unwrap().unreadable, 3);
        assert_eq!(open_count(&db, &[9; 32]).await, 3);
    }

    #[tokio::test]
    async fn password_that_encrypted_nothing_is_dropped() {
        let db = database().await;
        legacy_password_vault(&db, "never used").await;
        add_secrets(&db, "a", &derive_hostname_key().unwrap()).await;
        let (vault, _) = vault();
        let status = vault.init(&db).await.unwrap();
        assert!(status.password_dropped && !status.is_locked);
        assert_eq!(open_count(&db, &vault.get_key().unwrap()).await, 3);
    }

    #[tokio::test]
    async fn init_again_locks_only_for_another_password() {
        let db = database().await;
        let (vault, _) = vault();
        vault.init(&db).await.unwrap();
        vault.rekey(&db, None, Some("one".into()), None).await.unwrap();
        assert!(!vault.init(&db).await.unwrap().is_locked);

        let key = legacy_password_vault(&db, "from another device").await;
        add_secrets(&db, "a", &key).await;
        assert!(vault.init(&db).await.unwrap().is_locked);
        assert!(vault.get_key().is_err());
    }

    #[tokio::test]
    async fn pem_keys_move_to_device_key() {
        let db = database().await;
        let old_key = super::super::credential::legacy_pem_key();
        let (data, iv) = encrypt_value("PEM", &old_key).unwrap();
        run(
            &db,
            "INSERT INTO pem_keys VALUES ('k', ?, ?)",
            vec![bytes_to_value(&data), bytes_to_value(&iv)],
        )
        .await;
        let (vault, store) = vault();
        assert_eq!(vault.decrypt_pem(&data, &iv).unwrap(), "PEM");
        vault.init(&db).await.unwrap();

        let row = read_rows(&db, PEM_TABLES).await.unwrap().pop().unwrap();
        assert!(row.open(&store.load().unwrap().unwrap()).is_some());
        assert_eq!(vault.decrypt_pem(&row.encrypted, &row.iv).unwrap(), "PEM");
    }

    #[tokio::test]
    async fn pem_import_reports_a_lost_device_key() {
        let db = database().await;
        let key = legacy_password_vault(&db, "right").await;
        add_secrets(&db, "a", &key).await;
        let (data, iv) = encrypt_value("PEM", &[9; 32]).unwrap();
        run(
            &db,
            "INSERT INTO pem_keys VALUES ('k', ?, ?)",
            vec![bytes_to_value(&data), bytes_to_value(&iv)],
        )
        .await;
        let (vault, store) = vault();
        vault.init(&db).await.unwrap();

        assert_eq!(vault.encrypt_pem(&db, "new").await, Err(DEVICE_KEY_MISSING.into()));
        assert!(store.load().unwrap().is_none());

        assert!(vault.replace_device_key(&db).await.unwrap().is_locked);
        let (data, iv) = vault.encrypt_pem(&db, "new").await.unwrap();
        assert_eq!(vault.decrypt_pem(&data, &iv).unwrap(), "new");
        let row = read_rows(&db, PEM_TABLES).await.unwrap().pop().unwrap();
        assert!(row.open(&[9; 32]).is_some());
    }

    /// Change the salt as another device would.
    async fn change_salt_elsewhere(db: &DbState) {
        let salt = bytes_to_value(&[8; 32]);
        run(db, "UPDATE vault_config SET has_master_password = 1, argon2_salt = ?", vec![salt]).await;
    }

    async fn fail_updates_of(db: &DbState, table: &str) {
        let sql = format!(
            "CREATE TRIGGER fail BEFORE UPDATE ON {table} \
             BEGIN SELECT RAISE(ABORT, 'offline'); END"
        );
        run(db, &sql, vec![]).await;
    }

    #[tokio::test]
    async fn guards_stop_writes_that_rely_on_old_data() {
        let db = database().await;
        let (vault, _) = vault();
        vault.init(&db).await.unwrap();
        add_secrets(&db, "a", &[9; 32]).await;
        let guarded = |mut guards: Vec<Statement>| {
            guards.push(("DELETE FROM credentials".to_string(), vec![]));
            guards
        };
        let rows = read_rows(&db, VAULT_TABLES).await.unwrap();

        // Changed row
        let update = rows[0].update(b"newer", &[9; 32]).unwrap();
        db.run_transaction(vec![update]).await.unwrap();
        let error = db.run_transaction(guarded(row_guards(&rows))).await.unwrap_err();
        assert_eq!(vault.write_failed(&db, error).await, ROWS_CHANGED);
        // The old version must not overwrite the newer one either
        db.run_transaction(vec![rows[0].update(b"older", &[9; 32]).unwrap()]).await.unwrap();

        // New row
        let rows = read_rows(&db, VAULT_TABLES).await.unwrap();
        assert_eq!(rows[0].open(&[9; 32]).unwrap(), b"newer");
        add_secrets(&db, "b", &[9; 32]).await;
        let error = db.run_transaction(guarded(row_guards(&rows))).await.unwrap_err();
        assert_eq!(vault.write_failed(&db, error).await, ROWS_CHANGED);

        // Changed password
        change_salt_elsewhere(&db).await;
        let error = db.run_transaction(guarded(vec![salt_guard(&Value::Null)])).await.unwrap_err();
        assert_eq!(vault.write_failed(&db, error).await, PASSWORD_CHANGED);
        assert!(vault.get_key().is_err());
        assert_eq!(query(&db, "SELECT id FROM credentials", vec![]).await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn rekey_stops_when_another_device_changed_the_password() {
        let db = database().await;
        let (vault, _) = vault();
        vault.init(&db).await.unwrap();
        vault.rekey(&db, None, Some("one".into()), None).await.unwrap();
        let key = vault.get_key().unwrap();
        add_secrets(&db, "a", &key).await;
        change_salt_elsewhere(&db).await;

        let result = vault.rekey(&db, Some("one".into()), Some("two".into()), None).await;
        assert_eq!(result, Err(PASSWORD_CHANGED.into()));
        assert_eq!(open_count(&db, &key).await, 3);
        assert_eq!(VaultConfig::read(&db).await.unwrap().salt, bytes_to_value(&[8; 32]));
        assert!(vault.get_key().is_err());
    }

    #[tokio::test]
    async fn password_without_secrets_is_never_proven_by_a_guess() {
        let db = database().await;
        legacy_password_vault(&db, "right").await;
        run(
            &db,
            "CREATE TRIGGER fail BEFORE UPDATE OF has_master_password ON vault_config \
             BEGIN SELECT RAISE(ABORT, 'offline'); END",
            vec![],
        )
        .await;
        let (vault, _) = vault();
        assert!(vault.init(&db).await.unwrap().is_locked);
        assert_eq!(vault.unlock(&db, "typo".into()).await, Err(PASSWORD_UNPROVEN.into()));
        assert!(!has_verifier(&db).await && vault.get_key().is_err());

        run(&db, "DROP TRIGGER fail", vec![]).await;
        let status = vault.unlock(&db, "anything".into()).await.unwrap();
        assert!(status.password_dropped && !status.is_locked);
        assert!(!VaultConfig::read(&db).await.unwrap().has_password);
    }

    #[tokio::test]
    async fn verifier_of_an_older_password_does_not_count() {
        let db = database().await;
        let (vault, _) = vault();
        vault.init(&db).await.unwrap();
        vault.rekey(&db, None, Some("old".into()), None).await.unwrap();
        // A version without a verifier changes the password
        let key = legacy_password_vault(&db, "new").await;
        add_secrets(&db, "a", &key).await;
        assert!(!has_verifier(&db).await);

        assert!(vault.init(&db).await.unwrap().is_locked);
        assert_eq!(vault.unlock(&db, "old".into()).await, Err(WRONG_PASSWORD.into()));
        vault.unlock(&db, "new".into()).await.unwrap();
        // The new verifier is enough once the last secret is gone
        run(&db, "DELETE FROM credentials", vec![]).await;
        vault.lock().await.unwrap();
        assert_eq!(vault.unlock(&db, "old".into()).await, Err(WRONG_PASSWORD.into()));
        vault.unlock(&db, "new".into()).await.unwrap();
    }

    #[tokio::test]
    async fn opens_offline_before_the_migration() {
        for password in [None, Some("right")] {
            let db = database().await;
            for column in ["verifier", "verifier_iv", "verifier_salt"] {
                run(&db, &format!("ALTER TABLE vault_config DROP COLUMN {column}"), vec![]).await;
            }
            let key = match password {
                Some(password) => legacy_password_vault(&db, password).await,
                None => derive_hostname_key().unwrap(),
            };
            add_secrets(&db, "a", &key).await;
            fail_updates_of(&db, "credential_fields").await;

            let (vault, _) = vault();
            let mut status = vault.init(&db).await.unwrap();
            if let Some(password) = password {
                assert!(status.is_locked);
                status = vault.unlock(&db, password.into()).await.unwrap();
            }
            assert_eq!(status.unreadable, 0);
            for row in read_rows(&db, VAULT_TABLES).await.unwrap() {
                assert_eq!(vault.decrypt(&row.encrypted, &row.iv).unwrap(), "a");
            }
        }
    }

    #[tokio::test]
    async fn shared_rows_keep_the_hostname_key_while_synced() {
        let db = database().await;
        let hostname = derive_hostname_key().unwrap();
        add_secrets(&db, "a", &hostname).await;
        let pem_key = super::super::credential::legacy_pem_key();
        let (data, iv) = encrypt_value("PEM", &pem_key).unwrap();
        run(
            &db,
            "INSERT INTO pem_keys VALUES ('k', ?, ?)",
            vec![bytes_to_value(&data), bytes_to_value(&iv)],
        )
        .await;
        db.inner.lock().await.as_mut().unwrap().sync_enabled = true;

        let (vault, _) = vault();
        assert_eq!(vault.init(&db).await.unwrap().unreadable, 0);
        assert_eq!(open_count(&db, &hostname).await, 3);
        let row = read_rows(&db, VAULT_TABLES).await.unwrap().pop().unwrap();
        assert_eq!(vault.decrypt(&row.encrypted, &row.iv).unwrap(), "a");
        let pem = read_rows(&db, PEM_TABLES).await.unwrap().pop().unwrap();
        assert!(pem.open(&pem_key).is_some());
    }

    #[tokio::test]
    async fn foreign_pem_key_does_not_block_the_vault() {
        let db = database().await;
        add_secrets(&db, "a", &derive_hostname_key().unwrap()).await;
        let (data, iv) = encrypt_value("PEM", &[9; 32]).unwrap();
        run(
            &db,
            "INSERT INTO pem_keys VALUES ('k', ?, ?)",
            vec![bytes_to_value(&data), bytes_to_value(&iv)],
        )
        .await;
        let (vault, _) = vault();
        assert_eq!(vault.init(&db).await.unwrap().unreadable, 0);
        assert_eq!(open_count(&db, &vault.get_key().unwrap()).await, 3);
    }
}

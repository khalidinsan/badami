// Copied from commit f50a97e (Badami 1.20.0) without its Tauri commands and tests.
// It stands for a computer that wasn't updated yet. Don't change it.
#![allow(dead_code)]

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

    pub async fn unlock(&self, db: &DbState, password: String) -> Result<VaultStatus, String> {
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
    pub async fn rekey(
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

// ─── For the tests ──────────────────────────────────────────────────

struct FixedKey(Key);

impl DeviceKeyStore for FixedKey {
    fn load(&self) -> Result<Option<Key>, String> {
        Ok(Some(self.0))
    }
    fn create(&self) -> Result<Key, String> {
        Ok(self.0)
    }
}

pub fn vault_with(key: Key) -> VaultState {
    VaultState::with_key_store(Box::new(FixedKey(key)))
}

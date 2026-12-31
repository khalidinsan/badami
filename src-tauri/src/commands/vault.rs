use super::db::{DbState, Table};
use super::vault_biometric::{Biometrics, SystemBiometrics};
use super::vault_change::ChangeReport;
use super::vault_lock::Activity;
use super::vault_rows::{read_items, rows, Cipher, Keys, Place, Secret};
use aes_gcm::{
    aead::{Aead, KeyInit, OsRng, Payload},
    Aes256Gcm, Nonce,
};
use argon2::{Algorithm, Argon2, Params, Version};
use libsql::Value;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use tauri::Emitter;
use zeroize::Zeroizing;

const APP_SECRET: &str = "badami-credential-vault-v1";
const VERIFIER_TEXT: &str = "badami-vault-verifier-v1";

// Error codes that the UI matches on. Every other error is text for the user.
pub const WRONG_PASSWORD: &str = "WRONG_PASSWORD";
pub const VAULT_LOCKED: &str = "VAULT_LOCKED";
/// A change of the whole vault was sent, and the server has to be read again.
pub const VAULT_PENDING: &str = "VAULT_PENDING";
/// The synced vault has less protection than this device knows it should have.
pub const VAULT_DOWNGRADED: &str = "VAULT_DOWNGRADED";
/// Only the local copy from before sync is there.
const VAULT_STALE_COPY: &str = "VAULT_STALE_COPY";
pub const DEVICE_KEY_MISSING: &str = "DEVICE_KEY_MISSING";

pub const PASSWORD_CHANGED: &str =
    "The master password was changed on another device. Unlock again.";
pub const ROWS_CHANGED: &str =
    "Some credentials changed at the same time, so nothing was saved. Try again.";
const PASSWORD_UNPROVEN: &str = "There are no saved secrets to check this password against, and it \
    couldn't be turned off. Check your connection and try again.";
pub const NOT_MIGRATED: &str = "The database still has to be updated, so items can't be changed \
    yet. Check your connection and restart Badami.";
const NEWER_FORMAT: &str = "A newer version of Badami changed this vault. Update Badami to open it.";
const UNREADABLE_VALUE: &str = "This value can't be decrypted with the vault's key.";

/// The newest vault format that this version knows
pub const FORMAT: i64 = 2;
/// Whether anything may turn a vault into format 2. While this is false, the master
/// password works as in Badami 1.20, and the windows don't offer the upgrade.
const UPGRADE_ENABLED: bool = true;
/// Refused, because it needs format 2
pub const VAULT_UPGRADE_OFF: &str = "VAULT_UPGRADE_OFF";

/// Tables encrypted with the vault key, and the column with the encrypted value.
const VAULT_TABLES: &[(&str, &str)] = &[
    ("credential_fields", "encrypted_value"),
    ("credential_totp", "encrypted_secret"),
    ("credential_env_vars", "encrypted_value"),
];
/// `VAULT_TABLES` and what 1.20 doesn't know. When 1.20 changes the password, old
/// values that were saved until then can't be read any more.
const KEYED_TABLES: &[(&str, &str)] = &[
    ("credential_fields", "encrypted_value"),
    ("credential_totp", "encrypted_secret"),
    ("credential_env_vars", "encrypted_value"),
    ("credential_history", "encrypted_value"),
];
/// Encrypted with the device key, so servers connect while the vault is locked.
const PEM_TABLES: &[(&str, &str)] = &[("pem_keys", "encrypted_data")];

/// Device setting with `Known`
const KNOWN_VAULT: &str = "vault_known";
/// Device setting that is there while plain text may still be in free pages
const SCRUB_PENDING: &str = "vault_scrub";
/// Device setting that is there once the replica was downloaded again after names
/// were encrypted
const REPLICA_CLEAN: &str = "vault_replica_clean";

/// Cost of the key from the master password. Also written into exported files.
pub const PASSWORD_MEMORY_KIB: u32 = 65536;
pub const PASSWORD_PASSES: u32 = 3;

pub type Key = [u8; 32];
/// A key that is erased from memory when it is no longer used
pub type SecretKey = Zeroizing<Key>;
pub type Statement = (String, Vec<Value>);

// ─── Device key ─────────────────────────────────────────────────────

/// Where the random key of this computer is kept. It encrypts the vault while
/// no master password is set, and saved PEM keys always.
pub(super) trait DeviceKeyStore: Send + Sync {
    /// `None` only when the store is readable and has no key.
    fn load(&self) -> Result<Option<SecretKey>, String>;
    /// Make the key. Only call this after `load` returned `None`.
    fn create(&self) -> Result<SecretKey, String>;
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(super) struct SystemKeyStore;

#[cfg(any(target_os = "macos", target_os = "windows"))]
impl SystemKeyStore {
    fn entry() -> Result<keyring::Entry, String> {
        crate::commands::credential::keychain_entry("Badami", "vault-device-key")
            .map_err(|e| format!("Couldn't open the system keychain: {e}"))
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
impl DeviceKeyStore for SystemKeyStore {
    fn load(&self) -> Result<Option<SecretKey>, String> {
        match Self::entry()?.get_secret().map(Zeroizing::new) {
            Ok(secret) => Key::try_from(secret.as_slice())
                .map(|key| Some(Zeroizing::new(key)))
                .map_err(|_| "The vault key in the system keychain is damaged.".to_string()),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(format!(
                "Couldn't read the vault key from the system keychain: {e}"
            )),
        }
    }

    fn create(&self) -> Result<SecretKey, String> {
        let key = random_key();
        Self::entry()?
            .set_secret(key.as_slice())
            .map_err(|e| format!("Couldn't save the vault key in the system keychain: {e}"))?;
        // Nothing may be encrypted with a key that was not really stored.
        if self.load()?.as_ref() != Some(&key) {
            return Err("The system keychain didn't keep the vault key.".to_string());
        }
        Ok(key)
    }
}

/// Not every Linux desktop has a keychain, and existing vaults were made with the derived
/// key, so it stays derived.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub(super) struct SystemKeyStore;

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
impl DeviceKeyStore for SystemKeyStore {
    fn load(&self) -> Result<Option<SecretKey>, String> {
        derive_hostname_key().map(Some)
    }

    fn create(&self) -> Result<SecretKey, String> {
        derive_hostname_key()
    }
}

// ─── Key derivation ─────────────────────────────────────────────────

pub fn random_key() -> SecretKey {
    let mut key = Zeroizing::new([0u8; 32]);
    OsRng.fill_bytes(key.as_mut_slice());
    key
}

pub fn argon2_key(
    secret: &[u8],
    salt: &[u8],
    memory_kib: u32,
    passes: u32,
) -> Result<SecretKey, String> {
    // Real cost would make unoptimised tests take minutes
    let memory_kib = if cfg!(test) { 64 } else { memory_kib };
    let failed = |e| format!("Couldn't derive the vault key: {e}");
    let params = Params::new(memory_kib, passes, 1, Some(32)).map_err(failed)?;
    let mut key = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(secret, salt, key.as_mut_slice())
        .map_err(failed)?;
    Ok(key)
}

/// The key of versions that had no device key. It changes with the hostname.
fn derive_hostname_key() -> Result<SecretKey, String> {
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

async fn hostname_key() -> Result<SecretKey, String> {
    tokio::task::spawn_blocking(derive_hostname_key)
        .await
        .map_err(|e| e.to_string())?
}

pub async fn password_key(password: String, salt: Vec<u8>) -> Result<SecretKey, String> {
    let password = Zeroizing::new(password);
    tokio::task::spawn_blocking(move || {
        argon2_key(password.as_bytes(), &salt, PASSWORD_MEMORY_KIB, PASSWORD_PASSES)
    })
    .await
    .map_err(|e| e.to_string())?
}

// ─── Encryption ─────────────────────────────────────────────────────

/// `bound` is what the data belongs to. It isn't stored, and without the same one
/// the data doesn't open.
pub fn encrypt_bytes(
    plaintext: &[u8],
    key: &Key,
    bound: &[u8],
) -> Result<(Vec<u8>, Vec<u8>), String> {
    let mut iv = [0u8; 12];
    OsRng.fill_bytes(&mut iv);
    let encrypted = Aes256Gcm::new(key.into())
        .encrypt(Nonce::from_slice(&iv), Payload { msg: plaintext, aad: bound })
        .map_err(|e| format!("Encryption failed: {e}"))?;
    Ok((encrypted, iv.to_vec()))
}

/// `None` when the key or `bound` is not the one the data was encrypted with.
pub fn decrypt_bytes(
    encrypted: &[u8],
    iv: &[u8],
    key: &Key,
    bound: &[u8],
) -> Option<Zeroizing<Vec<u8>>> {
    if iv.len() != 12 {
        return None;
    }
    Aes256Gcm::new(key.into())
        .decrypt(Nonce::from_slice(iv), Payload { msg: encrypted, aad: bound })
        .ok()
        .map(Zeroizing::new)
}

/// Encrypt as format 1 does it, which is also how PEM keys are stored.
pub fn encrypt_value(plaintext: &str, key: &Key) -> Result<(Vec<u8>, Vec<u8>), String> {
    encrypt_bytes(plaintext.as_bytes(), key, b"")
}

fn decrypt_value(encrypted: &[u8], iv: &[u8], key: &Key) -> Option<String> {
    let mut bytes = decrypt_bytes(encrypted, iv, key, b"")?;
    String::from_utf8(std::mem::take(&mut *bytes)).ok()
}

// ─── Stored form ────────────────────────────────────────────────────

/// Encrypted values of format 1 are stored as JSON text, such as "[1,2,3]".
pub fn bytes_to_value(bytes: &[u8]) -> Value {
    Value::Text(serde_json::json!(bytes).to_string())
}

/// Read the JSON text of format 1, the base64 of format 2, and the plain blobs
/// that the column type suggests.
pub fn value_to_bytes(value: Value) -> Vec<u8> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    match value {
        Value::Text(text) if text.starts_with('[') => {
            serde_json::from_str(&text).unwrap_or_default()
        }
        Value::Text(text) => STANDARD.decode(text).unwrap_or_default(),
        Value::Blob(blob) => serde_json::from_slice(&blob).unwrap_or(blob),
        _ => Vec::new(),
    }
}

pub fn text_or_null(text: Option<String>) -> Value {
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

pub async fn is_synced(db: &DbState) -> bool {
    #[cfg(test)]
    if db.faults.lock().unwrap().synced {
        return true;
    }
    db.inner.lock().await.as_ref().is_some_and(|inner| inner.sync_enabled)
}

/// A value of format 1, or a PEM key.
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
    fn open(&self, key: &Key) -> Option<Zeroizing<Vec<u8>>> {
        decrypt_bytes(&self.encrypted, &self.iv, key, b"")
    }

    fn open_any(&self, keys: &[SecretKey]) -> Option<Zeroizing<Vec<u8>>> {
        keys.iter().find_map(|key| self.open(key))
    }

    /// Leaves the row alone when it changed since it was read.
    fn update(&self, plaintext: &[u8], key: &Key) -> Result<Statement, String> {
        let (encrypted, iv) = encrypt_bytes(plaintext, key, b"")?;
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

/// Stop unless the vault still has these settings.
pub fn config_guard(config: &VaultConfig) -> Statement {
    let (format, params) = match config.format {
        Some(format) => ("OR format IS NOT ?", vec![config.salt.clone(), Value::Integer(format)]),
        None => ("", vec![config.salt.clone()]),
    };
    (
        format!("UPDATE vault_config SET created_at = NULL WHERE argon2_salt IS NOT ? {format}"),
        params,
    )
}

/// Stop unless the vault holds exactly these secrets, unchanged.
fn row_guards(tables: &[(&str, &str)], rows: &[SecretRow]) -> Vec<Statement> {
    let counts = tables.iter().map(|&(table, column)| {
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

/// What can be encrypted with a key of this computer. In format 2 that is only PEM keys.
pub(super) fn device_key_rows(tables: &[Table]) -> impl Iterator<Item = Cipher> + '_ {
    let is_sealed = VaultConfig::of(tables).format() == FORMAT;
    let secrets = if is_sealed { &[] } else { KEYED_TABLES };
    secrets
        .iter()
        .chain(PEM_TABLES)
        .flat_map(|(table, column)| rows(tables, table).filter_map(|row| row.cipher(column, "iv")))
}

pub(super) fn opens_with(cipher: &Cipher, keys: &[SecretKey]) -> bool {
    keys.iter().any(|key| decrypt_bytes(&cipher.data, &cipher.iv, key, b"").is_some())
}

#[derive(Clone)]
pub struct VaultConfig {
    pub has_password: bool,
    /// As stored, to compare and guard with
    pub salt: Value,
    /// Only when it belongs to the present salt: versions without a verifier change
    /// the password and leave the old one behind.
    verifier: Option<Cipher>,
    /// `None` until migration 027 could run, which is the same as format 1
    pub format: Option<i64>,
    pub hint: Option<String>,
}

impl VaultConfig {
    async fn read(db: &DbState) -> Result<Self, String> {
        Ok(Self::of(&db.snapshot(&[("vault_config", "")], None).await?))
    }

    pub fn of(tables: &[Table]) -> Self {
        let Some(row) = rows(tables, "vault_config").next() else {
            let is_migrated = tables
                .iter()
                .any(|t| t.name == "vault_config" && t.columns.iter().any(|c| c == "format"));
            return Self::without_password(is_migrated.then_some(1));
        };
        let salt = row.value("argon2_salt");
        Self {
            has_password: row.integer("has_master_password") == Some(1),
            verifier: row
                .cipher("verifier", "verifier_iv")
                .filter(|_| row.value("verifier_salt") == salt),
            format: row.integer("format"),
            hint: row.text("password_hint"),
            salt,
        }
    }

    fn without_password(format: Option<i64>) -> Self {
        Self { has_password: false, salt: Value::Null, verifier: None, format, hint: None }
    }

    pub fn format(&self) -> i64 {
        self.format.unwrap_or(1)
    }

    pub async fn key(&self, password: String) -> Result<SecretKey, String> {
        password_key(password, value_to_bytes(self.salt.clone())).await
    }

    /// The verifier proves the password. In format 1, so does any row it opens:
    /// vaults from before the verifier have nothing else, and those versions
    /// accepted every password, so rows saved after a typo still need that one.
    fn proves(&self, rows: &[SecretRow], key: &SecretKey) -> bool {
        let keys = Keys { keys: vec![key.clone()], format: self.format() };
        let opens = |cipher: &Cipher| keys.open(cipher, &Place::verifier()).is_some();
        self.verifier.as_ref().is_some_and(opens)
            || (self.format() == 1 && rows.iter().any(|row| row.open(key).is_some()))
    }

    /// Whether the password of this key opens the vault later too.
    pub fn is_verified_by(&self, key: &SecretKey) -> bool {
        self.proves(&[], key)
    }

    /// Whether this is the password of the vault in the database.
    pub async fn is_key(&self, db: &DbState, key: &SecretKey) -> Result<bool, String> {
        Ok(self.proves(&read_rows(db, VAULT_TABLES).await?, key))
    }

    /// Nothing was encrypted with the master password, so no entered password
    /// can be checked: there are no secrets, or an older version was interrupted
    /// while removing the password, or saved everything without it.
    fn password_unused(&self, rows: &[SecretRow], computer_keys: &[SecretKey]) -> bool {
        self.has_password
            && self.format() == 1
            && self.verifier.is_none()
            && rows.iter().all(|row| row.open_any(computer_keys).is_some())
    }
}

/// Save the password settings. `password` is the new salt and the keys made with
/// it, if there is one.
pub fn config_statement(
    password: Option<(&[u8], &Keys)>,
    hint: Option<String>,
) -> Result<Statement, String> {
    let (salt, [verifier, verifier_iv]) = match password {
        Some((salt, keys)) => {
            let verifier = keys.encrypt_values(VERIFIER_TEXT.as_bytes(), &Place::verifier())?;
            (bytes_to_value(salt), verifier)
        }
        None => (Value::Null, [Value::Null, Value::Null]),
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

/// Note, in the same transaction, that plain text gets replaced in the local file.
pub fn scrub_statement() -> Statement {
    (
        "INSERT OR REPLACE INTO device_settings (key, value) VALUES (?, '1')".to_string(),
        vec![Value::Text(SCRUB_PENDING.to_string())],
    )
}

/// What this device knows about its vault. A sync server that says it has less
/// protection is not believed.
#[derive(Serialize, Deserialize, PartialEq)]
struct Known {
    format: i64,
    has_password: bool,
}

// ─── State ──────────────────────────────────────────────────────────

pub(super) enum Session {
    /// `init` has not succeeded yet, so there is no key to use
    Uninitialised,
    /// The whole vault was changed, and the result isn't checked yet. Nothing can be
    /// read or written until then. Holds the new keys, unless the app was started
    /// again since.
    Unsettled(Option<OpenKeys>),
    Locked,
    Unlocked(OpenKeys),
}

#[derive(Clone)]
pub(super) struct OpenKeys {
    pub key: SecretKey,
    /// Other keys of this computer. Rows of format 1 can't always be moved to `key`.
    pub computer_keys: Vec<SecretKey>,
}

pub(super) struct VaultInner {
    pub session: Session,
    /// The settings that the session belongs to
    pub config: VaultConfig,
    unreadable: usize,
    damaged: usize,
    password_dropped: bool,
    /// How far a change of the whole vault got that isn't checked yet
    pub pending: Option<ChangeReport>,
    cleanup_pending: bool,
}

/// Holds the vault key in memory while the vault is unlocked.
pub struct VaultState {
    inner: Mutex<VaultInner>,
    /// Held by everything that changes the key or writes encrypted rows, so no
    /// row is written with a key that is just being replaced.
    pub writes: tokio::sync::Mutex<()>,
    device_keys: Box<dyn DeviceKeyStore>,
    pub(super) allows_upgrade: bool,
    pub(super) biometrics: Arc<dyn Biometrics>,
    pub(super) activity: Mutex<Activity>,
    /// Items are only removed from the trash once per start
    trash_checked: AtomicBool,
    /// The replica is only replaced once per start, and after an upgrade
    pub(super) replica_tried: AtomicBool,
    app: OnceLock<tauri::AppHandle>,
    data_dir: OnceLock<PathBuf>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct VaultStatus {
    pub is_locked: bool,
    /// Stored secrets of format 1 that no known key can decrypt. They are left as
    /// they are.
    pub unreadable: usize,
    /// A master password was set but encrypted nothing, so it was turned off.
    pub password_dropped: bool,
    pub format: i64,
    /// The windows may offer format 2
    pub upgrade_available: bool,
    /// Items of format 2 that can't be used, because something in them can't be
    /// read or wasn't written by Badami
    pub damaged: usize,
    /// The last change of the whole vault still has to be checked
    pub pending: bool,
    /// Old text of the vault is still in a file on this computer
    pub cleanup_pending: bool,
}

impl VaultState {
    pub fn new() -> Self {
        Self::with_key_store(Box::new(SystemKeyStore), Arc::new(SystemBiometrics))
    }

    fn with_key_store(
        device_keys: Box<dyn DeviceKeyStore>,
        biometrics: Arc<dyn Biometrics>,
    ) -> Self {
        Self {
            inner: Mutex::new(VaultInner {
                session: Session::Uninitialised,
                config: VaultConfig::without_password(None),
                unreadable: 0,
                damaged: 0,
                password_dropped: false,
                pending: None,
                cleanup_pending: false,
            }),
            writes: tokio::sync::Mutex::new(()),
            device_keys,
            allows_upgrade: UPGRADE_ENABLED,
            biometrics,
            activity: Mutex::default(),
            trash_checked: AtomicBool::new(false),
            replica_tried: AtomicBool::new(false),
            app: OnceLock::new(),
            data_dir: OnceLock::new(),
        }
    }

    /// Connect the vault to the app. Without a data folder there is no place for
    /// recovery copies, and the whole vault can't be changed.
    pub fn bind(&self, app: tauri::AppHandle, data_dir: PathBuf) {
        let _ = self.data_dir.set(data_dir);
        let _ = self.app.set(app);
    }

    pub(super) fn emit(&self, event: &str, payload: impl Serialize + Clone) {
        if let Some(app) = self.app.get() {
            let _ = app.emit(event, payload);
        }
    }

    /// Tell every window and paired browser that items or the lock changed.
    pub fn notify(&self) {
        self.emit("vault-changed", ());
    }

    pub(super) fn data_dir(&self) -> Result<&PathBuf, String> {
        self.data_dir.get().ok_or_else(|| "The data folder isn't known yet.".to_string())
    }

    pub(super) fn inner(&self) -> Result<MutexGuard<'_, VaultInner>, String> {
        self.inner.lock().map_err(|e| format!("Lock error: {e}"))
    }

    pub(super) fn status(&self) -> Result<VaultStatus, String> {
        let inner = self.inner()?;
        Ok(VaultStatus {
            is_locked: !matches!(inner.session, Session::Unlocked(_)),
            unreadable: inner.unreadable,
            password_dropped: inner.password_dropped,
            format: inner.config.format(),
            upgrade_available: self.allows_upgrade,
            damaged: inner.damaged,
            pending: matches!(inner.session, Session::Unsettled(_)),
            cleanup_pending: inner.cleanup_pending,
        })
    }

    pub fn get_key(&self) -> Result<SecretKey, String> {
        match &self.inner()?.session {
            Session::Unlocked(open) => Ok(open.key.clone()),
            Session::Locked => {
                Err("Vault is locked. Open Credentials to unlock it, then try again.".to_string())
            }
            Session::Unsettled(_) => Err(VAULT_PENDING.to_string()),
            Session::Uninitialised => {
                Err("The vault isn't open. Open Credentials to see why, then try again.".to_string())
            }
        }
    }

    /// Whether a master password protects the open vault, so locking makes sense.
    pub fn can_lock(&self) -> bool {
        self.inner().is_ok_and(|inner| {
            match inner.session {
                Session::Unlocked(_) => inner.config.has_password,
                // The new keys must not stay in memory either
                Session::Unsettled(Some(_)) => true,
                _ => false,
            }
        })
    }

    /// Open the vault if nothing did yet, such as a browser that asks before a
    /// window is ready. Callers must not hold `writes`.
    pub async fn ensure_open(&self, db: &DbState) -> Result<(), String> {
        let is_new = matches!(self.inner()?.session, Session::Uninitialised);
        if is_new {
            self.init(db).await?;
        }
        Ok(())
    }

    /// For the few writes that need no keys: not before a change of the whole vault was
    /// checked. Callers must not hold `writes`.
    pub async fn refuse_pending(&self, db: &DbState) -> Result<(), String> {
        // Why it doesn't open is no concern of those
        let _ = self.ensure_open(db).await;
        match self.inner()?.session {
            Session::Unsettled(_) => Err(VAULT_PENDING.to_string()),
            _ => Ok(()),
        }
    }

    /// The keys to read items with. `VAULT_LOCKED` when a password is needed.
    pub async fn keys(&self, db: &DbState) -> Result<Keys, String> {
        if let Err(e) = self.ensure_open(db).await {
            // Without a master password names are plain text, and the list shows
            // them even when the keychain can't be read.
            let config = VaultConfig::read(db).await?;
            self.refuse_marked(db).await?;
            if config.has_password || self.check_known(db, &config).await.is_err() {
                return Err(e);
            }
            return Ok(Keys { keys: Vec::new(), format: 1 });
        }
        self.open_keys()
    }

    /// `keys` for a vault that was opened before.
    pub fn open_keys(&self) -> Result<Keys, String> {
        let inner = self.inner()?;
        match &inner.session {
            Session::Unlocked(open) => {
                let mut keys = vec![open.key.clone()];
                keys.extend(open.computer_keys.iter().cloned());
                Ok(Keys { keys, format: inner.config.format() })
            }
            Session::Unsettled(_) => Err(VAULT_PENDING.to_string()),
            _ => Err(VAULT_LOCKED.to_string()),
        }
    }

    /// Decrypt a value that a window got from `credential_get`.
    pub fn decrypt(&self, token: &str) -> Result<Zeroizing<String>, String> {
        self.get_key()?;
        let secret = Secret::from_token(token).ok_or(UNREADABLE_VALUE)?;
        secret.open(&self.open_keys()?).ok_or_else(|| UNREADABLE_VALUE.to_string())
    }

    /// The keys to save secrets with, and the statement that has to come first in
    /// their transaction. Hold `writes`, and pass a failure to `write_failed`.
    pub fn write_session(&self) -> Result<(Keys, Statement), String> {
        self.get_key()?;
        let keys = self.open_keys()?;
        let inner = self.inner()?;
        if inner.config.format.is_none() {
            return Err(NOT_MIGRATED.to_string());
        }
        Ok((keys, config_guard(&inner.config)))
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

    /// Start using the vault with these keys, or locked without them.
    pub(super) async fn start_session(
        &self,
        db: &DbState,
        open: Option<OpenKeys>,
        config: VaultConfig,
    ) -> Result<VaultStatus, String> {
        let (mut unreadable, mut damaged) = (0, 0);
        if let Some(open) = &open {
            let mut keys = vec![open.key.clone()];
            keys.extend(open.computer_keys.iter().cloned());
            if config.format() == 1 {
                let rows = read_rows(db, VAULT_TABLES).await?;
                unreadable = rows.iter().filter(|row| row.open_any(&keys).is_none()).count();
            }
            let keys = Keys { keys, format: config.format() };
            let items = read_items(db, None).await?;
            damaged = items.iter().filter(|item| item.read(&keys).is_none()).count();
            match self.remember(db, config.format(), config.has_password).await {
                // `badami.db` can be broken while the replica is fine
                Err(e) if config.format() == 1 => {
                    eprintln!("[vault] couldn't note the state of the vault: {e}");
                }
                result => result?,
            }
        }
        let is_sealed = config.format() == FORMAT;
        {
            let mut inner = self.inner()?;
            if open.is_some() && !matches!(inner.session, Session::Unlocked(_)) {
                self.restart_activity();
            }
            inner.session = open.map_or(Session::Locked, Session::Unlocked);
            inner.config = config;
            inner.unreadable = unreadable;
            inner.damaged = damaged;
        }
        if self.get_key().is_ok() {
            if is_sealed {
                // The vault that is open is good, so older ones can go
                self.clean_up(db).await;
            } else if matches!(db.device_setting(REPLICA_CLEAN).await, Ok(Some(_))) {
                db.set_device_setting(REPLICA_CLEAN, None).await?;
            }
        }
        self.status()
    }

    /// Remove what older vaults left in `badami.db`: the vault from before sync, and
    /// plain text in its free space. Tried again at the next start until it worked.
    async fn clean_up(&self, db: &DbState) {
        let clean = async {
            super::vault_change::step();
            db.drop_stale_vault().await?;
            super::vault_change::step();
            if db.device_setting(SCRUB_PENDING).await?.is_some() {
                db.scrub().await?;
                super::vault_change::step();
                db.set_device_setting(SCRUB_PENDING, None).await?;
            }
            Ok::<_, String>(())
        };
        let result = clean.await;
        if let Err(e) = &result {
            eprintln!("[vault] old text of the vault is still in the local database: {e}");
        }
        let has_old_replica = self.has_old_replica(db).await;
        if let Ok(mut inner) = self.inner() {
            inner.cleanup_pending = result.is_err() || has_old_replica;
        }
        if !has_old_replica || self.replica_tried.swap(true, Ordering::Relaxed) {
            return;
        }
        if let Some(app) = self.app.get().cloned() {
            use tauri::Manager;
            tauri::async_runtime::spawn(async move {
                let (vault, db) = (app.state::<VaultState>(), app.state::<DbState>());
                if let Err(e) = vault.renew_replica(&db).await {
                    eprintln!("[vault] the synced database wasn't replaced: {e}");
                }
            });
        }
    }

    /// The files of the replica can still have names from before they were encrypted,
    /// here or on another computer.
    async fn has_old_replica(&self, db: &DbState) -> bool {
        is_synced(db).await && !matches!(db.device_setting(REPLICA_CLEAN).await, Ok(Some(_)))
    }

    /// Replace the replica with a new download, which has no old text. The vault is
    /// upgraded and fine without it, so a failure only means trying again later.
    pub(super) async fn renew_replica(&self, db: &DbState) -> Result<(), String> {
        if !self.has_old_replica(db).await {
            return Ok(());
        }
        let dir = self.data_dir()?;
        let fresh = db.download_beside(dir).await?;
        {
            let _guard = self.writes.lock().await;
            db.replace_replica(dir, fresh).await?;
            db.set_device_setting(REPLICA_CLEAN, Some("1")).await?;
            let is_scrubbed = db.device_setting(SCRUB_PENDING).await?.is_none();
            self.inner()?.cleanup_pending = !is_scrubbed;
        }
        self.notify();
        Ok(())
    }

    // ── What this device knows ──────────────────────────────────────

    async fn known(db: &DbState) -> Result<Option<Known>, String> {
        let known = db.device_setting(KNOWN_VAULT).await?;
        Ok(known.and_then(|json| serde_json::from_str(&json).ok()))
    }

    pub(super) async fn knows_password(&self, db: &DbState) -> Result<bool, String> {
        Ok(Self::known(db).await?.is_some_and(|known| known.has_password))
    }

    pub(super) async fn remember(
        &self,
        db: &DbState,
        format: i64,
        has_password: bool,
    ) -> Result<(), String> {
        let known = Known { format, has_password };
        if Self::known(db).await?.as_ref() == Some(&known) {
            return Ok(());
        }
        let json = serde_json::json!(known).to_string();
        db.set_device_setting(KNOWN_VAULT, Some(&json)).await
    }

    /// Refuse a vault that this device knows to be another one.
    pub(super) async fn check_known(
        &self,
        db: &DbState,
        config: &VaultConfig,
    ) -> Result<(), String> {
        if db.is_stale_copy().await {
            return Err(VAULT_STALE_COPY.to_string());
        }
        if config.format() > FORMAT {
            return Err(NEWER_FORMAT.to_string());
        }
        let known = match Self::known(db).await {
            // Without `badami.db` a vault of format 1 opens as it does in 1.20. This
            // device then can't tell whether it used to have more protection.
            Err(e) if config.format() == 1 => {
                eprintln!("[vault] couldn't read what this device knows: {e}");
                None
            }
            known => known?,
        };
        match known {
            Some(known)
                if config.format() < known.format || (known.has_password && !config.has_password) =>
            {
                Err(VAULT_DOWNGRADED.to_string())
            }
            _ => Ok(()),
        }
    }

    /// The user says that the older vault on the server is right.
    pub(super) async fn accept_downgrade(&self, db: &DbState) -> Result<(), String> {
        let _guard = self.writes.lock().await;
        self.refuse_marked(db).await?;
        db.set_device_setting(KNOWN_VAULT, None).await
    }

    // ── Keys of this computer ───────────────────────────────────────

    /// The device key, made on first use. Fails when there is none but PEM keys
    /// need one: it is lost, and only the user can decide to go on without it.
    pub(super) async fn device_key(&self, db: &DbState) -> Result<SecretKey, String> {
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
    pub(super) async fn computer_keys(&self) -> Result<Vec<SecretKey>, String> {
        let mut keys = vec![hostname_key().await?];
        // Only used to rescue rows, so an unreadable keychain is no reason to stop
        keys.extend(self.device_keys.load().ok().flatten());
        Ok(keys)
    }

    /// The keys of this computer for a recovery copy, read once: a copy without a key
    /// that its rows need would be worth nothing for them. Stops when the keychain can't
    /// be read and some of these rows may need it. `others` may open rows too.
    pub(super) async fn recovery_keys(
        &self,
        tables: &[Table],
        others: &[SecretKey],
    ) -> Result<Vec<SecretKey>, String> {
        let mut keys = vec![hostname_key().await?, Zeroizing::new(super::credential::legacy_pem_key())];
        match self.device_keys.load() {
            Ok(key) => keys.extend(key),
            Err(error) => {
                let known = [&keys[..], others].concat();
                if device_key_rows(tables).any(|cipher| !opens_with(&cipher, &known)) {
                    return Err(format!(
                        "{error} Saved secrets need it, so nothing was changed. Allow Badami to \
                         use the keychain, then try again."
                    ));
                }
            }
        }
        Ok(keys)
    }

    /// Make a device key although the lost one still has rows. The user agreed to that.
    pub(super) fn new_device_key(&self) -> Result<SecretKey, String> {
        self.device_keys.create()
    }

    pub(super) fn stored_device_key(&self) -> Result<Option<SecretKey>, String> {
        self.device_keys.load()
    }

    /// Statements that move rows with another key of this computer to `key`.
    fn repairs(
        rows: &[SecretRow],
        key: &Key,
        computer_keys: &[SecretKey],
    ) -> Result<Vec<Statement>, String> {
        rows.iter()
            .filter(|row| row.open(key).is_none())
            .filter_map(|row| Some(row.update(&row.open_any(computer_keys)?, key)))
            .collect()
    }

    /// Improve what is stored. The vault works without it, so a failure must not
    /// keep it shut, such as when the sync server can't be reached.
    async fn try_write(db: &DbState, config: &VaultConfig, statements: Vec<Statement>) -> bool {
        if statements.is_empty() {
            return true;
        }
        let mut transaction = vec![config_guard(config)];
        transaction.extend(statements);
        let result = db.run_transaction(transaction).await;
        if let Err(e) = &result {
            eprintln!("[vault] couldn't update the stored vault: {e}");
        }
        result.is_ok()
    }

    // ── Opening ─────────────────────────────────────────────────────

    /// Open the vault as the database describes it. Safe to call again, such as
    /// after the active database changed: an unlocked vault stays unlocked while
    /// its master password is still the same.
    pub async fn init(&self, db: &DbState) -> Result<VaultStatus, String> {
        let status = {
            let _guard = self.writes.lock().await;
            self.init_locked(db).await?
        };
        if !status.pending && !self.trash_checked.swap(true, Ordering::Relaxed) {
            match super::credentials::empty_old_trash(db).await {
                Ok(0) => {}
                Ok(_) => self.notify(),
                Err(e) => eprintln!("[vault] couldn't empty the trash: {e}"),
            }
        }
        Ok(status)
    }

    /// `init` for callers that hold `writes`.
    pub(super) async fn init_locked(&self, db: &DbState) -> Result<VaultStatus, String> {
        let state = |inner: &VaultInner| std::mem::discriminant(&inner.session);
        let before = state(&*self.inner()?);
        let result = self.init_session(db).await;
        if state(&*self.inner()?) != before {
            self.notify();
        }
        result
    }

    async fn init_session(&self, db: &DbState) -> Result<VaultStatus, String> {
        if let Some(status) = self.resume_change(db).await? {
            return Ok(status);
        }
        let config = VaultConfig::read(db).await?;
        let mut open = None;
        {
            let mut inner = self.inner()?;
            let is_same = inner.config.has_password == config.has_password
                && inner.config.salt == config.salt
                && inner.config.format() == config.format();
            match &inner.session {
                Session::Unlocked(keys) if is_same && config.has_password => {
                    open = Some(keys.clone());
                }
                Session::Locked if is_same => return self.status_of(inner),
                Session::Uninitialised => {}
                _ => inner.session = Session::Uninitialised,
            }
        }
        if open.is_some() {
            // A sync can bring in damaged items
            return self.start_session(db, open, config).await;
        }
        self.check_known(db, &config).await?;
        let status = self.open(db, config).await?;
        if let Err(e) = self.move_pem_keys(db).await {
            // Reading still falls back to the old key
            eprintln!("[vault] PEM keys keep their old key: {e}");
        }
        Ok(status)
    }

    fn status_of(&self, inner: MutexGuard<'_, VaultInner>) -> Result<VaultStatus, String> {
        drop(inner);
        self.status()
    }

    async fn open(&self, db: &DbState, mut config: VaultConfig) -> Result<VaultStatus, String> {
        let rows = read_rows(db, VAULT_TABLES).await?;
        let mut computer_keys = self.computer_keys().await?;

        if config.has_password {
            // Turn an unused password off instead of trusting whatever is typed
            // first. The guards make sure that the server has no other secrets.
            let mut turn_off = row_guards(VAULT_TABLES, &rows);
            turn_off.push(config_statement(None, None)?);
            if !config.password_unused(&rows, &computer_keys)
                || !Self::try_write(db, &config, turn_off).await
            {
                return self.start_session(db, None, config).await;
            }
            self.inner()?.password_dropped = true;
            config = VaultConfig::without_password(config.format);
        } else if config.format() == FORMAT {
            return Err(VAULT_DOWNGRADED.to_string());
        }

        let key = match self.device_keys.load()? {
            Some(key) => key,
            None => {
                if !rows.is_empty() && rows.iter().all(|r| r.open_any(&computer_keys).is_none()) {
                    return Err(DEVICE_KEY_MISSING.to_string());
                }
                let key = self.device_keys.create()?;
                computer_keys.push(key.clone());
                key
            }
        };
        let statements = Self::repairs(&rows, &key, &computer_keys)?;
        // Another computer with this hostname may still need the shared rows
        if !is_synced(db).await {
            Self::try_write(db, &config, statements).await;
        }
        self.start_session(db, Some(OpenKeys { key, computer_keys }), config).await
    }

    /// Go on with a new device key after the old one was lost. Rows that need the
    /// old one stay as they are.
    async fn replace_device_key(&self, db: &DbState) -> Result<VaultStatus, String> {
        let _guard = self.writes.lock().await;
        self.refuse_marked(db).await?;
        if self.device_keys.load()?.is_none() {
            self.device_keys.create()?;
        }
        let config = VaultConfig::read(db).await?;
        self.check_known(db, &config).await?;
        if config.has_password {
            // With a master password, only PEM keys use the device key
            let is_open = !matches!(self.inner()?.session, Session::Uninitialised);
            if is_open {
                return self.status();
            }
        }
        self.open(db, config).await
    }

    pub(crate) async fn unlock(
        &self,
        db: &DbState,
        password: String,
    ) -> Result<VaultStatus, String> {
        let _guard = self.writes.lock().await;
        if let Some(status) = self.wants_key(db).await? {
            return Ok(status);
        }
        let computer_keys = self.computer_keys().await?;
        let mut config = VaultConfig::read(db).await?;
        self.check_known(db, &config).await?;
        let mut rows = read_rows(db, VAULT_TABLES).await?;
        if config.password_unused(&rows, &computer_keys) {
            // Turning it off failed earlier. The replica may also be out of date.
            db.pull_latest().await?;
            config = VaultConfig::read(db).await?;
            self.check_known(db, &config).await?;
            let status = self.open(db, config).await?;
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
        self.open_with(db, config, rows, OpenKeys { key, computer_keys }).await
    }

    /// Unlock with a key that opened the vault with this salt before.
    pub(super) async fn unlock_with_key(
        &self,
        db: &DbState,
        key: SecretKey,
        salt: &[u8],
    ) -> Result<VaultStatus, String> {
        let _guard = self.writes.lock().await;
        if let Some(status) = self.wants_key(db).await? {
            return Ok(status);
        }
        let config = VaultConfig::read(db).await?;
        self.check_known(db, &config).await?;
        let rows = read_rows(db, VAULT_TABLES).await?;
        if !config.has_password
            || value_to_bytes(config.salt.clone()) != salt
            || !config.proves(&rows, &key)
        {
            return Err(WRONG_PASSWORD.to_string());
        }
        let computer_keys = self.computer_keys().await?;
        self.open_with(db, config, rows, OpenKeys { key, computer_keys }).await
    }

    /// The salt of the master password, if one is set.
    pub(super) async fn password_salt(&self, db: &DbState) -> Result<Option<Vec<u8>>, String> {
        let config = VaultConfig::read(db).await?;
        Ok(config.has_password.then(|| value_to_bytes(config.salt)))
    }

    /// Ask for the master password again before something sensitive.
    pub(super) async fn check_password(
        &self,
        db: &DbState,
        password: Option<String>,
    ) -> Result<(), String> {
        let config = VaultConfig::read(db).await?;
        if !config.has_password {
            return Ok(());
        }
        let key = config.key(password.unwrap_or_default()).await?;
        match self.get_key() {
            Ok(current) if current == key => Ok(()),
            Ok(_) => Err(WRONG_PASSWORD.to_string()),
            Err(_) => Err(VAULT_LOCKED.to_string()),
        }
    }

    /// The last steps of unlocking. The key was proven.
    async fn open_with(
        &self,
        db: &DbState,
        config: VaultConfig,
        rows: Vec<SecretRow>,
        open: OpenKeys,
    ) -> Result<VaultStatus, String> {
        if self.is_marked(db).await? {
            // This is the first moment that the result can be checked
            self.finish(db, Some(open)).await?;
            return self.status();
        }
        if config.format() == 1 {
            let statements = Self::repairs(&rows, &open.key, &open.computer_keys)?;
            Self::try_write(db, &config, statements).await;
            if config.verifier.is_none() {
                let (encrypted, iv) = encrypt_value(VERIFIER_TEXT, &open.key)?;
                let statement = (
                    "UPDATE vault_config SET verifier = ?, verifier_iv = ?, verifier_salt = ? \
                     WHERE id = 'singleton'"
                        .to_string(),
                    vec![bytes_to_value(&encrypted), bytes_to_value(&iv), config.salt.clone()],
                );
                Self::try_write(db, &config, vec![statement]).await;
            }
        }
        self.start_session(db, Some(open), config).await
    }

    /// Lock as soon as no write is running.
    pub async fn lock(&self) -> Result<(), String> {
        let _guard = self.writes.lock().await;
        self.lock_session()
    }

    /// Lock right now, or return false when a write is still running.
    pub fn try_lock(&self) -> bool {
        self.writes.try_lock().is_ok_and(|_guard| self.lock_session().is_ok())
    }

    fn lock_session(&self) -> Result<(), String> {
        {
            let mut inner = self.inner()?;
            if matches!(inner.session, Session::Unsettled(_)) {
                inner.session = Session::Unsettled(None);
            } else if !inner.config.has_password {
                return Err("Set a master password first to lock the vault.".to_string());
            } else {
                inner.session = Session::Locked;
            }
        }
        self.notify();
        Ok(())
    }

    /// Set, change, or remove the master password in format 1, as Badami 1.20 does it.
    /// Everything is decrypted in memory first, then written with the new settings in
    /// one transaction, and only then the key is swapped.
    pub(super) async fn rekey_format_1(
        &self,
        db: &DbState,
        current_password: Option<String>,
        new_password: Option<String>,
        hint: Option<String>,
    ) -> Result<(), String> {
        let _guard = self.writes.lock().await;
        // Rows that this device doesn't know yet would keep the old key
        db.pull_latest().await?;
        let config = VaultConfig::read(db).await?;
        self.check_known(db, &config).await?;
        if config.format() != 1 {
            return Err(VAULT_UPGRADE_OFF.to_string());
        }
        let is_other_vault = {
            let inner = self.inner()?;
            inner.config.has_password != config.has_password || inner.config.salt != config.salt
        };
        if is_other_vault {
            self.init_locked(db).await?;
            return Err(PASSWORD_CHANGED.to_string());
        }
        // The history came with the format column
        let tables = if config.format.is_some() { KEYED_TABLES } else { VAULT_TABLES };
        let rows = read_rows(db, tables).await?;

        let current_key = if config.has_password {
            let key = config.key(current_password.unwrap_or_default()).await?;
            if !config.is_key(db, &key).await? && self.get_key() != Ok(key.clone()) {
                return Err(WRONG_PASSWORD.to_string());
            }
            key
        } else {
            self.get_key()?
        };
        let computer_keys = self.computer_keys().await?;
        let mut keys = vec![current_key];
        keys.extend(computer_keys.iter().cloned());

        let (new_key, new_salt) = match new_password {
            Some(password) => {
                let mut salt = vec![0u8; 32];
                OsRng.fill_bytes(&mut salt);
                (password_key(password, salt.clone()).await?, Some(salt))
            }
            None if is_synced(db).await => {
                return Err("Turn off sync first. Your other devices need the master \
                            password to read your credentials."
                    .to_string());
            }
            None => (self.device_key(db).await?, None),
        };

        let mut statements = vec![config_guard(&config)];
        statements.extend(row_guards(tables, &rows));
        for row in &rows {
            if let Some(plaintext) = row.open_any(&keys) {
                statements.push(row.update(&plaintext, &new_key)?);
            }
        }
        let new_keys = Keys { keys: vec![new_key.clone()], format: 1 };
        let password = new_salt.as_deref().map(|salt| (salt, &new_keys));
        statements.push(config_statement(password, hint.clone())?);
        if let Err(e) = db.run_transaction(statements).await {
            return Err(self.write_failed(db, e).await);
        }

        self.forget_dropped_password()?;
        self.forget_biometrics(db).await;
        let config = VaultConfig {
            has_password: new_salt.is_some(),
            salt: new_salt.map_or(Value::Null, |salt| bytes_to_value(&salt)),
            verifier: None,
            format: config.format,
            hint,
        };
        self.start_session(db, Some(OpenKeys { key: new_key, computer_keys }), config).await?;
        self.notify();
        Ok(())
    }

    pub(super) fn forget_dropped_password(&self) -> Result<(), String> {
        self.inner()?.password_dropped = false;
        Ok(())
    }

    // ── PEM keys ────────────────────────────────────────────────────

    /// Move PEM keys from the hostname key to the device key.
    async fn move_pem_keys(&self, db: &DbState) -> Result<(), String> {
        // Another computer with this hostname may still need the shared rows
        if is_synced(db).await {
            return Ok(());
        }
        let rows = read_rows(db, PEM_TABLES).await?;
        let old_key = Zeroizing::new(super::credential::legacy_pem_key());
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
        if matches!(self.inner()?.session, Session::Uninitialised | Session::Unsettled(_)) {
            return Err("The vault isn't open. Open Credentials to see why, then try again.".into());
        }
        let key = self.device_key(db).await?;
        encrypt_value(content, &key)
    }

    pub fn decrypt_pem(&self, encrypted: &[u8], iv: &[u8]) -> Result<String, String> {
        let stored = self.device_keys.load();
        let mut keys = vec![Zeroizing::new(super::credential::legacy_pem_key())];
        keys.extend(stored.as_ref().ok().cloned().flatten());
        keys.iter()
            .find_map(|key| decrypt_value(encrypted, iv, key))
            .ok_or_else(|| match stored {
                Err(e) => e,
                Ok(_) => "This PEM key was saved on another computer or under an older computer \
                          name, so it can't be decrypted. Import the key file again."
                    .to_string(),
            })
    }
}

// ─── Tauri commands ─────────────────────────────────────────────────

type Db<'a> = tauri::State<'a, DbState>;
type Vault<'a> = tauri::State<'a, VaultState>;

#[tauri::command]
pub async fn vault_init(db: Db<'_>, state: Vault<'_>) -> Result<VaultStatus, String> {
    state.init(&db).await
}

#[tauri::command]
pub async fn vault_replace_device_key(
    db: Db<'_>,
    state: Vault<'_>,
) -> Result<VaultStatus, String> {
    let status = state.replace_device_key(&db).await?;
    state.notify();
    Ok(status)
}

/// Clear the key from memory.
#[tauri::command]
pub async fn vault_lock(state: Vault<'_>) -> Result<(), String> {
    state.lock().await
}

#[tauri::command]
pub async fn vault_unlock(
    password: String,
    db: Db<'_>,
    state: Vault<'_>,
) -> Result<VaultStatus, String> {
    let status = state.unlock(&db, password).await?;
    state.notify();
    Ok(status)
}

/// Set, change, or (with `new_password: None`) remove the master password. With
/// one, the vault is in format 2 afterwards.
#[tauri::command]
pub async fn vault_rekey(
    current_password: Option<String>,
    new_password: Option<String>,
    hint: Option<String>,
    db: Db<'_>,
    state: Vault<'_>,
) -> Result<ChangeReport, String> {
    state.rekey(&db, current_password, new_password, hint).await
}

/// Forget what this device knows about its vault, after the user restored an older
/// one on another computer.
#[tauri::command]
pub async fn vault_accept_downgrade(db: Db<'_>, state: Vault<'_>) -> Result<(), String> {
    state.accept_downgrade(&db).await
}

#[cfg(test)]
pub(crate) mod tests {
    use super::super::credentials::new_id;
    use super::super::db::tests::{memory_database, TempDir};
    use super::*;

    #[derive(Default, Clone)]
    pub struct FakeKeyStore(Arc<Mutex<FakeKeychain>>);

    #[derive(Default)]
    struct FakeKeychain {
        key: Option<SecretKey>,
        unreadable: bool,
        /// It stops answering after this many reads
        reads_left: Option<usize>,
    }

    impl FakeKeyStore {
        pub fn make(&self) -> Key {
            *self.create().unwrap()
        }
        /// Whether the system keychain refuses to answer
        pub fn deny(&self, unreadable: bool) {
            let mut keychain = self.0.lock().unwrap();
            (keychain.unreadable, keychain.reads_left) = (unreadable, None);
        }
        pub fn deny_after(&self, reads: usize) {
            self.0.lock().unwrap().reads_left = Some(reads);
        }
        pub fn lose(&self) {
            self.0.lock().unwrap().key = None;
        }
        pub fn key(&self) -> Option<SecretKey> {
            self.0.lock().unwrap().key.clone()
        }
    }

    impl DeviceKeyStore for FakeKeyStore {
        fn load(&self) -> Result<Option<SecretKey>, String> {
            let mut keychain = self.0.lock().unwrap();
            if let Some(left) = keychain.reads_left {
                keychain.reads_left = Some(left.saturating_sub(1));
                keychain.unreadable |= left == 0;
            }
            if keychain.unreadable {
                return Err("keychain denied".into());
            }
            Ok(keychain.key.clone())
        }
        fn create(&self) -> Result<SecretKey, String> {
            let key = random_key();
            self.0.lock().unwrap().key = Some(key.clone());
            Ok(key)
        }
    }

    pub async fn database() -> DbState {
        let db = memory_database().await;
        run(
            &db,
            "INSERT INTO credentials (id, type, name, created_at, updated_at) \
             VALUES ('c', 'env_vars', 'Test', '', '')",
            vec![],
        )
        .await;
        db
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
    async fn legacy_password_vault(db: &DbState, password: &str) -> SecretKey {
        legacy_password(db, password, 7).await
    }

    async fn legacy_password(db: &DbState, password: &str, salt: u8) -> SecretKey {
        let salt = vec![salt; 32];
        run(
            db,
            "UPDATE vault_config SET has_master_password = 1, argon2_salt = ?",
            vec![bytes_to_value(&salt)],
        )
        .await;
        password_key(password.into(), salt).await.unwrap()
    }

    /// Secrets that this key opens, in either format.
    async fn open_count(db: &DbState, key: &Key) -> usize {
        let key = Zeroizing::new(*key);
        let formats = [1, 2].map(|format| Keys { keys: vec![key.clone()], format });
        let items = read_items(db, None).await.unwrap();
        let secrets = items.iter().flat_map(|item| {
            let fields = item.fields.iter().map(|field| &field.encrypted);
            let vars = item.vars.iter().map(|var| &var.encrypted);
            fields.chain(vars).chain(item.totp.iter().map(|totp| &totp.encrypted))
        });
        secrets
            .flatten()
            .filter(|secret| formats.iter().any(|keys| secret.open(keys).is_some()))
            .count()
    }

    fn decrypted(vault: &VaultState, row: &SecretRow) -> String {
        let cipher = Cipher { data: row.encrypted.clone(), iv: row.iv.clone() };
        let secret = Secret { cipher, place: Place::totp("c") };
        vault.decrypt(&secret.token()).unwrap().to_string()
    }

    async fn has_verifier(db: &DbState) -> bool {
        VaultConfig::read(db).await.unwrap().verifier.is_some()
    }

    /// A sensor that answers what the test wants.
    #[derive(Default)]
    pub struct FakeBiometrics {
        pub fingers: Mutex<Option<Vec<u8>>>,
        pub refuses: AtomicBool,
        pub key: Mutex<Option<SecretKey>>,
        /// Times that the key was read
        pub reads: std::sync::atomic::AtomicUsize,
    }

    impl Biometrics for FakeBiometrics {
        fn is_supported(&self) -> bool {
            true
        }
        fn enrolled(&self) -> Option<Vec<u8>> {
            self.fingers.lock().unwrap().clone()
        }
        fn confirm(&self, _reason: &str) -> Result<Vec<u8>, String> {
            if self.refuses.load(Ordering::Relaxed) {
                return Err("CANCELLED".into());
            }
            self.enrolled().ok_or_else(|| "no sensor".into())
        }
        fn load_key(&self) -> Result<Option<SecretKey>, String> {
            self.reads.fetch_add(1, Ordering::Relaxed);
            Ok(self.key.lock().unwrap().clone())
        }
        fn save_key(&self, key: &Key) -> Result<(), String> {
            *self.key.lock().unwrap() = Some(Zeroizing::new(*key));
            Ok(())
        }
        fn delete_key(&self) -> Result<(), String> {
            *self.key.lock().unwrap() = None;
            Ok(())
        }
    }

    /// A vault that keeps its backups in `dir`.
    pub fn vault_in(
        dir: &std::path::Path,
        store: &FakeKeyStore,
        biometrics: Arc<FakeBiometrics>,
    ) -> VaultState {
        let mut vault = VaultState::with_key_store(Box::new(store.clone()), biometrics);
        // The tests of format 2 go on while it isn't offered
        vault.allows_upgrade = true;
        vault.data_dir.set(dir.to_path_buf()).unwrap();
        vault
    }

    pub fn vault() -> (VaultState, FakeKeyStore) {
        static DIR: std::sync::LazyLock<TempDir> = std::sync::LazyLock::new(TempDir::new);
        let store = FakeKeyStore::default();
        let dir = DIR.0.join(new_id());
        (vault_in(&dir, &store, Arc::default()), store)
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
        assert_eq!(wrong.unwrap_err(), WRONG_PASSWORD);
        assert_eq!(vault.get_key().unwrap(), key);

        vault.rekey(&db, Some("one".into()), Some("two".into()), None).await.unwrap();
        assert_ne!(vault.get_key().unwrap(), key);
        assert_eq!(open_count(&db, &vault.get_key().unwrap()).await, total);

        vault.rekey(&db, Some("two".into()), None, None).await.unwrap();
        assert_eq!(Some(vault.get_key().unwrap()), store.load().unwrap());
        assert_eq!(open_count(&db, &vault.get_key().unwrap()).await, total);
        for row in read_rows(&db, VAULT_TABLES).await.unwrap() {
            assert_eq!(*row.open(&vault.get_key().unwrap()).unwrap(), b"a");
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
            "INSERT INTO pem_keys (id, alias, encrypted_data, iv, created_at) \
             VALUES ('k', 'K', ?, ?, '')",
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
            "INSERT INTO pem_keys (id, alias, encrypted_data, iv, created_at) \
             VALUES ('k', 'K', ?, ?, '')",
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
        let error = db.run_transaction(guarded(row_guards(VAULT_TABLES, &rows))).await.unwrap_err();
        assert_eq!(vault.write_failed(&db, error).await, ROWS_CHANGED);
        // The old version must not overwrite the newer one either
        db.run_transaction(vec![rows[0].update(b"older", &[9; 32]).unwrap()]).await.unwrap();

        // New row
        let rows = read_rows(&db, VAULT_TABLES).await.unwrap();
        assert_eq!(*rows[0].open(&[9; 32]).unwrap(), b"newer");
        add_secrets(&db, "b", &[9; 32]).await;
        let error = db.run_transaction(guarded(row_guards(VAULT_TABLES, &rows))).await.unwrap_err();
        assert_eq!(vault.write_failed(&db, error).await, ROWS_CHANGED);

        // Changed password
        change_salt_elsewhere(&db).await;
        let error = db.run_transaction(guarded(vec![config_guard(&VaultConfig::without_password(None))])).await.unwrap_err();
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
        assert_eq!(result.unwrap_err(), PASSWORD_CHANGED);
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
        let old = legacy_password(&db, "old", 6).await;
        add_secrets(&db, "a", &old).await;
        vault.unlock(&db, "old".into()).await.unwrap();
        assert!(has_verifier(&db).await);
        // A version without a verifier changes the password
        run(&db, "DELETE FROM credential_fields", vec![]).await;
        run(&db, "DELETE FROM credential_env_vars", vec![]).await;
        run(&db, "DELETE FROM credential_totp", vec![]).await;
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
                assert_eq!(decrypted(&vault, &row), "a");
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
            "INSERT INTO pem_keys (id, alias, encrypted_data, iv, created_at) \
             VALUES ('k', 'K', ?, ?, '')",
            vec![bytes_to_value(&data), bytes_to_value(&iv)],
        )
        .await;
        let dir = TempDir::new();
        let db = super::super::db::tests::beside_replica(db, &dir.0).await;

        let (vault, _) = vault();
        assert_eq!(vault.init(&db).await.unwrap().unreadable, 0);
        assert_eq!(open_count(&db, &hostname).await, 3);
        let row = read_rows(&db, VAULT_TABLES).await.unwrap().pop().unwrap();
        assert_eq!(decrypted(&vault, &row), "a");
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
            "INSERT INTO pem_keys (id, alias, encrypted_data, iv, created_at) \
             VALUES ('k', 'K', ?, ?, '')",
            vec![bytes_to_value(&data), bytes_to_value(&iv)],
        )
        .await;
        let (vault, _) = vault();
        assert_eq!(vault.init(&db).await.unwrap().unreadable, 0);
        assert_eq!(open_count(&db, &vault.get_key().unwrap()).await, 3);
    }
}

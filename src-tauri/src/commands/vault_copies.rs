//! Recovery copies: the vault as it was before it was changed as a whole.
//!
//! A copy holds the rows of the vault and of everything that links to it exactly
//! as they are stored, also what can't be read, with the keys of this computer that
//! they may need. It is encrypted like an export (see `vault_export`), and opens
//! with the master password that the vault had. Badami never deletes one by itself.

use super::db::Table;
use super::vault::{SecretKey, VaultState};
use super::vault_export::{decrypt_contents, encrypt_contents, Envelope};
use super::vault_rows::rows;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use libsql::Value;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use zeroize::Zeroizing;

const FORMAT: &str = "badami-vault-copy";
const VERSION: u32 = 1;
const PREFIX: &str = "vault-";
const NOT_FOUND: &str = "This copy doesn't exist any more.";

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Reason {
    Upgrade,
    /// The master password was set, changed or removed
    Password,
    Restore,
}

/// What a copy says about itself without its password
#[derive(Serialize, Deserialize, Clone)]
pub struct Label {
    pub reason: Reason,
    pub items: usize,
    pub password_hint: Option<String>,
    /// The salt that the vault has while the password of the copy is in use, as it
    /// is stored
    pub salt: Option<String>,
    /// Made while a change wasn't checked: the password of the copy may not be the one of
    /// the vault in it
    #[serde(default)]
    pub is_unopened: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CopyFile {
    format: String,
    version: u32,
    created_at: String,
    label: Label,
    #[serde(flatten)]
    envelope: Envelope,
}

#[derive(Serialize, Clone, Debug)]
pub struct CopyInfo {
    pub id: String,
    created_at: String,
    pub reason: Reason,
    pub items: usize,
    size: u64,
    password_hint: Option<String>,
    /// "current" or "older" master password. `None` when the vault has none now.
    pub opens_with: Option<&'static str>,
    pub is_unopened: bool,
}

#[derive(Clone, PartialEq)]
pub struct Copy {
    pub tables: Vec<Table>,
    /// Keys of the computer that made it
    pub computer_keys: Vec<SecretKey>,
}

// ─── Contents ───────────────────────────────────────────────────────

#[derive(Serialize, Deserialize)]
struct StoredTable {
    name: String,
    columns: Vec<String>,
    rows: Vec<Vec<StoredValue>>,
}

/// Keeps the types of SQLite apart.
#[derive(Serialize, Deserialize)]
enum StoredValue {
    N,
    I(i64),
    R(f64),
    T(String),
    B(String),
}

impl Copy {
    fn to_bytes(&self) -> Result<Zeroizing<Vec<u8>>, String> {
        let store = |value: &Value| match value {
            Value::Null => StoredValue::N,
            Value::Integer(number) => StoredValue::I(*number),
            Value::Real(number) => StoredValue::R(*number),
            Value::Text(text) => StoredValue::T(text.clone()),
            Value::Blob(blob) => StoredValue::B(STANDARD.encode(blob)),
        };
        let tables: Vec<_> = self
            .tables
            .iter()
            .map(|table| StoredTable {
                name: table.name.clone(),
                columns: table.columns.clone(),
                rows: table.rows.iter().map(|row| row.iter().map(store).collect()).collect(),
            })
            .collect();
        let keys: Vec<_> = self
            .computer_keys
            .iter()
            .map(|key| Zeroizing::new(STANDARD.encode(key.as_slice())))
            .collect();
        serde_json::to_vec(&(tables, keys)).map(Zeroizing::new).map_err(|e| e.to_string())
    }

    fn from_bytes(bytes: &[u8]) -> Option<Self> {
        let (tables, keys): (Vec<StoredTable>, Vec<Zeroizing<String>>) =
            serde_json::from_slice(bytes).ok()?;
        let load = |value| {
            Some(match value {
                StoredValue::N => Value::Null,
                StoredValue::I(number) => Value::Integer(number),
                StoredValue::R(number) => Value::Real(number),
                StoredValue::T(text) => Value::Text(text),
                StoredValue::B(blob) => Value::Blob(STANDARD.decode(blob).ok()?),
            })
        };
        let load_table = |table: StoredTable| {
            let rows = table.rows.into_iter().map(|row| {
                (row.len() == table.columns.len())
                    .then(|| row.into_iter().map(load).collect::<Option<Vec<_>>>())?
            });
            Some(Table { name: table.name, rows: rows.collect::<Option<_>>()?, columns: table.columns })
        };
        let load_key = |key: Zeroizing<String>| {
            let bytes = Zeroizing::new(STANDARD.decode(key.as_bytes()).ok()?);
            Some(Zeroizing::new(bytes.as_slice().try_into().ok()?))
        };
        Some(Self {
            tables: tables.into_iter().map(load_table).collect::<Option<_>>()?,
            computer_keys: keys.into_iter().map(load_key).collect::<Option<_>>()?,
        })
    }
}

// ─── Files ──────────────────────────────────────────────────────────

fn read_file(path: &Path) -> Result<CopyFile, String> {
    let text = std::fs::read_to_string(path).map_err(|_| NOT_FOUND)?;
    serde_json::from_str(&text)
        .ok()
        .filter(|file: &CopyFile| file.format == FORMAT && file.version == VERSION)
        .ok_or_else(|| "This copy is damaged, or from a newer version of Badami.".to_string())
}

/// The file with this id. An id is never a path to somewhere else.
fn path_of(dir: &Path, id: &str) -> Result<PathBuf, String> {
    let is_name = id.starts_with(PREFIX)
        && id.ends_with(".json")
        && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.'));
    is_name.then(|| dir.join(id)).ok_or_else(|| NOT_FOUND.to_string())
}

fn info(path: &Path, salt: Option<&str>) -> Option<CopyInfo> {
    let file = read_file(path).ok()?;
    Some(CopyInfo {
        id: path.file_name()?.to_str()?.to_string(),
        created_at: file.created_at,
        reason: file.label.reason,
        items: file.label.items,
        size: std::fs::metadata(path).ok()?.len(),
        password_hint: file.label.password_hint,
        opens_with: salt.map(|salt| match file.label.salt.as_deref() == Some(salt) {
            true => "current",
            false => "older",
        }),
        is_unopened: file.label.is_unopened,
    })
}

/// Newest first. `salt` is the one of the present vault.
pub fn list(dir: &Path, salt: Option<&str>) -> Vec<CopyInfo> {
    let files = std::fs::read_dir(dir).into_iter().flatten().flatten();
    let mut copies: Vec<_> = files.filter_map(|entry| info(&entry.path(), salt)).collect();
    copies.sort_by(|a, b| b.id.cmp(&a.id));
    copies
}

pub fn open(dir: &Path, id: &str, password: &str) -> Result<(Copy, Label), String> {
    let file = read_file(&path_of(dir, id)?)?;
    let bytes = decrypt_contents(&file.envelope, password)?;
    let copy = Copy::from_bytes(&bytes).ok_or("This copy is damaged.")?;
    Ok((copy, file.label))
}

/// Save a copy, and read it back the way a restore does. An error means that there
/// is no new file.
pub fn write(dir: &Path, copy: &Copy, label: Label, password: &str) -> Result<CopyInfo, String> {
    let failed = |e: std::io::Error| format!("Couldn't save a copy of your vault: {e}");
    let now = chrono::Utc::now();
    let file = CopyFile {
        format: FORMAT.to_string(),
        version: VERSION,
        created_at: now.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        label,
        envelope: encrypt_contents(&copy.to_bytes()?, password)?,
    };
    let text = serde_json::to_string(&file).map_err(|e| e.to_string())?;

    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    }
    builder.create(dir).map_err(failed)?;
    let id = format!("{PREFIX}{}.json", now.format("%Y%m%d-%H%M%S%6f"));
    let (path, temp) = (dir.join(&id), dir.join(format!("{id}.tmp")));
    let save = || {
        let mut file = options.open(&temp).map_err(failed)?;
        std::io::Write::write_all(&mut file, text.as_bytes()).map_err(failed)?;
        file.sync_all().map_err(failed)?;
        let saved = read_file(&temp)?;
        let bytes = decrypt_contents(&saved.envelope, password)?;
        if Copy::from_bytes(&bytes).as_ref() != Some(copy) {
            return Err("The copy of your vault wasn't saved correctly.".to_string());
        }
        std::fs::rename(&temp, &path).map_err(failed)?;
        #[cfg(unix)]
        std::fs::File::open(dir).and_then(|dir| dir.sync_all()).map_err(failed)?;
        info(&path, None).ok_or_else(|| "The copy of your vault can't be read.".to_string())
    };
    let result = save();
    if result.is_err() {
        // Not a copy yet, only what is left of the try
        let _ = std::fs::remove_file(&temp);
    }
    result
}

// ─── Old databases ──────────────────────────────────────────────────

/// Badami set a database aside when sync was turned on or off, or was damaged. It
/// still has the vault of that time.
#[derive(Serialize)]
pub struct OldCopy {
    id: String,
    created_at: String,
    size: u64,
}

const SIDECARS: [&str; 5] = ["", "-wal", "-shm", "-info", "-client_wal_index"];

/// `is_synced` protects the replica: it is only a leftover while sync is off.
fn is_old_database(name: &str, is_synced: bool) -> bool {
    (name == "badami_sync.db" && !is_synced) || ["badami.db.bak-", "badami_sync.db.bak-"].iter().any(|prefix| {
        name.strip_prefix(prefix).is_some_and(|stamp| {
            !stamp.is_empty() && stamp.chars().all(|c| c.is_ascii_digit() || c == '-')
        })
    })
}

/// Whether it has items. One that can't be read may have some.
fn has_vault(path: &Path) -> bool {
    let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY;
    rusqlite::Connection::open_with_flags(path, flags)
        .and_then(|db| db.query_row("SELECT EXISTS (SELECT 1 FROM credentials)", [], |r| r.get(0)))
        .unwrap_or(true)
}

pub fn old_databases(dir: &Path, is_synced: bool) -> Vec<OldCopy> {
    let files = std::fs::read_dir(dir).into_iter().flatten().flatten();
    let mut copies: Vec<OldCopy> = files
        .filter_map(|entry| {
            let id = entry.file_name().into_string().ok()?;
            if !is_old_database(&id, is_synced) || !has_vault(&entry.path()) {
                return None;
            }
            let file = entry.metadata().ok()?;
            let time: chrono::DateTime<chrono::Utc> = file.modified().ok()?.into();
            Some(OldCopy { id, created_at: time.to_rfc3339(), size: file.len() })
        })
        .collect();
    copies.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    copies
}

pub fn delete_old_databases(
    dir: &Path,
    ids: &[String],
    is_synced: bool,
) -> Result<(), String> {
    for id in ids.iter().filter(|id| is_old_database(id, is_synced)) {
        for suffix in SIDECARS {
            match std::fs::remove_file(dir.join(format!("{id}{suffix}"))) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                    return Err(format!("Couldn't delete {id}: {e}"));
                }
                _ => {}
            }
        }
    }
    Ok(())
}

// ─── Tauri commands ─────────────────────────────────────────────────

impl VaultState {
    pub(super) fn copies_dir(&self) -> Result<PathBuf, String> {
        Ok(self.data_dir()?.join("vault-backups"))
    }
}

pub fn salt_text(tables: &[Table]) -> Option<String> {
    let row = rows(tables, "vault_config").next()?;
    row.text("argon2_salt").filter(|_| row.integer("has_master_password") == Some(1))
}

#[tauri::command]
pub async fn vault_backups(
    db: tauri::State<'_, super::db::DbState>,
    state: tauri::State<'_, VaultState>,
) -> Result<Vec<CopyInfo>, String> {
    let salt = salt_text(&db.snapshot(&[("vault_config", "")], None).await?);
    Ok(list(&state.copies_dir()?, salt.as_deref()))
}

#[tauri::command]
pub async fn vault_backup_delete(
    id: String,
    db: tauri::State<'_, super::db::DbState>,
    state: tauri::State<'_, VaultState>,
) -> Result<(), String> {
    delete(&db, &state, &id).await
}

pub async fn delete(db: &super::db::DbState, state: &VaultState, id: &str) -> Result<(), String> {
    let _guard = state.writes.lock().await;
    if state.unchecked_copies(db).await?.iter().any(|copy| copy == id) {
        return Err("The last change of the vault isn't checked yet, and may need this copy.".into());
    }
    std::fs::remove_file(path_of(&state.copies_dir()?, id)?)
        .map_err(|e| format!("Couldn't delete the copy: {e}"))
}

#[tauri::command]
pub async fn vault_old_copies(
    db: tauri::State<'_, super::db::DbState>,
    state: tauri::State<'_, VaultState>,
) -> Result<Vec<OldCopy>, String> {
    Ok(old_databases(state.data_dir()?, db.is_sync_set_up()))
}

#[tauri::command]
pub async fn vault_old_copies_delete(
    ids: Vec<String>,
    db: tauri::State<'_, super::db::DbState>,
    state: tauri::State<'_, VaultState>,
) -> Result<(), String> {
    // Sync can't be turned on or off in between
    let _sync = db.sync_lock.lock().await;
    delete_old_databases(state.data_dir()?, &ids, db.is_sync_set_up())
}

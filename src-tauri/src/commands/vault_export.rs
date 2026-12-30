//! Exported files, and the encryption that recovery copies share with them.
//!
//! A file is JSON:
//! ```json
//! { "format": "badami-vault", "version": 1, "exportedAt": "2026-01-31T12:00:00.000Z",
//!   "encrypted": true,
//!   "kdf": { "algorithm": "argon2id", "version": 19, "memoryKiB": 65536, "passes": 3,
//!            "parallelism": 1, "salt": "<base64>" },
//!   "cipher": { "algorithm": "AES-256-GCM", "iv": "<base64, 12 bytes>" },
//!   "data": "<base64, with the 16 byte tag at the end>" }
//! ```
//! The key is the 32 byte Argon2id hash of the password as UTF-8. `data` holds
//! `{ "items": [...], "unreadable": [{ "id", "name" }] }`. A file without a
//! password has `"encrypted": false` and those two lists at the top instead.
//! The items look like what `credential_save` takes.

use super::credentials::{CredentialInput, EnvVarInput, FieldInput};
use super::db::DbState;
use super::vault::{
    argon2_key, decrypt_bytes, encrypt_bytes, VaultState, PASSWORD_MEMORY_KIB, PASSWORD_PASSES,
    WRONG_PASSWORD,
};
use super::vault_rows::{read_items, Keys, Secret, StoredItem};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

const FORMAT: &str = "badami-vault";
const VERSION: u32 = 1;
const PASSWORD_NEEDED: &str = "PASSWORD_NEEDED";
const DAMAGED: &str = "This file is damaged or incomplete.";

#[derive(Serialize, Deserialize, Default)]
pub struct Contents {
    pub items: Vec<CredentialInput>,
    /// Items that couldn't be read completely, so something of them is missing
    #[serde(default)]
    pub unreadable: Vec<Unreadable>,
}

#[derive(Serialize, Deserialize)]
pub struct Unreadable {
    pub id: String,
    pub name: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VaultFile {
    format: String,
    version: u32,
    exported_at: String,
    encrypted: bool,
    #[serde(flatten)]
    envelope: Option<Envelope>,
    #[serde(flatten)]
    contents: Option<Contents>,
}

/// Something encrypted with a password.
#[derive(Serialize, Deserialize)]
pub struct Envelope {
    kdf: Kdf,
    cipher: CipherInfo,
    data: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Kdf {
    algorithm: String,
    version: u32,
    #[serde(rename = "memoryKiB")]
    memory_kib: u32,
    passes: u32,
    parallelism: u32,
    salt: String,
}

#[derive(Serialize, Deserialize)]
struct CipherInfo {
    algorithm: String,
    iv: String,
}

/// An item as the file holds it, and whether something couldn't be read. A damaged
/// one is left out, because parts of it may be from somewhere else.
fn to_input(item: &StoredItem, keys: &Keys) -> (Option<CredentialInput>, bool) {
    let Some(meta) = item.read(keys) else { return (None, true) };
    let mut input = CredentialInput::unchanged(item, &meta);
    let mut is_incomplete = false;
    let mut open = |secret: &Option<Secret>| {
        let value = secret.as_ref().and_then(|secret| secret.open(keys));
        is_incomplete |= value.is_none();
        value
    };
    input.created_at = Some(item.created_at.clone());
    input.deleted_at = item.deleted_at.clone();
    for var in &item.vars {
        if let Some(value) = open(&var.encrypted) {
            input.env_vars.push(EnvVarInput { id: None, key: var.key.clone(), value: Some(value) });
        }
    }
    if let Some(totp) = &item.totp {
        let totp = totp.input(keys);
        is_incomplete |= totp.is_none();
        input.totp = totp.map(Some);
    }
    for field in &item.fields {
        match field.value(keys) {
            Some(value) => input.fields.push(FieldInput {
                key: field.key.clone(),
                label: field.label.clone(),
                sensitive: field.sensitive,
                value: Some(value),
            }),
            None => is_incomplete = true,
        }
    }
    (Some(input), is_incomplete)
}

async fn collect(
    db: &DbState,
    keys: &Keys,
    is_wanted: impl Fn(&StoredItem) -> bool,
) -> Result<Contents, String> {
    let mut contents = Contents::default();
    for item in read_items(db, None).await?.iter().filter(|item| is_wanted(item)) {
        let (input, is_incomplete) = to_input(item, keys);
        if is_incomplete {
            let name = item.trusted_meta(keys).unwrap_or_default().name;
            contents.unreadable.push(Unreadable { id: item.id.clone(), name });
        }
        contents.items.extend(input);
    }
    Ok(contents)
}

fn to_text(file: &VaultFile) -> Result<String, String> {
    serde_json::to_string_pretty(file).map_err(|e| e.to_string())
}

fn new_file() -> VaultFile {
    VaultFile {
        format: FORMAT.to_string(),
        version: VERSION,
        exported_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        encrypted: false,
        envelope: None,
        contents: None,
    }
}

pub fn encrypt_contents(contents: &[u8], password: &str) -> Result<Envelope, String> {
    let mut salt = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut salt);
    let key = argon2_key(password.as_bytes(), &salt, PASSWORD_MEMORY_KIB, PASSWORD_PASSES)?;
    let (data, iv) = encrypt_bytes(contents, &key, b"")?;
    Ok(Envelope {
        kdf: Kdf {
            algorithm: "argon2id".to_string(),
            version: 19,
            memory_kib: PASSWORD_MEMORY_KIB,
            passes: PASSWORD_PASSES,
            parallelism: 1,
            salt: STANDARD.encode(salt),
        },
        cipher: CipherInfo { algorithm: "AES-256-GCM".to_string(), iv: STANDARD.encode(iv) },
        data: STANDARD.encode(data),
    })
}

/// `WRONG_PASSWORD` when it doesn't open.
pub fn decrypt_contents(
    envelope: &Envelope,
    password: &str,
) -> Result<Zeroizing<Vec<u8>>, String> {
    let Envelope { kdf, cipher, data } = envelope;
    // Costs from the file must not be able to use up the memory
    let is_known = kdf.algorithm == "argon2id"
        && kdf.version == 19
        && kdf.parallelism == 1
        && (8..=1 << 20).contains(&kdf.memory_kib)
        && (1..=20).contains(&kdf.passes)
        && cipher.algorithm == "AES-256-GCM";
    if !is_known {
        return Err("This file is encrypted in a way that Badami doesn't know.".to_string());
    }
    let decode = |text: &str| STANDARD.decode(text).map_err(|_| DAMAGED.to_string());
    let (salt, iv, data) = (decode(&kdf.salt)?, decode(&cipher.iv)?, decode(data)?);
    let key = argon2_key(password.as_bytes(), &salt, kdf.memory_kib, kdf.passes)?;
    decrypt_bytes(&data, &iv, &key, b"").ok_or_else(|| WRONG_PASSWORD.to_string())
}

/// Read a vault file. `PASSWORD_NEEDED` or `WRONG_PASSWORD` when it is encrypted.
fn read_file(text: &str, password: Option<Zeroizing<String>>) -> Result<Contents, String> {
    let file: VaultFile = serde_json::from_str(text.trim_start_matches('\u{feff}'))
        .ok()
        .filter(|file: &VaultFile| file.format == FORMAT)
        .ok_or("This isn't a file that Badami exported.")?;
    if file.version > VERSION {
        return Err("This file comes from a newer version of Badami. Update first.".to_string());
    }
    if !file.encrypted {
        return file.contents.ok_or_else(|| DAMAGED.to_string());
    }
    let envelope = file.envelope.ok_or(DAMAGED)?;
    let password = password.filter(|password| !password.is_empty()).ok_or(PASSWORD_NEEDED)?;
    let json = decrypt_contents(&envelope, &password)?;
    serde_json::from_slice(&json).map_err(|_| DAMAGED.to_string())
}

// ─── Tauri commands ─────────────────────────────────────────────────

pub(super) async fn export(
    db: &DbState,
    vault: &VaultState,
    password: Option<Zeroizing<String>>,
    master_password: Option<String>,
    ids: Option<Vec<String>>,
) -> Result<String, String> {
    if password.as_ref().is_some_and(|password| password.is_empty()) {
        return Err("Enter a password for the file.".to_string());
    }
    let keys = vault.keys(db).await?;
    vault.check_password(db, master_password).await?;
    vault.note_activity();
    let contents = collect(db, &keys, |item| match &ids {
        Some(ids) => ids.contains(&item.id),
        None => item.deleted_at.is_none(),
    })
    .await?;
    let Some(password) = password else {
        return to_text(&VaultFile { contents: Some(contents), ..new_file() });
    };
    let json = Zeroizing::new(serde_json::to_vec(&contents).map_err(|e| e.to_string())?);
    let envelope = tokio::task::spawn_blocking(move || encrypt_contents(&json, &password))
        .await
        .map_err(|e| e.to_string())??;
    to_text(&VaultFile { encrypted: true, envelope: Some(envelope), ..new_file() })
}

/// All items as the text of a file. Without a password, the file holds every
/// secret in plain text. `ids` is null for everything outside the trash.
#[tauri::command]
pub async fn vault_export(
    password: Option<String>,
    master_password: Option<String>,
    ids: Option<Vec<String>>,
    db: tauri::State<'_, DbState>,
    state: tauri::State<'_, VaultState>,
) -> Result<String, String> {
    export(&db, &state, password.map(Zeroizing::new), master_password, ids).await
}

/// The items of an exported file, for `credential_import`.
#[tauri::command]
pub async fn vault_read_export(text: String, password: Option<String>) -> Result<Contents, String> {
    tokio::task::spawn_blocking(move || {
        read_file(&Zeroizing::new(text), password.map(Zeroizing::new))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    pub fn read(text: &str, password: Option<&str>) -> Result<Contents, String> {
        read_file(text, password.map(|password| Zeroizing::new(password.to_string())))
    }
}

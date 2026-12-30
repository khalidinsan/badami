use super::db::DbState;
use super::vault::VaultState;
use keyring::Entry;

const SERVICE_NAME: &str = "Badami";

/// The only way to the system keychain. It holds the user's real secrets, so a test
/// that gets here stops. An error could go unnoticed.
pub fn keychain_entry(service: &str, account: &str) -> keyring::Result<Entry> {
    if cfg!(test) {
        panic!("a test wants the system keychain");
    }
    Entry::new(service, account)
}

fn credential_key(server_id: &str) -> String {
    format!("server-{}", server_id)
}

fn passphrase_key(server_id: &str) -> String {
    format!("server-passphrase-{}", server_id)
}

#[tauri::command]
pub fn save_server_password(server_id: String, password: String) -> Result<(), String> {
    let entry = keychain_entry(SERVICE_NAME, &credential_key(&server_id))
        .map_err(|e| format!("Keychain error: {}", e))?;
    entry
        .set_password(&password)
        .map_err(|e| format!("Failed to save password: {}", e))
}

#[tauri::command]
pub fn get_server_password(server_id: String) -> Result<String, String> {
    let entry = keychain_entry(SERVICE_NAME, &credential_key(&server_id))
        .map_err(|e| format!("Keychain error: {}", e))?;
    entry
        .get_password()
        .map_err(|e| format!("Failed to get password: {}", e))
}

#[tauri::command]
pub fn delete_server_password(server_id: String) -> Result<(), String> {
    let entry = keychain_entry(SERVICE_NAME, &credential_key(&server_id))
        .map_err(|e| format!("Keychain error: {}", e))?;
    match entry.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()), // already gone
        Err(e) => Err(format!("Failed to delete password: {}", e)),
    }
}

#[tauri::command]
pub fn save_server_passphrase(server_id: String, passphrase: String) -> Result<(), String> {
    let entry = keychain_entry(SERVICE_NAME, &passphrase_key(&server_id))
        .map_err(|e| format!("Keychain error: {}", e))?;
    entry
        .set_password(&passphrase)
        .map_err(|e| format!("Failed to save passphrase: {}", e))
}

#[tauri::command]
pub fn get_server_passphrase(server_id: String) -> Result<String, String> {
    let entry = keychain_entry(SERVICE_NAME, &passphrase_key(&server_id))
        .map_err(|e| format!("Keychain error: {}", e))?;
    entry
        .get_password()
        .map_err(|e| format!("Failed to get passphrase: {}", e))
}

#[tauri::command]
pub fn delete_server_passphrase(server_id: String) -> Result<(), String> {
    let entry = keychain_entry(SERVICE_NAME, &passphrase_key(&server_id))
        .map_err(|e| format!("Keychain error: {}", e))?;
    match entry.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Failed to delete passphrase: {}", e)),
    }
}

// ─── DB Connection Passwords ─────────────────────────────────────────

fn db_credential_key(connection_id: &str) -> String {
    format!("db-{}", connection_id)
}

#[tauri::command]
pub fn save_db_password(connection_id: String, password: String) -> Result<(), String> {
    let entry = keychain_entry(SERVICE_NAME, &db_credential_key(&connection_id))
        .map_err(|e| format!("Keychain error: {}", e))?;
    entry
        .set_password(&password)
        .map_err(|e| format!("Failed to save DB password: {}", e))
}

#[tauri::command]
pub fn get_db_password(connection_id: String) -> Result<String, String> {
    let entry = keychain_entry(SERVICE_NAME, &db_credential_key(&connection_id))
        .map_err(|e| format!("Keychain error: {}", e))?;
    entry
        .get_password()
        .map_err(|e| format!("Failed to get DB password: {}", e))
}

#[tauri::command]
pub fn delete_db_password(connection_id: String) -> Result<(), String> {
    let entry = keychain_entry(SERVICE_NAME, &db_credential_key(&connection_id))
        .map_err(|e| format!("Keychain error: {}", e))?;
    match entry.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Failed to delete DB password: {}", e)),
    }
}

// ─── PEM Encryption ──────────────────────────────────────────────────

/// The key that saved PEM keys had before the device key. It changes with the
/// hostname, so it only serves to read old rows.
pub fn legacy_pem_key() -> [u8; 32] {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    SERVICE_NAME.hash(&mut hasher);
    if let Ok(name) = hostname::get() {
        name.to_string_lossy().to_string().hash(&mut hasher);
    }
    let h1 = hasher.finish();
    let mut hasher2 = DefaultHasher::new();
    h1.hash(&mut hasher2);
    "badami-pem-encryption-key-v1".hash(&mut hasher2);
    let h2 = hasher2.finish();

    let mut key = [0u8; 32];
    key[..8].copy_from_slice(&h1.to_le_bytes());
    key[8..16].copy_from_slice(&h2.to_le_bytes());
    key[16..24].copy_from_slice(&h1.to_be_bytes());
    key[24..32].copy_from_slice(&h2.to_be_bytes());
    key
}

#[tauri::command]
pub async fn encrypt_pem_key(
    pem_content: String,
    db: tauri::State<'_, DbState>,
    state: tauri::State<'_, VaultState>,
) -> Result<(Vec<u8>, Vec<u8>), String> {
    state.encrypt_pem(&db, &pem_content).await
}

#[tauri::command]
pub async fn decrypt_pem_key(
    encrypted_data: Vec<u8>,
    iv: Vec<u8>,
    state: tauri::State<'_, VaultState>,
) -> Result<String, String> {
    state.decrypt_pem(&encrypted_data, &iv)
}

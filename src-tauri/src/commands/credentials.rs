use super::db::DbState;
use super::vault::{bytes_to_value, encrypt_value, query, timestamp, VaultState};
use libsql::Value;
use serde::Deserialize;
use tauri::Emitter;

#[derive(Deserialize)]
pub struct CredentialInput {
    /// `None` adds a credential
    id: Option<String>,
    project_id: Option<String>,
    r#type: String,
    name: String,
    username: Option<String>,
    url: Option<String>,
    service_name: Option<String>,
    environment: String,
    tags: Vec<String>,
    expires_at: Option<String>,
    notes: Option<String>,
    /// Stored fields that are not listed stay as they are
    fields: Vec<FieldInput>,
    env_vars: Vec<EnvVarInput>,
    /// Ids of the variables to delete
    removed_env_vars: Vec<String>,
}

#[derive(Deserialize)]
struct FieldInput {
    key: String,
    label: String,
    sensitive: bool,
    /// `None` keeps the stored value
    value: Option<String>,
}

#[derive(Deserialize)]
struct EnvVarInput {
    /// `None` adds a variable
    id: Option<String>,
    key: String,
    /// `None` keeps the stored value
    value: Option<String>,
}

fn new_id() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 16];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    // UUID version 4, like the ids made by the frontend
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    [&hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..]].join("-")
}

fn text(value: String) -> Value {
    Value::Text(value)
}

fn optional(value: Option<String>) -> Value {
    value.map_or(Value::Null, Value::Text)
}

async fn save(db: &DbState, vault: &VaultState, input: CredentialInput) -> Result<String, String> {
    let _guard = vault.writes.lock().await;
    let (key, guard) = vault.write_session()?;
    let mut statements = vec![guard];
    let tags = if input.tags.is_empty() {
        Value::Null
    } else {
        text(serde_json::json!(input.tags).to_string())
    };
    let row = vec![
        optional(input.project_id),
        text(input.r#type),
        text(input.name),
        optional(input.username),
        optional(input.url),
        optional(input.service_name),
        text(input.environment),
        tags,
        optional(input.expires_at),
        optional(input.notes),
        timestamp(),
    ];
    let is_new = input.id.is_none();
    let id = input.id.unwrap_or_else(new_id);
    let mut params = row;
    params.push(text(id.clone()));

    if is_new {
        statements.push((
            "INSERT INTO credentials (project_id, type, name, username, url, service_name, \
               environment, tags, expires_at, notes, updated_at, id, created_at, has_totp, \
               sort_order) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?11, 0, \
               (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM credentials WHERE project_id IS ?1))"
                .to_string(),
            params,
        ));
    } else {
        let exists = query(db, "SELECT 1 FROM credentials WHERE id = ?", vec![text(id.clone())]);
        if exists.await?.is_empty() {
            return Err("This credential was deleted in the meantime.".to_string());
        }
        statements.push((
            "UPDATE credentials SET project_id = ?1, type = ?2, name = ?3, username = ?4, \
               url = ?5, service_name = ?6, environment = ?7, tags = ?8, expires_at = ?9, \
               notes = ?10, updated_at = ?11 \
             WHERE id = ?12"
                .to_string(),
            params,
        ));
    }

    for (order, field) in input.fields.into_iter().enumerate() {
        let Some(value) = field.value else {
            statements.push((
                "UPDATE credential_fields SET field_order = ? \
                 WHERE credential_id = ? AND field_key = ?"
                    .to_string(),
                vec![Value::Integer(order as i64), text(id.clone()), text(field.key)],
            ));
            continue;
        };
        statements.push((
            "DELETE FROM credential_fields WHERE credential_id = ? AND field_key = ?".to_string(),
            vec![text(id.clone()), text(field.key.clone())],
        ));
        if value.is_empty() && !field.sensitive {
            continue;
        }
        let (encrypted, iv, plain) = if field.sensitive {
            let (encrypted, iv) = encrypt_value(&value, &key)?;
            (bytes_to_value(&encrypted), bytes_to_value(&iv), Value::Null)
        } else {
            (Value::Null, Value::Null, text(value))
        };
        statements.push((
            "INSERT INTO credential_fields (id, credential_id, field_key, field_label, \
               encrypted_value, iv, plain_value, is_sensitive, field_order) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
                .to_string(),
            vec![
                text(new_id()),
                text(id.clone()),
                text(field.key),
                text(field.label),
                encrypted,
                iv,
                plain,
                Value::Integer(field.sensitive.into()),
                Value::Integer(order as i64),
            ],
        ));
    }

    for removed in input.removed_env_vars {
        statements.push((
            "DELETE FROM credential_env_vars WHERE id = ? AND credential_id = ?".to_string(),
            vec![text(removed), text(id.clone())],
        ));
    }
    for (order, var) in input.env_vars.into_iter().enumerate() {
        let order = Value::Integer(order as i64);
        let encrypted = var.value.map(|value| encrypt_value(&value, &key)).transpose()?;
        match (var.id, encrypted) {
            (Some(var_id), None) => statements.push((
                "UPDATE credential_env_vars SET var_key = ?, var_order = ? \
                 WHERE id = ? AND credential_id = ?"
                    .to_string(),
                vec![text(var.key), order, text(var_id), text(id.clone())],
            )),
            (var_id, Some((encrypted, iv))) => statements.push((
                "INSERT INTO credential_env_vars \
                   (id, credential_id, var_key, encrypted_value, iv, var_order) \
                 VALUES (?, ?, ?, ?, ?, ?) \
                 ON CONFLICT (id) DO UPDATE SET var_key = excluded.var_key, \
                   encrypted_value = excluded.encrypted_value, iv = excluded.iv, \
                   var_order = excluded.var_order"
                    .to_string(),
                vec![
                    text(var_id.unwrap_or_else(new_id)),
                    text(id.clone()),
                    text(var.key),
                    bytes_to_value(&encrypted),
                    bytes_to_value(&iv),
                    order,
                ],
            )),
            (None, None) => return Err(format!("{} has no value.", var.key)),
        }
    }

    match db.run_transaction(statements).await {
        Ok(_) => Ok(id),
        Err(e) => Err(vault.write_failed(db, e).await),
    }
}

/// Add or update a credential with its secrets, all or nothing. Returns its id.
#[tauri::command]
pub async fn credential_save(
    credential: CredentialInput,
    db: tauri::State<'_, DbState>,
    state: tauri::State<'_, VaultState>,
) -> Result<String, String> {
    save(&db, &state, credential).await
}

/// Decrypt a single field value.
#[tauri::command]
pub fn credential_decrypt_field(
    encrypted_value: Vec<u8>,
    iv: Vec<u8>,
    state: tauri::State<'_, VaultState>,
) -> Result<String, String> {
    state.decrypt(&encrypted_value, &iv)
}

/// Copy a plain (non-encrypted) value to clipboard with auto-clear.
#[tauri::command]
pub async fn credential_copy_plain_to_clipboard(
    value: String,
    app: tauri::AppHandle,
) -> Result<(), String> {
    let mut clipboard =
        arboard::Clipboard::new().map_err(|e| format!("Clipboard error: {e}"))?;
    clipboard
        .set_text(value.clone())
        .map_err(|e| format!("Clipboard set error: {e}"))?;

    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(30)).await;
        if let Ok(mut cb) = arboard::Clipboard::new() {
            let current = cb.get_text().unwrap_or_default();
            if current == value {
                let _ = cb.set_text(String::new());
            }
        }
        let _ = app.emit("clipboard-cleared", ());
    });

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::vault::{tests::{database, run, vault}, value_to_bytes};
    use super::*;

    fn input(id: Option<&str>, fields: serde_json::Value, vars: serde_json::Value) -> CredentialInput {
        serde_json::from_value(serde_json::json!({
            "id": id, "type": "database", "name": "DB", "environment": "none", "tags": [],
            "fields": fields, "env_vars": vars, "removed_env_vars": [],
        }))
        .unwrap()
    }

    async fn password(db: &DbState, vault: &VaultState, id: &str) -> Option<String> {
        let sql = "SELECT encrypted_value, iv FROM credential_fields \
                   WHERE credential_id = ? AND field_key = 'password'";
        let [value, iv] = query(db, sql, vec![text(id.into())]).await.unwrap().pop()?.try_into().ok()?;
        vault.decrypt(&value_to_bytes(value), &value_to_bytes(iv)).ok()
    }

    #[tokio::test]
    async fn save_keeps_secrets_that_were_not_sent() {
        let db = database().await;
        let (vault, _) = vault();
        vault.init(&db).await.unwrap();
        let fields = serde_json::json!([
            { "key": "host", "label": "Host", "sensitive": false, "value": "a" },
            { "key": "password", "label": "Password", "sensitive": true, "value": "secret" },
        ]);
        let vars = serde_json::json!([{ "id": null, "key": "A", "value": "1" }]);
        let id = save(&db, &vault, input(None, fields, vars)).await.unwrap();

        let fields = serde_json::json!([
            { "key": "host", "label": "Host", "sensitive": false, "value": "b" },
            { "key": "password", "label": "Password", "sensitive": true, "value": null },
        ]);
        save(&db, &vault, input(Some(&id), fields, serde_json::json!([]))).await.unwrap();
        assert_eq!(password(&db, &vault, &id).await.as_deref(), Some("secret"));
        let vars = query(&db, "SELECT id FROM credential_env_vars", vec![]).await.unwrap();
        assert_eq!(vars.len(), 1);
    }

    #[tokio::test]
    async fn failed_save_changes_nothing() {
        let db = database().await;
        let (vault, _) = vault();
        vault.init(&db).await.unwrap();
        let secret = |value: &str| {
            serde_json::json!([
                { "key": "password", "label": "Password", "sensitive": true, "value": value },
            ])
        };
        let id = save(&db, &vault, input(None, secret("old"), serde_json::json!([]))).await.unwrap();
        // Variables are written after the fields
        db.run_transaction(vec![(
            "CREATE TRIGGER fail BEFORE INSERT ON credential_env_vars \
             BEGIN SELECT RAISE(ABORT, 'disk full'); END"
                .to_string(),
            vec![],
        )])
        .await
        .unwrap();

        let vars = serde_json::json!([{ "id": null, "key": "A", "value": "1" }]);
        assert!(save(&db, &vault, input(Some(&id), secret("new"), vars)).await.is_err());
        assert_eq!(password(&db, &vault, &id).await.as_deref(), Some("old"));
    }

    #[tokio::test]
    async fn save_stops_when_another_device_changed_the_password() {
        let db = database().await;
        let (vault, _) = vault();
        vault.init(&db).await.unwrap();
        run(
            &db,
            "UPDATE vault_config SET has_master_password = 1, argon2_salt = '[8]', \
             verifier = '[1]', verifier_iv = '[1]', verifier_salt = '[8]'",
            vec![],
        )
        .await;
        let empty = serde_json::json!([]);
        let error = save(&db, &vault, input(None, empty.clone(), empty)).await.unwrap_err();
        assert!(error.contains("changed on another device"), "{error}");
        let saved = query(&db, "SELECT id FROM credentials WHERE name = 'DB'", vec![]).await;
        assert!(saved.unwrap().is_empty());
        assert!(vault.get_key().is_err());
    }
}

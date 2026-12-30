// Copied from commit f50a97e (Badami 1.20.0) without its Tauri commands and tests.
// It stands for a computer that wasn't updated yet. Don't change it.
#![allow(dead_code)]

use super::db::DbState;
use super::vault_1_20::{bytes_to_value, encrypt_value, query, timestamp, VaultState};
use libsql::Value;
use serde::Deserialize;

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

pub async fn save(db: &DbState, vault: &VaultState, input: CredentialInput) -> Result<String, String> {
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


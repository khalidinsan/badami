//! Saving, trash and history of the items in the vault.

use super::db::DbState;
use super::totp::TotpInput;
use super::vault::{
    query, text_or_null as optional, timestamp, Statement, VaultState, NOT_MIGRATED,
};
use super::vault_items::ItemUrl;
use super::vault_rows::{
    guards, insert_rows, items, read_items, read_tables, text as read_text, update_rows, Keys, Meta,
    Parts, Place, Secret, StoredItem, DAMAGED, FIELD, META_COLUMNS, TOTP, VAR,
};
use libsql::Value;
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::HashMap;
use zeroize::Zeroizing;

/// Old values that are kept for each field
pub const HISTORY_LIMIT: i64 = 10;
const TRASH_DAYS: i64 = 30;
/// Time between two starts that counts as a wrong clock, for emptying the trash
const CLOCK_JUMP: i64 = 7 * 24 * 60 * 60;
/// Device setting with the time of the last start
const LAST_START: &str = "vault_last_start";

const DELETED: &str = "This credential was deleted in the meantime.";

/// An item to save. Exported files hold a list of these too.
#[derive(Serialize, Deserialize, Clone)]
pub struct CredentialInput {
    /// `None` adds a credential
    pub id: Option<String>,
    pub project_id: Option<String>,
    pub r#type: String,
    pub name: String,
    pub username: Option<String>,
    pub url: Option<String>,
    /// `None` keeps the stored list, except for the website that `url` changes
    pub urls: Option<Vec<ItemUrl>>,
    pub service_name: Option<String>,
    #[serde(default = "no_environment")]
    pub environment: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub expires_at: Option<String>,
    pub notes: Option<String>,
    pub favorite: Option<bool>,
    /// Stored fields that are not listed stay as they are
    #[serde(default)]
    pub fields: Vec<FieldInput>,
    #[serde(default)]
    pub env_vars: Vec<EnvVarInput>,
    /// Ids of the variables to delete
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub removed_env_vars: Vec<String>,
    /// Left out keeps the TOTP secret, null removes it
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    pub totp: Option<Option<TotpInput>>,
    /// Only for an import
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
    /// Only for an import. Set when the item was in the trash.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_at: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct FieldInput {
    pub key: String,
    pub label: String,
    pub sensitive: bool,
    /// `None` keeps the stored value
    pub value: Option<Zeroizing<String>>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct EnvVarInput {
    /// `None` adds a variable
    pub id: Option<String>,
    pub key: String,
    /// `None` keeps the stored value
    pub value: Option<Zeroizing<String>>,
}

fn no_environment() -> String {
    "none".to_string()
}

/// Tell a null from a value that was left out.
fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<Option<T>>, D::Error> {
    Option::deserialize(deserializer).map(Some)
}

impl CredentialInput {
    /// An input that changes nothing about a stored item.
    pub fn unchanged(item: &StoredItem, meta: &Meta) -> Self {
        Self {
            id: Some(item.id.clone()),
            project_id: item.project_id.clone(),
            r#type: item.r#type.clone(),
            name: meta.name.clone(),
            username: meta.username.clone(),
            url: meta.url.clone(),
            urls: Some(meta.urls.clone()),
            service_name: meta.service_name.clone(),
            environment: item.environment.clone().unwrap_or_else(no_environment),
            tags: meta.tag_list(),
            expires_at: item.expires_at.clone(),
            notes: meta.notes.clone(),
            favorite: Some(item.favorite),
            fields: Vec::new(),
            env_vars: Vec::new(),
            removed_env_vars: Vec::new(),
            totp: None,
            created_at: None,
            deleted_at: None,
        }
    }

    fn apply_to(&self, meta: &mut Meta) {
        meta.name = self.name.clone();
        meta.username = self.username.clone();
        meta.service_name = self.service_name.clone();
        meta.notes = self.notes.clone();
        meta.set_tags(&self.tags);
        match &self.urls {
            Some(urls) if !urls.is_empty() => meta.set_urls(urls.clone()),
            Some(_) => meta.set_urls(self.url.iter().cloned().map(ItemUrl::new).collect()),
            None => meta.set_url(self.url.clone()),
        }
    }
}

pub fn new_id() -> String {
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

// ─── Writing ────────────────────────────────────────────────────────

const CREDENTIAL_COLUMNS: [&str; 11] = [
    "id", "project_id", "type", "environment", "expires_at", "has_totp", "sort_order", "favorite",
    "deleted_at", "created_at", "updated_at",
];
const FIELD_COLUMNS: [&str; 9] = [
    "id", "credential_id", "field_key", "field_label", "encrypted_value", "iv", "plain_value",
    "is_sensitive", "field_order",
];
const VAR_COLUMNS: [&str; 6] =
    ["id", "credential_id", "var_key", "encrypted_value", "iv", "var_order"];
const TOTP_COLUMNS: [&str; 7] = [
    "id", "credential_id", "encrypted_secret", "iv", "digits", "period_seconds", "algorithm",
];

/// Rows of new items, put together so that an import needs few statements.
#[derive(Default)]
pub struct NewRows {
    credentials: Vec<Vec<Value>>,
    fields: Vec<Vec<Value>>,
    vars: Vec<Vec<Value>>,
    totp: Vec<Vec<Value>>,
}

impl NewRows {
    pub fn into_statements(self) -> Vec<Statement> {
        let columns = [&META_COLUMNS[..], &CREDENTIAL_COLUMNS[..]].concat();
        let mut statements = insert_rows("credentials", &columns, self.credentials, "");
        statements.extend(insert_rows("credential_fields", &FIELD_COLUMNS, self.fields, ""));
        statements.extend(insert_rows("credential_env_vars", &VAR_COLUMNS, self.vars, ""));
        statements.extend(insert_rows("credential_totp", &TOTP_COLUMNS, self.totp, ""));
        statements
    }

    /// Add a new item. Values that are not there are left out.
    pub fn add(
        &mut self,
        keys: &Keys,
        id: &str,
        input: &CredentialInput,
        sort_order: i64,
    ) -> Result<(), String> {
        let mut meta = Meta::default();
        input.apply_to(&mut meta);
        let totp = input.totp.as_ref().and_then(Option::as_ref);
        let mut parts = Parts::default();
        for (order, field) in input.fields.iter().enumerate() {
            let Some(value) = &field.value else { continue };
            if let Some(row) = field_row(keys, id, field, value, order)? {
                parts.add_values(FIELD, &field.key, field.sensitive, &row[4..]);
                self.fields.push(row);
            }
        }
        for (order, var) in input.env_vars.iter().enumerate() {
            let Some(value) = &var.value else {
                return Err(format!("{} has no value.", var.key));
            };
            let var_id = new_id();
            let row = var_row(keys, id, var_id.clone(), &var.key, value, order)?;
            parts.add_values(VAR, &var_id, true, &row[3..]);
            self.vars.push(row);
        }
        if let Some(totp) = totp {
            let row = totp_row(keys, id, totp)?;
            parts.add_values(TOTP, "", true, &row[2..]);
            self.totp.push(row);
        }
        let mut row = meta.values(id, keys, parts.hash(input.deleted_at.as_deref()))?;
        row.extend([
            text(id.to_string()),
            optional(input.project_id.clone()),
            text(input.r#type.clone()),
            text(input.environment.clone()),
            optional(input.expires_at.clone()),
            Value::Integer(totp.is_some().into()),
            Value::Integer(sort_order),
            Value::Integer(input.favorite.unwrap_or_default().into()),
            optional(input.deleted_at.clone()),
            input.created_at.clone().map_or_else(timestamp, text),
            timestamp(),
        ]);
        self.credentials.push(row);
        Ok(())
    }
}

/// `None` for an empty value that has no row of its own.
fn field_row(
    keys: &Keys,
    id: &str,
    field: &FieldInput,
    value: &str,
    order: usize,
) -> Result<Option<Vec<Value>>, String> {
    if value.is_empty() && !field.sensitive {
        return Ok(None);
    }
    let ([encrypted, iv], plain) = if field.sensitive || keys.is_sealed() {
        let place = Place::field(id, &field.key, field.sensitive);
        (keys.encrypt_values(value.as_bytes(), &place)?, Value::Null)
    } else {
        ([Value::Null, Value::Null], text(value.to_string()))
    };
    Ok(Some(vec![
        text(new_id()),
        text(id.to_string()),
        text(field.key.clone()),
        text(field.label.clone()),
        encrypted,
        iv,
        plain,
        Value::Integer(field.sensitive.into()),
        Value::Integer(order as i64),
    ]))
}

fn var_row(
    keys: &Keys,
    id: &str,
    var_id: String,
    key: &str,
    value: &str,
    order: usize,
) -> Result<Vec<Value>, String> {
    let place = Place::var(id, &var_id, key);
    let [encrypted, iv] = keys.encrypt_values(value.as_bytes(), &place)?;
    Ok(vec![
        text(var_id),
        text(id.to_string()),
        text(key.to_string()),
        encrypted,
        iv,
        Value::Integer(order as i64),
    ])
}

fn totp_row(keys: &Keys, id: &str, totp: &TotpInput) -> Result<Vec<Value>, String> {
    let totp = totp.normalized()?;
    let [encrypted, iv] = keys.encrypt_values(totp.secret.as_bytes(), &Place::totp(id))?;
    Ok(vec![
        text(new_id()),
        text(id.to_string()),
        encrypted,
        iv,
        Value::Integer(totp.digits.into()),
        Value::Integer(totp.period as i64),
        text(totp.algorithm),
    ])
}

/// Change a stored item. Secrets that get another value move to the history.
pub fn update(
    keys: &Keys,
    item: &StoredItem,
    input: &CredentialInput,
) -> Result<Vec<Statement>, String> {
    let id = || text(item.id.clone());
    let mut meta = item.read(keys).ok_or(DAMAGED)?;
    input.apply_to(&mut meta);
    // The secrets as they are after the statements
    let mut parts = Parts::of(item);
    let mut statements = Vec::new();
    statements.push((
        "UPDATE credentials SET project_id = ?, type = ?, environment = ?, expires_at = ?, \
           favorite = ?, updated_at = ? WHERE id = ?"
            .to_string(),
        vec![
            optional(input.project_id.clone()),
            text(input.r#type.clone()),
            text(input.environment.clone()),
            optional(input.expires_at.clone()),
            Value::Integer(input.favorite.unwrap_or(item.favorite).into()),
            timestamp(),
            id(),
        ],
    ));

    // Older versions kept a new TOTP secret here for a moment
    statements.push((
        "DELETE FROM credential_fields \
         WHERE credential_id = ? AND field_key LIKE 'totp-scratch:%'"
            .to_string(),
        vec![id()],
    ));
    parts.remove(FIELD, |key| key.to_ascii_lowercase().starts_with("totp-scratch:"));
    for (order, field) in input.fields.iter().enumerate() {
        let old = item.field(&field.key);
        let Some(value) = &field.value else {
            statements.push((
                "UPDATE credential_fields SET field_order = ? \
                 WHERE credential_id = ? AND field_key = ?"
                    .to_string(),
                vec![Value::Integer(order as i64), id(), text(field.key.clone())],
            ));
            continue;
        };
        if let Some(old) = old.filter(|old| old.sensitive) {
            let place = Place::field(&item.id, &old.key, true);
            let secret = match (&old.encrypted, &old.plain) {
                (Some(secret), _) => Some(secret.clone()),
                // Format 1 can have a secret that was never encrypted
                (None, Some(plain)) => {
                    Some(Secret { cipher: keys.encrypt(plain.as_bytes(), &place)?, place })
                }
                (None, None) => None,
            };
            if let Some(secret) = secret {
                statements.extend(keep_old(keys, &item.id, &field.key, &secret, value)?);
            }
        }
        statements.push((
            "DELETE FROM credential_fields WHERE credential_id = ? AND field_key = ?".to_string(),
            vec![id(), text(field.key.clone())],
        ));
        parts.remove(FIELD, |key| key == field.key);
        let row = field_row(keys, &item.id, field, value, order)?;
        if let Some(row) = &row {
            parts.add_values(FIELD, &field.key, field.sensitive, &row[4..]);
        }
        let rows = row.into_iter().collect();
        statements.extend(insert_rows("credential_fields", &FIELD_COLUMNS, rows, ""));
    }

    let remove_var = |var_id: &str| {
        (
            "DELETE FROM credential_env_vars WHERE id = ? AND credential_id = ?".to_string(),
            vec![text(var_id.to_string()), id()],
        )
    };
    for removed in &input.removed_env_vars {
        if let Some(var) = item.vars.iter().find(|var| var.id == *removed) {
            if let Some(secret) = &var.encrypted {
                let key = format!("env:{}", var.key);
                statements.extend(keep_old(keys, &item.id, &key, secret, "")?);
            }
        }
        statements.push(remove_var(removed));
        parts.remove(VAR, |id| id == removed);
    }
    for (order, var) in input.env_vars.iter().enumerate() {
        let stored = var.id.as_ref().and_then(|id| item.vars.iter().find(|v| v.id == *id));
        let secret = stored.and_then(|stored| stored.encrypted.as_ref());
        let value = match (&var.value, stored) {
            (Some(value), stored) => {
                if let Some((stored, secret)) = stored.zip(secret) {
                    let key = format!("env:{}", stored.key);
                    statements.extend(keep_old(keys, &item.id, &key, secret, value)?);
                }
                value.clone()
            }
            // The value is bound to the name in format 2
            (None, Some(stored)) if keys.is_sealed() && stored.key != var.key => {
                secret.and_then(|secret| secret.open(keys)).ok_or(DAMAGED)?
            }
            (None, Some(stored)) => {
                statements.push((
                    "UPDATE credential_env_vars SET var_key = ?, var_order = ? WHERE id = ?"
                        .to_string(),
                    vec![
                        text(var.key.clone()),
                        Value::Integer(order as i64),
                        text(stored.id.clone()),
                    ],
                ));
                continue;
            }
            (None, None) => return Err(format!("{} has no value.", var.key)),
        };
        let var_id = var.id.clone().unwrap_or_else(new_id);
        statements.push(remove_var(&var_id));
        parts.remove(VAR, |id| id == var_id);
        let row = var_row(keys, &item.id, var_id.clone(), &var.key, &value, order)?;
        parts.add_values(VAR, &var_id, true, &row[3..]);
        statements.extend(insert_rows("credential_env_vars", &VAR_COLUMNS, vec![row], ""));
    }

    if let Some(totp) = &input.totp {
        let new_secret = match totp {
            Some(totp) => totp.normalized()?.secret,
            None => Zeroizing::default(),
        };
        if let Some(secret) = item.totp.as_ref().and_then(|totp| totp.encrypted.as_ref()) {
            statements.extend(keep_old(keys, &item.id, "totp", secret, &new_secret)?);
        }
        statements
            .push(("DELETE FROM credential_totp WHERE credential_id = ?".to_string(), vec![id()]));
        parts.remove(TOTP, |_| true);
        if let Some(totp) = totp {
            let row = totp_row(keys, &item.id, totp)?;
            parts.add_values(TOTP, "", true, &row[2..]);
            statements.extend(insert_rows("credential_totp", &TOTP_COLUMNS, vec![row], ""));
        }
        statements.push((
            "UPDATE credentials SET has_totp = ? WHERE id = ?".to_string(),
            vec![Value::Integer(totp.is_some().into()), id()],
        ));
    }
    let mut row = vec![id()];
    row.extend(meta.values(&item.id, keys, parts.hash(item.deleted_at.as_deref()))?);
    statements.extend(update_rows("credentials", &META_COLUMNS, &[row]));
    Ok(statements)
}

/// Keep a secret that is about to be replaced, if the new value is another one.
/// Format 1 can have one that no key opens, which is kept as it is.
fn keep_old(
    keys: &Keys,
    id: &str,
    key: &str,
    old: &Secret,
    new: &str,
) -> Result<Vec<Statement>, String> {
    let value = old.open(keys);
    if value.as_ref().is_some_and(|value| **value == new) || old.is_blank() {
        return Ok(Vec::new());
    }
    let entry_id = new_id();
    let [encrypted, iv] = match &value {
        Some(value) => {
            keys.encrypt_values(value.as_bytes(), &Place::history(id, &entry_id, key))?
        }
        None if keys.is_sealed() => return Err(DAMAGED.to_string()),
        None => old.cipher.values(keys.format),
    };
    let owner = [text(id.to_string()), text(key.to_string())];
    Ok(vec![
        (
            "INSERT INTO credential_history \
               (credential_id, field_key, id, encrypted_value, iv, changed_at, seq) \
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, COALESCE(MAX(seq), 0) + 1 FROM credential_history \
             WHERE credential_id = ?1 AND field_key = ?2"
                .to_string(),
            [&owner[..], &[text(entry_id), encrypted, iv, timestamp()]].concat(),
        ),
        (
            "DELETE FROM credential_history WHERE credential_id = ?1 AND field_key = ?2 \
             AND id NOT IN (SELECT id FROM credential_history \
               WHERE credential_id = ?1 AND field_key = ?2 \
               ORDER BY seq DESC, changed_at DESC, id DESC LIMIT ?3)"
                .to_string(),
            [&owner[..], &[Value::Integer(HISTORY_LIMIT)]].concat(),
        ),
    ])
}

/// The next free place in the list of a project.
pub async fn next_sort_orders(db: &DbState) -> Result<HashMap<Option<String>, i64>, String> {
    let sql = "SELECT project_id, COALESCE(MAX(sort_order), -1) + 1 FROM credentials GROUP BY 1";
    let rows = query(db, sql, vec![]).await?;
    Ok(rows
        .into_iter()
        .filter_map(|mut row| match row.pop() {
            Some(Value::Integer(next)) => Some((read_text(row.pop()), next)),
            _ => None,
        })
        .collect())
}

pub async fn save(
    db: &DbState,
    vault: &VaultState,
    input: CredentialInput,
) -> Result<String, String> {
    let id = input.id.clone();
    save_with(db, vault, id.as_deref(), |_| Ok(input)).await
}

/// Add an item, or change the one with this id. `make` gets the stored one, and what
/// it returns is only saved if nothing changed the item since it was read.
pub async fn save_with(
    db: &DbState,
    vault: &VaultState,
    id: Option<&str>,
    make: impl FnOnce(Option<(&StoredItem, &Meta)>) -> Result<CredentialInput, String>,
) -> Result<String, String> {
    vault.ensure_open(db).await?;
    vault.note_activity();
    let guard = vault.writes.lock().await;
    let (keys, config_guard) = vault.write_session()?;
    let mut statements = vec![config_guard];
    let id = match id {
        None => {
            // These two are for imports
            let input = CredentialInput { created_at: None, deleted_at: None, ..make(None)? };
            let id = new_id();
            let order = next_sort_orders(db).await?.remove(&input.project_id).unwrap_or(0);
            let mut rows = NewRows::default();
            rows.add(&keys, &id, &input, order)?;
            statements.extend(rows.into_statements());
            id
        }
        Some(id) => {
            let tables = read_tables(db, Some(id)).await?;
            let item = items(&tables).pop().ok_or(DELETED)?;
            let meta = item.read(&keys).ok_or(DAMAGED)?;
            let input = make(Some((&item, &meta)))?;
            statements.extend(guards(&tables, Some(id)));
            statements.extend(update(&keys, &item, &input)?);
            id.to_string()
        }
    };
    let result = db.run_transaction(statements).await;
    if let Err(e) = result {
        return Err(vault.write_failed(db, e).await);
    }
    drop(guard);
    vault.notify();
    Ok(id)
}

/// Run one statement for each id, all or nothing.
async fn change_items(
    db: &DbState,
    vault: &VaultState,
    ids: &[String],
    sql: &str,
    params: impl Fn(Value) -> Vec<Value>,
) -> Result<(), String> {
    let is_open = !vault.keys(db).await?.keys.is_empty();
    vault.note_activity();
    let guard = vault.writes.lock().await;
    // A change of the whole vault, or a lock, can have come first
    vault.refuse_marked(db).await?;
    if is_open {
        vault.open_keys()?;
    }
    let statements = ids.iter().map(|id| (sql.to_string(), params(text(id.clone())))).collect();
    db.run_transaction(statements).await.map_err(|e| match e.contains("no such column") {
        true => NOT_MIGRATED.to_string(),
        false => e,
    })?;
    drop(guard);
    vault.notify();
    Ok(())
}

/// Move items to the trash, or out of it with `None`.
async fn set_deleted(
    db: &DbState,
    vault: &VaultState,
    ids: &[String],
    deleted_at: Option<String>,
) -> Result<(), String> {
    if !vault.keys(db).await?.is_sealed() {
        let sql = "UPDATE credentials SET deleted_at = ?1, updated_at = ?2 \
                   WHERE id = ?3 AND (deleted_at IS NULL) = (?1 IS NOT NULL)";
        let params = |id| vec![optional(deleted_at.clone()), timestamp(), id];
        return change_items(db, vault, ids, sql, params).await;
    }
    vault.note_activity();
    let guard = vault.writes.lock().await;
    let (keys, config_guard) = vault.write_session()?;
    let mut versions = serde_json::Map::new();
    let (mut whole, mut damaged) = (Vec::new(), Vec::new());
    for item in read_items(db, None).await? {
        if !ids.contains(&item.id) || item.deleted_at.is_some() == deleted_at.is_some() {
            continue;
        }
        versions.insert(item.id.clone(), item.meta_iv().into());
        let times = [optional(deleted_at.clone()), timestamp()];
        let mut row = vec![text(item.id.clone())];
        match item.read(&keys) {
            Some(meta) => {
                let parts = Parts::of(&item).hash(deleted_at.as_deref());
                row.extend(meta.values(&item.id, &keys, parts)?.into_iter().take(2));
                row.extend(times);
                whole.push(row);
            }
            // It stays damaged
            None => {
                row.extend(times);
                damaged.push(row);
            }
        }
    }
    // Every change of a secret also writes the names again, with another iv
    let unchanged = (
        "UPDATE vault_config SET updated_at = NULL WHERE EXISTS (SELECT 1 FROM json_each(?) AS j \
         LEFT JOIN credentials ON credentials.id = j.key WHERE credentials.iv IS NOT j.value)"
            .to_string(),
        vec![text(serde_json::Value::Object(versions).to_string())],
    );
    let mut statements = vec![config_guard, unchanged];
    let columns = ["encrypted_meta", "iv", "deleted_at", "updated_at"];
    statements.extend(update_rows("credentials", &columns, &whole));
    statements.extend(update_rows("credentials", &columns[2..], &damaged));
    if let Err(e) = db.run_transaction(statements).await {
        return Err(vault.write_failed(db, e).await);
    }
    drop(guard);
    vault.notify();
    Ok(())
}

async fn trash(db: &DbState, vault: &VaultState, ids: &[String]) -> Result<(), String> {
    set_deleted(db, vault, ids, read_text(Some(timestamp()))).await
}

async fn restore(db: &DbState, vault: &VaultState, ids: &[String]) -> Result<(), String> {
    set_deleted(db, vault, ids, None).await
}

async fn purge(db: &DbState, vault: &VaultState, ids: &[String]) -> Result<(), String> {
    let sql = "DELETE FROM credentials WHERE id = ? AND deleted_at IS NOT NULL";
    change_items(db, vault, ids, sql, |id| vec![id]).await
}

/// Something still reads its secret from the item: a server, a database, or an
/// API request or variable. Those can also name it as `{{ CRED:id:field }}`, and
/// every text with that id counts, whatever is around it.
const IN_USE: &str = "EXISTS (SELECT 1 FROM server_credentials WHERE credential_id = credentials.id) \
    OR EXISTS (SELECT 1 FROM db_connections WHERE credential_id = credentials.id) \
    OR EXISTS (SELECT 1 FROM api_env_variables WHERE credential_id = credentials.id \
      OR instr(COALESCE(plain_value, ''), 'CRED:' || credentials.id || ':') > 0) \
    OR EXISTS (SELECT 1 FROM api_collection_variables WHERE credential_id = credentials.id \
      OR instr(COALESCE(plain_value, ''), 'CRED:' || credentials.id || ':') > 0) \
    OR EXISTS (SELECT 1 FROM api_requests WHERE instr(COALESCE(url, '') || COALESCE(headers, '') \
      || COALESCE(params, '') || COALESCE(body_content, '') || COALESCE(auth_config, ''), \
      'CRED:' || credentials.id || ':') > 0)";

/// The time that both this computer and something else agree has come, in seconds.
/// `None` when the clock of this computer can't be trusted at this start.
async fn proven_time(db: &DbState) -> Result<Option<i64>, String> {
    let now = chrono::Utc::now().timestamp();
    let last = db.device_setting(LAST_START).await?.and_then(|time| time.parse::<i64>().ok());
    db.set_device_setting(LAST_START, Some(&now.to_string())).await?;
    if !last.is_some_and(|last| (0..CLOCK_JUMP).contains(&(now - last))) {
        return Ok(None);
    }
    if let Some(server) = db.server_time().await? {
        return Ok(Some(now.min(server)));
    }
    // Without a server: something was written that late
    let sql = "SELECT MAX(updated_at) FROM (SELECT updated_at FROM credentials \
               UNION ALL SELECT last_used_at FROM credentials \
               UNION ALL SELECT updated_at FROM tasks)";
    let newest = query(db, sql, vec![]).await?.pop().and_then(|mut row| row.pop());
    let newest = read_text(newest)
        .and_then(|time| chrono::DateTime::parse_from_rfc3339(&time).ok())
        .map(|time| time.timestamp());
    Ok(newest.map(|newest| now.min(newest)))
}

/// Delete items that have been in the trash for 30 days, and that nothing uses.
/// Returns their number.
pub async fn empty_old_trash(db: &DbState) -> Result<u64, String> {
    let trashed: Vec<_> = read_items(db, None)
        .await?
        .into_iter()
        .filter_map(|item| Some((item.id, item.deleted_at?)))
        .collect();
    if trashed.is_empty() {
        return Ok(0);
    }
    let Some(now) = proven_time(db).await? else { return Ok(0) };
    let is_old = |time: &String| {
        chrono::DateTime::parse_from_rfc3339(time)
            .is_ok_and(|time| time.timestamp() < now - TRASH_DAYS * 24 * 60 * 60)
    };
    let statements: Vec<_> = trashed
        .into_iter()
        .filter(|(_, deleted_at)| is_old(deleted_at))
        .map(|(id, deleted_at)| {
            // Another device can have taken it out of the trash since
            (
                format!("DELETE FROM credentials WHERE id = ? AND deleted_at IS ? AND NOT ({IN_USE})"),
                vec![text(id), text(deleted_at)],
            )
        })
        .collect();
    if statements.is_empty() {
        return Ok(0);
    }
    db.run_transaction(statements).await
}

// ─── Reading ────────────────────────────────────────────────────────

/// A row of `credentials`, with its text decrypted
#[derive(Serialize)]
pub struct CredentialRow {
    id: String,
    project_id: Option<String>,
    r#type: String,
    name: String,
    username: Option<String>,
    url: Option<String>,
    urls: Vec<ItemUrl>,
    service_name: Option<String>,
    environment: Option<String>,
    tags: Option<String>,
    expires_at: Option<String>,
    has_totp: i64,
    notes: Option<String>,
    sort_order: i64,
    favorite: i64,
    deleted_at: Option<String>,
    last_used_at: Option<String>,
    created_at: String,
    updated_at: String,
    /// Something in it can't be read or isn't from Badami, so it can't be used. The
    /// texts are those that can be trusted.
    damaged: bool,
}

impl CredentialRow {
    fn new(item: &StoredItem, keys: &Keys) -> Self {
        let meta = item.read(keys);
        let damaged = meta.is_none();
        let meta = meta.or_else(|| item.trusted_meta(keys)).unwrap_or_default();
        Self {
            id: item.id.clone(),
            project_id: item.project_id.clone(),
            r#type: item.r#type.clone(),
            environment: item.environment.clone(),
            expires_at: item.expires_at.clone(),
            has_totp: item.has_totp.into(),
            sort_order: item.sort_order,
            favorite: item.favorite.into(),
            deleted_at: item.deleted_at.clone(),
            last_used_at: item.last_used_at.clone(),
            created_at: item.created_at.clone(),
            updated_at: item.updated_at.clone(),
            urls: meta.urls,
            name: meta.name,
            username: meta.username,
            url: meta.url,
            service_name: meta.service_name,
            tags: meta.tags,
            notes: meta.notes,
            damaged,
        }
    }
}

#[derive(Serialize)]
struct FieldView {
    id: String,
    credential_id: String,
    field_key: String,
    field_label: String,
    /// Still encrypted, for `credential_decrypt_field`
    secret: Option<String>,
    plain_value: Option<String>,
    is_sensitive: i64,
    field_order: i64,
}

#[derive(Serialize)]
struct VarView {
    id: String,
    credential_id: String,
    var_key: String,
    secret: Option<String>,
    var_order: i64,
}

#[derive(Serialize)]
struct TotpView {
    id: String,
    credential_id: String,
    secret: Option<String>,
    digits: Option<i64>,
    period_seconds: Option<i64>,
    algorithm: Option<String>,
}

/// Secrets stay encrypted until something asks for one of them.
#[derive(Serialize)]
pub struct CredentialDetail {
    credential: CredentialRow,
    fields: Vec<FieldView>,
    env_vars: Vec<VarView>,
    totp: Option<TotpView>,
}

async fn detail(
    db: &DbState,
    vault: &VaultState,
    id: &str,
) -> Result<Option<CredentialDetail>, String> {
    let keys = vault.keys(db).await?;
    let Some(item) = read_items(db, Some(id)).await?.pop() else { return Ok(None) };
    let credential = CredentialRow::new(&item, &keys);
    let token = |secret: &Option<Secret>| secret.as_ref().map(Secret::token);
    let fields = item.fields.iter().map(|field| {
        // Format 1 can have a secret that was never encrypted
        let plain_value = match field.sensitive && field.encrypted.is_some() {
            true => None,
            false => field.value(&keys).map(|text| text.to_string()),
        };
        FieldView {
            id: field.id.clone(),
            credential_id: item.id.clone(),
            field_key: field.key.clone(),
            field_label: field.label.clone(),
            secret: token(&field.encrypted).filter(|_| plain_value.is_none()),
            plain_value,
            is_sensitive: field.sensitive.into(),
            field_order: field.order,
        }
    });
    let vars = item.vars.iter().map(|var| VarView {
        id: var.id.clone(),
        credential_id: item.id.clone(),
        var_key: var.key.clone(),
        secret: token(&var.encrypted),
        var_order: var.order,
    });
    Ok(Some(CredentialDetail {
        credential,
        fields: fields.collect(),
        env_vars: vars.collect(),
        totp: item.totp.as_ref().map(|totp| TotpView {
            id: totp.id.clone(),
            credential_id: item.id.clone(),
            secret: token(&totp.encrypted),
            digits: totp.digits,
            period_seconds: totp.period,
            algorithm: totp.algorithm.clone(),
        }),
    }))
}

#[derive(Serialize)]
pub struct HistoryEntry {
    id: String,
    field_key: String,
    field_label: String,
    secret: Option<String>,
    changed_at: String,
}

async fn history(db: &DbState, vault: &VaultState, id: &str) -> Result<Vec<HistoryEntry>, String> {
    vault.keys(db).await?;
    let Some(item) = read_items(db, Some(id)).await?.pop() else { return Ok(Vec::new()) };
    Ok(item
        .history
        .iter()
        .map(|entry| HistoryEntry {
            id: entry.id.clone(),
            field_label: match (item.field(&entry.key), &*entry.key) {
                (Some(field), _) => field.label.clone(),
                (None, "totp") => "TOTP secret".to_string(),
                (None, key) => key.strip_prefix("env:").unwrap_or(key).to_string(),
            },
            field_key: entry.key.clone(),
            secret: entry.encrypted.as_ref().map(Secret::token),
            changed_at: entry.changed_at.clone(),
        })
        .collect())
}

// ─── Tauri commands ─────────────────────────────────────────────────

type Db<'a> = tauri::State<'a, DbState>;
type Vault<'a> = tauri::State<'a, VaultState>;

/// All items without their secrets, also those in the trash.
#[tauri::command]
pub async fn vault_list(db: Db<'_>, state: Vault<'_>) -> Result<Vec<CredentialRow>, String> {
    let keys = state.keys(&db).await?;
    let items = read_items(&db, None).await?;
    Ok(items.iter().map(|item| CredentialRow::new(item, &keys)).collect())
}

#[tauri::command]
pub async fn credential_get(
    id: String,
    db: Db<'_>,
    state: Vault<'_>,
) -> Result<Option<CredentialDetail>, String> {
    detail(&db, &state, &id).await
}

/// Add or update a credential with its secrets, all or nothing. Returns its id.
#[tauri::command]
pub async fn credential_save(
    credential: CredentialInput,
    db: Db<'_>,
    state: Vault<'_>,
) -> Result<String, String> {
    save(&db, &state, credential).await
}

/// Replaced values of an item, newest first.
#[tauri::command]
pub async fn credential_history(
    id: String,
    db: Db<'_>,
    state: Vault<'_>,
) -> Result<Vec<HistoryEntry>, String> {
    history(&db, &state, &id).await
}

/// Move items to the trash. What is linked to them goes on working until they
/// are deleted.
#[tauri::command]
pub async fn credential_trash(
    ids: Vec<String>,
    db: Db<'_>,
    state: Vault<'_>,
) -> Result<(), String> {
    trash(&db, &state, &ids).await
}

#[tauri::command]
pub async fn credential_restore(
    ids: Vec<String>,
    db: Db<'_>,
    state: Vault<'_>,
) -> Result<(), String> {
    restore(&db, &state, &ids).await
}

/// Delete items that are in the trash, with their history.
#[tauri::command]
pub async fn credential_purge(
    ids: Vec<String>,
    db: Db<'_>,
    state: Vault<'_>,
) -> Result<(), String> {
    purge(&db, &state, &ids).await
}

#[tauri::command]
pub async fn credential_favorite(
    id: String,
    on: bool,
    db: Db<'_>,
    state: Vault<'_>,
) -> Result<(), String> {
    let sql = "UPDATE credentials SET favorite = ?, updated_at = ? WHERE id = ?";
    let params = |id| vec![Value::Integer(on.into()), timestamp(), id];
    change_items(&db, &state, &[id], sql, params).await
}

#[tauri::command]
pub async fn credential_set_project(
    ids: Vec<String>,
    project_id: Option<String>,
    db: Db<'_>,
    state: Vault<'_>,
) -> Result<(), String> {
    let sql = "UPDATE credentials SET project_id = ?, updated_at = ? WHERE id = ?";
    let params = |id| vec![optional(project_id.clone()), timestamp(), id];
    change_items(&db, &state, &ids, sql, params).await
}

/// Note that a secret was copied in the app.
#[tauri::command]
pub async fn credential_mark_used(
    id: String,
    db: Db<'_>,
    state: Vault<'_>,
) -> Result<(), String> {
    state.keys(&db).await?;
    super::vault_items::mark_used(&db, &id).await;
    Ok(())
}

/// Decrypt a single value.
#[tauri::command]
pub fn credential_decrypt_field(
    secret: String,
    state: tauri::State<'_, VaultState>,
) -> Result<String, String> {
    state.decrypt(&secret).map(|value| value.to_string())
}

/// Copy a plain (non-encrypted) value to clipboard with auto-clear.
#[tauri::command]
pub async fn credential_copy_plain_to_clipboard(
    value: String,
    app: tauri::AppHandle,
) -> Result<(), String> {
    crate::quick_access::copy_secret(&app, Zeroizing::new(value))
}

#[cfg(test)]
pub(super) mod tests {
    use super::super::vault::{tests::{database, run, vault}};
    use super::*;

    pub async fn set_trashed(
        db: &DbState,
        vault: &VaultState,
        ids: &[String],
        is_trashed: bool,
    ) -> Result<(), String> {
        match is_trashed {
            true => trash(db, vault, ids).await,
            false => restore(db, vault, ids).await,
        }
    }

    pub async fn set_favorite(
        db: &DbState,
        vault: &VaultState,
        ids: &[String],
        on: bool,
    ) -> Result<(), String> {
        let sql = "UPDATE credentials SET favorite = ? WHERE id = ?";
        change_items(db, vault, ids, sql, |id| vec![Value::Integer(on.into()), id]).await
    }

    pub async fn purge_items(db: &DbState, vault: &VaultState, ids: &[String]) -> Result<(), String> {
        purge(db, vault, ids).await
    }


    pub async fn detail_json(db: &DbState, vault: &VaultState, id: &str) -> serde_json::Value {
        serde_json::to_value(detail(db, vault, id).await.unwrap()).unwrap()
    }

    /// Old passwords, newest first.
    pub async fn old_values(db: &DbState, vault: &VaultState, id: &str) -> Vec<String> {
        let entries = history(db, vault, id).await.unwrap();
        entries
            .iter()
            .filter(|entry| entry.field_key == "password")
            .map(|entry| vault.decrypt(entry.secret.as_ref().unwrap()).unwrap().to_string())
            .collect()
    }

    fn input(id: Option<&str>, fields: serde_json::Value, vars: serde_json::Value) -> CredentialInput {
        serde_json::from_value(serde_json::json!({
            "id": id, "type": "database", "name": "DB", "environment": "none", "tags": [],
            "fields": fields, "env_vars": vars, "removed_env_vars": [],
        }))
        .unwrap()
    }

    async fn password(db: &DbState, vault: &VaultState, id: &str) -> Option<String> {
        let item = read_items(db, Some(id)).await.unwrap().pop()?;
        let secret = item.field("password")?.encrypted.as_ref()?.token();
        vault.decrypt(&secret).ok().map(|value| value.to_string())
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

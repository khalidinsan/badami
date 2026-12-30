//! Changes of the whole vault: upgrading its format, setting, changing or removing
//! the master password, and putting a recovery copy back.
//!
//! 1. Read the newest state, in one statement.
//! 2. Save it as a recovery copy that was opened again.
//! 3. Write everything in one transaction, which stops when the server has anything
//!    but that state.
//! 4. Read the result back and compare every item with what it was.
//!
//! The answer of the server can get lost at any point. A marker on this device
//! tells that the result is unknown, and nothing is read or written until the
//! server was asked.

use super::db::{DbState, Table, MAYBE_SAVED};
use super::vault::{
    bytes_to_value, config_guard, config_statement, is_synced, query, scrub_statement,
    OpenKeys, Session, Statement, VaultConfig, VaultState, FORMAT, NOT_MIGRATED,
    PASSWORD_CHANGED, ROWS_CHANGED, VAULT_PENDING, VAULT_UPGRADE_OFF, WRONG_PASSWORD,
};
use super::vault_copies::{self, Copy, CopyInfo, Label, Reason};
use super::vault_rows::{
    guards, insert_rows, items, read_tables, rows, text, update_rows, Cipher, FieldRow, Keys, Meta, Place,
    Secret, StoredItem, DAMAGED, ITEM_TABLES, META_COLUMNS,
};
use libsql::Value;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use zeroize::Zeroizing;

/// Device setting with the `Marker` of a change that isn't checked yet
const MARKER: &str = "vault_change";
const ATTEMPTS: u32 = 3;

/// The largest change that is sent to a sync server at once.
///
/// Turso documents no limit for the size of a request. Its docs do say that
/// interactive transactions end after 5 seconds. 5,000 items are 6 MB, and took a
/// libsql-server on the same computer 0.3 seconds.
const MAX_REQUEST: usize = 16 * 1024 * 1024;

/// What a recovery copy holds, apart from the rows of the items themselves
const COPIED_TABLES: [(&str, &str); 7] = [
    ("vault_config", ""),
    ("pem_keys", ""),
    ("server_credentials", ""),
    ("db_connections", ""),
    ("api_env_variables", ""),
    ("api_collection_variables", ""),
    (
        "api_requests",
        "WHERE instr(COALESCE(url, '') || COALESCE(headers, '') || COALESCE(params, '') \
         || COALESCE(body_content, '') || COALESCE(auth_config, ''), 'CRED:') > 0",
    ),
];

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ChangeState {
    /// Saved in format 1, which is done as in Badami 1.20 and not compared
    Saved,
    /// Read back, and every item is what it was
    Verified,
    /// Saved, but some items aren't what they were
    NotVerified,
    /// Saved on the server, but this device couldn't read it back yet
    NotDownloaded,
    /// The connection dropped, so it may or may not be saved
    Uncertain,
    /// It turned out that the server never got it. Nothing changed.
    Rejected,
}

#[derive(Serialize, Clone, Debug)]
pub struct ChangeReport {
    pub state: ChangeState,
    pub reason: Option<String>,
    pub backup: Option<CopyInfo>,
    /// Ids of the items that aren't what they were
    pub differs: Vec<String>,
}

/// `updated_at` and a hash of everything in it, for each item.
type Digests = BTreeMap<String, (String, String)>;

/// Kept on this device from before a change is sent until it was checked.
#[derive(Serialize, Deserialize)]
struct Marker {
    copy: String,
    is_committed: bool,
    old_salt: Option<String>,
    new_salt: Option<String>,
    expected: Expected,
}

#[derive(Serialize, Deserialize)]
enum Expected {
    /// Hashes of decrypted items, which must not be readable: a short password
    /// could be guessed from one. A token that the new key opens.
    Contents(String),
    /// Hashes of the stored rows after a restore
    Rows(Digests),
}

enum Applied {
    Committed,
    Uncertain,
    /// Something changed since it was read, so nothing was written
    Outdated,
    Rejected(String),
}

enum Settled {
    /// The server can't be asked
    Unknown,
    /// The change is saved, and the check needs the open vault
    NeedsKey,
    Done(ChangeState, Vec<String>),
}

// ─── Contents ───────────────────────────────────────────────────────

fn hash(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Everything about an item apart from how it is encrypted. What can't be read
/// counts as it is.
fn content_digest(item: &StoredItem, keys: &Keys) -> String {
    let open = |secret: &Option<Secret>| {
        let secret = secret.as_ref()?;
        Some(match secret.open(keys) {
            Some(value) => Ok(value),
            None => Err((secret.cipher.data.clone(), secret.cipher.iv.clone())),
        })
    };
    let mut fields: Vec<_> = item
        .fields
        .iter()
        .map(|f| (&f.id, &f.key, &f.label, f.sensitive, f.order, f.value(keys).ok_or(open(&f.encrypted))))
        .collect();
    let mut vars: Vec<_> =
        item.vars.iter().map(|v| (&v.id, &v.key, v.order, open(&v.encrypted))).collect();
    fields.sort_by_key(|field| field.0);
    vars.sort_by_key(|var| var.0);
    let history: Vec<_> = item
        .history
        .iter()
        .map(|h| (&h.id, &h.key, &h.changed_at, h.seq, open(&h.encrypted)))
        .collect();
    let totp = item
        .totp
        .as_ref()
        .map(|t| (&t.id, t.digits, t.period, &t.algorithm, open(&t.encrypted)));
    let rest = (
        &item.project_id, &item.r#type, &item.environment, &item.expires_at, item.has_totp,
        item.favorite, &item.deleted_at, &item.created_at,
    );
    let whole = (item.trusted_meta(keys), rest, fields, vars, totp, history);
    hash(&Zeroizing::new(serde_json::to_vec(&whole).unwrap_or_default()))
}

fn content_digests(items: &[StoredItem], keys: &Keys) -> Digests {
    items
        .iter()
        .map(|item| (item.id.clone(), (item.updated_at.clone(), content_digest(item, keys))))
        .collect()
}

/// The rows of each item exactly as they are stored.
fn row_digests(tables: &[Table]) -> Digests {
    let mut parts: BTreeMap<String, (String, Vec<String>)> = BTreeMap::new();
    for name in ITEM_TABLES {
        let owner = if name == "credentials" { "id" } else { "credential_id" };
        for row in rows(tables, name) {
            let part = parts.entry(row.text(owner).unwrap_or_default()).or_default();
            if name == "credentials" {
                part.0 = row.text("updated_at").unwrap_or_default();
            }
            // A copy can be from before a column was added
            let mut columns: Vec<_> = row
                .table
                .columns
                .iter()
                .zip(row.values)
                .filter(|(_, value)| **value != Value::Null)
                .map(|(column, value)| format!("{column}={value:?}"))
                .collect();
            columns.sort();
            part.1.push(format!("{name}:{columns:?}"));
        }
    }
    parts
        .into_iter()
        .map(|(id, (updated_at, mut rows))| {
            rows.sort();
            (id, (updated_at, hash(rows.join("\n").as_bytes())))
        })
        .collect()
}

/// Items that aren't what they should be. One that was edited since then has
/// another time, and isn't compared.
fn differences(expected: &Digests, found: &Digests) -> Vec<String> {
    expected
        .iter()
        .filter(|(id, (time, digest))| match found.get(*id) {
            Some((found_time, found_digest)) => found_time == time && found_digest != digest,
            None => true,
        })
        .map(|(id, _)| id.clone())
        .collect()
}

// ─── Converting ─────────────────────────────────────────────────────

/// Encrypt everything that `from` opens again with `to`, in its format. What can't
/// be read, or isn't from Badami, is left alone.
fn convert(items: &[StoredItem], from: &Keys, to: &Keys) -> Result<Vec<Statement>, String> {
    let (mut metas, mut fields, mut vars, mut totps, mut history) =
        (vec![], vec![], vec![], vec![], vec![]);
    // Rows that somebody added plain text to, which stays as it is
    let (mut sealed_metas, mut sealed_fields) = (vec![], vec![]);
    let seal = |id: &str, secret: &Option<Secret>, rows: &mut Vec<Vec<Value>>| {
        let Some(secret) = secret else { return Ok(()) };
        if let Some(value) = secret.open(from) {
            let [data, iv] = to.encrypt_values(value.as_bytes(), &secret.place)?;
            rows.push(vec![Value::Text(id.to_string()), data, iv]);
        }
        Ok::<_, String>(())
    };
    for item in items {
        if let Some(meta) = item.trusted_meta(from) {
            let mut row = vec![Value::Text(item.id.clone())];
            row.extend(meta.values(&item.id, to)?);
            if from.is_sealed() && item.has_plain_meta {
                row.truncate(3);
                sealed_metas.push(row);
            } else {
                metas.push(row);
            }
        }
        for field in &item.fields {
            let has_plain = field.plain.as_ref().is_some_and(|plain| !plain.is_empty());
            if from.is_sealed() && has_plain {
                seal(&field.id, &field.encrypted, &mut sealed_fields)?;
                continue;
            }
            if !has_plain && field.encrypted.is_none() {
                continue;
            }
            let Some(value) = field.value(from) else { continue };
            let mut row = vec![Value::Text(field.id.clone())];
            if to.is_sealed() || field.sensitive {
                let place = Place::field(&item.id, &field.key, field.sensitive);
                row.extend(to.encrypt_values(value.as_bytes(), &place)?);
                row.push(Value::Null);
            } else {
                row.extend([Value::Null, Value::Null, Value::Text(value.to_string())]);
            }
            fields.push(row);
        }
        for var in &item.vars {
            seal(&var.id, &var.encrypted, &mut vars)?;
        }
        if let Some(totp) = &item.totp {
            seal(&totp.id, &totp.encrypted, &mut totps)?;
        }
        for entry in &item.history {
            seal(&entry.id, &entry.encrypted, &mut history)?;
        }
    }
    const VALUE: [&str; 2] = ["encrypted_value", "iv"];
    let mut statements = update_rows("credentials", &META_COLUMNS, &metas);
    statements.extend(update_rows("credentials", &META_COLUMNS[..2], &sealed_metas));
    let field_columns = ["encrypted_value", "iv", "plain_value"];
    statements.extend(update_rows("credential_fields", &field_columns, &fields));
    statements.extend(update_rows("credential_fields", &VALUE, &sealed_fields));
    statements.extend(update_rows("credential_env_vars", &VALUE, &vars));
    statements.extend(update_rows("credential_totp", &["encrypted_secret", "iv"], &totps));
    statements.extend(update_rows("credential_history", &VALUE, &history));
    Ok(statements)
}

/// The guards need the row of the settings, or they stop nothing.
fn settings_row() -> Statement {
    (
        "INSERT OR IGNORE INTO vault_config (id, created_at, updated_at) \
         VALUES ('singleton', '', '')"
            .to_string(),
        vec![],
    )
}

fn check_size(statements: &[Statement]) -> Result<(), String> {
    let size: usize = statements
        .iter()
        .flat_map(|(sql, params)| {
            params.iter().map(|value| if let Value::Text(t) = value { t.len() } else { 8 }).chain([sql.len()])
        })
        .sum();
    #[cfg(test)]
    println!("request of {} KB in {} statements", size / 1024, statements.len());
    if size > MAX_REQUEST {
        return Err(format!(
            "Your vault is too large to change in one go over sync ({} MB of {}). Nothing was \
             changed. Turn off sync, do it on this device, and turn sync on again.",
            size.div_ceil(1024 * 1024),
            MAX_REQUEST / 1024 / 1024,
        ));
    }
    Ok(())
}

// ─── Names in other tables ──────────────────────────────────────────

/// Tools of the assistant whose results can name an item. The windows keep new
/// results of them out of the database themselves.
const VAULT_TOOLS: [&str; 15] = [
    "list_credentials", "get_credential", "save_credential", "delete_credential",
    "copy_credential_value", "get_vault_status", "lock_vault", "show_vault_unlock", "search_all",
    "open_item", "list_notifications", "list_servers", "get_server", "save_server",
    "save_api_variables",
];

/// The stored result of a tool without what it told. The texts are those of
/// `withoutVaultData` in src/stores/aiChatStore.ts.
fn placeholder(content: &str) -> String {
    #[derive(Deserialize)]
    struct Activity {
        status: String,
        change: Option<serde_json::Value>,
        #[serde(default)]
        undone: bool,
    }
    let line = content.strip_prefix("activity:").map(|rest| rest.lines().next().unwrap_or(""));
    let Activity { status, change, undone } = match line {
        Some(json) => serde_json::from_str(json).ok(),
        None if content.starts_with("{\"error\":") => {
            Some(Activity { status: "failed".into(), change: None, undone: false })
        }
        None => None,
    }
    .unwrap_or(Activity { status: "done".into(), change: None, undone: false });

    let mut shown = format!("{{\"status\":{}", serde_json::json!(status));
    if change.is_some() {
        shown.push_str(",\"change\":{\"summary\":\"Used Credentials\"}");
    }
    if undone {
        shown.push_str(",\"undone\":true");
    }
    let result = match (&*status, change.is_some()) {
        ("done", true) => {
            "{\"note\":\"This was done. The details are not kept, because they came from the \
             vault. Do not do it again.\"}"
        }
        ("done", false) => {
            "{\"note\":\"Not kept, because it came from the vault. Call the tool again if you \
             need it.\"}"
        }
        _ => {
            "{\"error\":\"This did not work. The details are not kept, because they came from the \
             vault.\"}"
        }
    };
    let undone = match undone {
        true => "[The user has undone this change. It is no longer in effect.]\n",
        false => "",
    };
    format!("activity:{shown}}}\n{undone}{result}")
}

/// Take what the assistant and old notices tell about items out of the database.
async fn forget_names(db: &DbState) -> Result<Vec<Statement>, String> {
    let sql = "SELECT id, conversation_id, role, content, tool_calls, tool_call_id \
               FROM ai_messages ORDER BY conversation_id, created_at, rowid";
    let mut calls = Vec::new();
    let mut results = Vec::new();
    let mut conversation = None;
    // Ids of the calls whose results follow. `None` for all, when they can't be read.
    let mut hidden: Option<HashSet<String>> = Some(HashSet::new());
    for row in query(db, sql, vec![]).await? {
        let [id, owner, role, content, tool_calls, call_id] =
            <[Value; 6]>::try_from(row).map_err(|_| "Unexpected row")?;
        let owner = text(Some(owner));
        if text(Some(role)).as_deref() == Some("tool") && owner == conversation {
            let call_id = text(Some(call_id)).unwrap_or_default();
            if hidden.as_ref().is_none_or(|hidden| hidden.contains(&call_id)) {
                let content = text(Some(content)).unwrap_or_default();
                results.push(vec![id, Value::Text(placeholder(&content))]);
            }
            continue;
        }
        conversation = owner;
        hidden = Some(HashSet::new());
        let Some(json) = text(Some(tool_calls)) else { continue };
        let Ok(mut list) = serde_json::from_str::<Vec<serde_json::Value>>(&json) else {
            hidden = None;
            calls.push(vec![id, Value::Null]);
            continue;
        };
        let mut found = HashSet::new();
        for call in &mut list {
            let is_ours = call["function"]["name"].as_str().is_some_and(|n| VAULT_TOOLS.contains(&n));
            if is_ours {
                call["function"]["arguments"] = "{}".into();
                found.insert(call["id"].as_str().unwrap_or_default().to_string());
            }
        }
        if !found.is_empty() {
            calls.push(vec![id, Value::Text(serde_json::json!(list).to_string())]);
        }
        hidden = Some(found);
    }
    let mut statements = update_rows("ai_messages", &["tool_calls"], &calls);
    statements.extend(update_rows("ai_messages", &["content"], &results));
    statements.push((
        "UPDATE notifications SET body = 'Open Credentials to see which.' WHERE type = 'expiry'"
            .to_string(),
        vec![],
    ));
    Ok(statements)
}

// ─── Sending and checking ───────────────────────────────────────────

impl VaultState {
    async fn marker(&self, db: &DbState) -> Result<Option<Marker>, String> {
        match db.device_setting(MARKER).await? {
            Some(json) => serde_json::from_str(&json).map(Some).map_err(|e| e.to_string()),
            None => Ok(None),
        }
    }

    async fn set_marker(&self, db: &DbState, marker: Option<&Marker>) -> Result<(), String> {
        let json = marker.map(|marker| serde_json::json!(marker).to_string());
        db.set_device_setting(MARKER, json.as_deref()).await?;
        self.inner()?.change_pending = marker.is_some();
        Ok(())
    }

    fn copy_info(&self, id: &str, salt: Option<&str>) -> Option<CopyInfo> {
        let copies = vault_copies::list(&self.copies_dir().ok()?, salt);
        copies.into_iter().find(|copy| copy.id == id)
    }

    fn progress(&self, step: &str, attempt: u32) {
        self.emit("vault-progress", serde_json::json!({ "step": step, "attempt": attempt }));
    }

    /// Send a change of the whole vault. Until its result is known, nothing can use
    /// the vault: the data on this device may be older than the keys.
    async fn apply(
        &self,
        db: &DbState,
        marker: &mut Marker,
        statements: Vec<Statement>,
        new_keys: Option<OpenKeys>,
    ) -> Result<Applied, String> {
        self.set_marker(db, Some(marker)).await?;
        let session = Session::Unsettled(new_keys);
        let previous = std::mem::replace(&mut self.inner()?.session, session);
        #[cfg(test)]
        let start = std::time::Instant::now();
        let result = db.run_transaction(statements).await;
        #[cfg(test)]
        println!("sent in {:?}", start.elapsed());
        let error = match result {
            Ok(_) => {
                marker.is_committed = true;
                if let Err(e) = self.set_marker(db, Some(marker)).await {
                    // It still tells that the result has to be read
                    eprintln!("[vault] couldn't note that the change was saved: {e}");
                }
                return Ok(Applied::Committed);
            }
            Err(e) if e == MAYBE_SAVED => return Ok(Applied::Uncertain),
            Err(e) => e,
        };
        self.inner()?.session = previous;
        self.set_marker(db, None).await?;
        let is_outdated = ["vault_config.created_at", "vault_config.updated_at"]
            .iter()
            .any(|column| error.contains(column));
        Ok(if is_outdated { Applied::Outdated } else { Applied::Rejected(error) })
    }

    /// Read what the server has, and compare it with what was sent.
    async fn settle(
        &self,
        db: &DbState,
        marker: &Marker,
        keys: Option<&Keys>,
    ) -> Result<Settled, String> {
        if db.pull_latest().await.is_err() {
            return Ok(Settled::Unknown);
        }
        let tables = self.read_all(db).await?;
        let config = VaultConfig::of(&tables);
        let salt = text(Some(config.salt.clone()));
        let (state, differs) = match &marker.expected {
            Expected::Rows(expected) => {
                let found = row_digests(&tables);
                match (salt == marker.new_salt && *expected == found, marker.is_committed) {
                    (true, _) => (ChangeState::Verified, Vec::new()),
                    (false, false) => (ChangeState::Rejected, Vec::new()),
                    (false, true) => (ChangeState::NotVerified, differences(expected, &found)),
                }
            }
            Expected::Contents(token) if salt == marker.new_salt => {
                let Some(keys) = keys else {
                    self.remember(db, &config).await?;
                    return Ok(Settled::NeedsKey);
                };
                let expected: Option<Digests> = Secret::from_token(token)
                    .and_then(|secret| secret.open(keys))
                    .and_then(|json| serde_json::from_str(&json).ok());
                let expected = expected.ok_or("The result of the change can't be checked.")?;
                let differs = differences(&expected, &content_digests(&items(&tables), keys));
                let is_same = differs.is_empty();
                (if is_same { ChangeState::Verified } else { ChangeState::NotVerified }, differs)
            }
            Expected::Contents(_) if salt == marker.old_salt && !marker.is_committed => {
                (ChangeState::Rejected, Vec::new())
            }
            // Another computer changed it again
            Expected::Contents(_) => (ChangeState::NotVerified, Vec::new()),
        };
        if state != ChangeState::Rejected {
            self.remember(db, &config).await?;
        }
        self.set_marker(db, None).await?;
        Ok(Settled::Done(state, differs))
    }

    /// Ask the server about a change whose result isn't known, before the vault is
    /// opened. `VAULT_PENDING` when it can't be reached.
    pub(super) async fn resume_change(&self, db: &DbState) -> Result<(), String> {
        let marker = match self.marker(db).await {
            Ok(marker) => marker,
            Err(e) => {
                // Only format 2 has something to resume
                let config = VaultConfig::of(&db.snapshot(&[("vault_config", "")], None).await?);
                if config.format() == 1 { None } else { return Err(e) }
            }
        };
        let Some(marker) = marker else { return Ok(()) };
        self.inner()?.change_pending = true;
        if self.get_key().is_ok() {
            // It arrived, and only the check is left
            return Ok(());
        }
        let open = match &self.inner()?.session {
            Session::Unsettled(open) => open.clone(),
            _ => None,
        };
        match self.settle(db, &marker, None).await? {
            Settled::Unknown => {
                let mut inner = self.inner()?;
                if !matches!(inner.session, Session::Unsettled(_)) {
                    inner.session = Session::Unsettled(None);
                }
                Err(VAULT_PENDING.to_string())
            }
            Settled::NeedsKey if open.is_some() => {
                let config = VaultConfig::of(&db.snapshot(&[("vault_config", "")], None).await?);
                self.start_session(db, open, config).await.map(|_| ())
            }
            _ => {
                self.inner()?.session = Session::Uninitialised;
                Ok(())
            }
        }
    }

    fn report(
        &self,
        marker: &Marker,
        state: ChangeState,
        reason: Option<&str>,
        differs: Vec<String>,
    ) -> ChangeReport {
        ChangeReport {
            state,
            reason: reason.map(str::to_string),
            backup: self.copy_info(&marker.copy, marker.new_salt.as_deref()),
            differs,
        }
    }

    /// Check a change that was sent, and open the vault with its keys.
    async fn finish(
        &self,
        db: &DbState,
        marker: Marker,
        open: Option<OpenKeys>,
    ) -> Result<ChangeReport, String> {
        let keys = open.as_ref().map(|open| {
            let format = if marker.new_salt.is_some() { FORMAT } else { 1 };
            let mut keys = vec![open.key.clone()];
            keys.extend(open.computer_keys.iter().cloned());
            Keys { keys, format }
        });
        let result = match self.settle(db, &marker, keys.as_ref()).await? {
            Settled::Unknown => {
                let (state, reason) = match marker.is_committed {
                    true => (
                        ChangeState::NotDownloaded,
                        "Saved on the sync server, but it can't be reached to check the result.",
                    ),
                    false => (
                        ChangeState::Uncertain,
                        "The connection dropped, so the change may or may not be saved.",
                    ),
                };
                self.report(&marker, state, Some(reason), Vec::new())
            }
            Settled::NeedsKey => {
                let reason = "Unlock your vault to check the result.";
                self.report(&marker, ChangeState::NotDownloaded, Some(reason), Vec::new())
            }
            Settled::Done(state, differs) => {
                let config = VaultConfig::of(&db.snapshot(&[("vault_config", "")], None).await?);
                let is_ours = text(Some(config.salt.clone())) == marker.new_salt;
                if state != ChangeState::Rejected && is_ours && open.is_some() {
                    self.start_session(db, open, config).await?;
                } else {
                    self.inner()?.session = Session::Uninitialised;
                    self.init_locked(db).await?;
                }
                let reason = match state {
                    ChangeState::Rejected => Some("The sync server never got the change."),
                    ChangeState::NotVerified if differs.is_empty() => {
                        Some("Another computer changed the vault again.")
                    }
                    ChangeState::NotVerified => Some("Some items aren't what they were."),
                    _ => None,
                };
                self.report(&marker, state, reason, differs)
            }
        };
        self.notify();
        Ok(result)
    }

    async fn read_all(&self, db: &DbState) -> Result<Vec<Table>, String> {
        let item_tables = ITEM_TABLES.map(|table| (table, ""));
        db.snapshot(&[&item_tables[..], &COPIED_TABLES[..]].concat(), None).await
    }

    async fn write_copy(
        &self,
        tables: Vec<Table>,
        reason: Reason,
        hint: Option<String>,
        salt: Option<String>,
        password: &str,
    ) -> Result<CopyInfo, String> {
        let mut computer_keys = self.computer_keys().await?;
        computer_keys.push(Zeroizing::new(super::credential::legacy_pem_key()));
        let label = Label {
            reason,
            items: rows(&tables, "credentials").count(),
            password_hint: hint,
            salt,
        };
        let (dir, copy) = (self.copies_dir()?, Copy { tables, computer_keys });
        let password = Zeroizing::new(password.to_string());
        tokio::task::spawn_blocking(move || vault_copies::write(&dir, &copy, label, &password))
            .await
            .map_err(|e| e.to_string())?
    }

    // ── Password and format ─────────────────────────────────────────

    /// Set, change, or remove the master password.
    pub async fn rekey(
        &self,
        db: &DbState,
        current_password: Option<String>,
        new_password: Option<String>,
        hint: Option<String>,
    ) -> Result<ChangeReport, String> {
        if !self.allows_upgrade {
            self.rekey_format_1(db, current_password, new_password, hint).await?;
            return Ok(ChangeReport {
                state: ChangeState::Saved,
                reason: None,
                backup: None,
                differs: Vec::new(),
            });
        }
        self.change(db, current_password, new_password, Some(hint), Reason::Password).await
    }

    /// Encrypt everything about the items, with the master password that is set.
    pub(super) async fn upgrade(
        &self,
        db: &DbState,
        password: String,
    ) -> Result<ChangeReport, String> {
        if !self.allows_upgrade {
            return Err(VAULT_UPGRADE_OFF.to_string());
        }
        if self.password_salt(db).await?.is_none() {
            return Err("Set a master password first.".to_string());
        }
        self.change(db, Some(password.clone()), Some(password), None, Reason::Upgrade).await
    }

    /// `hint: None` keeps the present one.
    async fn change(
        &self,
        db: &DbState,
        current_password: Option<String>,
        new_password: Option<String>,
        hint: Option<Option<String>>,
        reason: Reason,
    ) -> Result<ChangeReport, String> {
        let current_password = Zeroizing::new(current_password.unwrap_or_default());
        let new_password = new_password.map(Zeroizing::new);
        if new_password.as_ref().is_some_and(|password| password.is_empty()) {
            return Err("Enter a master password.".to_string());
        }
        let _guard = self.writes.lock().await;
        for attempt in 1..=ATTEMPTS {
            self.progress("pull", attempt);
            db.pull_latest().await?;
            if self.marker(db).await?.is_some() {
                return Err(VAULT_PENDING.to_string());
            }
            let tables = self.read_all(db).await?;
            let config = VaultConfig::of(&tables);
            self.check_known(db, &config).await?;
            if config.format.is_none() {
                return Err(NOT_MIGRATED.to_string());
            }
            if reason == Reason::Upgrade && config.format() == FORMAT {
                return Err("This vault is upgraded already.".to_string());
            }
            let is_other_vault = {
                let inner = self.inner()?;
                inner.config.has_password != config.has_password || inner.config.salt != config.salt
            };
            if is_other_vault {
                self.init_locked(db).await?;
                return Err(PASSWORD_CHANGED.to_string());
            }
            let key = if config.has_password {
                let key = config.key(current_password.to_string()).await?;
                if !config.is_key(db, &key).await? && self.get_key() != Ok(key.clone()) {
                    return Err(WRONG_PASSWORD.to_string());
                }
                key
            } else {
                self.get_key()?
            };
            let computer_keys = self.computer_keys().await?;
            let mut keys = vec![key];
            keys.extend(computer_keys.iter().cloned());
            let from = Keys { keys, format: config.format() };
            let old_items = items(&tables);

            let (new_key, new_salt) = match &new_password {
                Some(password) => {
                    let mut salt = vec![0u8; 32];
                    rand::rngs::OsRng.fill_bytes(&mut salt);
                    (super::vault::password_key(password.to_string(), salt.clone()).await?, Some(salt))
                }
                None if is_synced(db).await => {
                    return Err("Turn off sync first. Your other devices need the master \
                                password to read your credentials."
                        .to_string());
                }
                None if from.is_sealed() && old_items.iter().any(|i| i.read(&from).is_none()) => {
                    return Err("Some items are damaged. Restore, repair or delete them first."
                        .to_string());
                }
                None => (self.device_key(db).await?, None),
            };
            let open = OpenKeys { key: new_key.clone(), computer_keys };
            let format = if new_salt.is_some() { FORMAT } else { 1 };
            let to = Keys { keys: vec![new_key], format };

            let mut statements = vec![settings_row(), config_guard(&config)];
            statements.extend(guards(&tables, None));
            statements.extend(convert(&old_items, &from, &to)?);
            if to.is_sealed() {
                statements.extend(forget_names(db).await?);
                if !is_synced(db).await {
                    statements.push(scrub_statement());
                }
            }
            let new_hint = hint.clone().unwrap_or_else(|| config.hint.clone());
            let password = new_salt.as_deref().map(|salt| (salt, &to));
            statements.push(config_statement(password, new_hint.clone())?);
            statements.push((
                "UPDATE vault_config SET format = ? WHERE id = 'singleton'".to_string(),
                vec![Value::Integer(format)],
            ));
            if is_synced(db).await {
                check_size(&statements)?;
            }

            self.progress("copy", attempt);
            let old_salt = text(Some(config.salt.clone()));
            let new_salt = new_salt.and_then(|salt| text(Some(bytes_to_value(&salt))));
            // The copy opens with the password that the vault had. Without one, or when
            // it stays the same, that is the new one.
            let is_new = !config.has_password
                || new_password.as_ref().is_some_and(|password| **password == *current_password);
            let copy_password = match (&new_password, config.has_password) {
                (Some(password), false) => password.clone(),
                _ => current_password.clone(),
            };
            if copy_password.is_empty() {
                return Err("Set a master password first.".to_string());
            }
            let (copy_hint, copy_salt) = match is_new {
                true => (new_hint, new_salt.clone()),
                false => (config.hint.clone(), old_salt.clone()),
            };
            let copy =
                self.write_copy(tables, reason, copy_hint, copy_salt, &copy_password).await?;

            self.progress("convert", attempt);
            let digests = serde_json::json!(content_digests(&old_items, &from)).to_string();
            let place = Place::digests();
            let cipher = to.encrypt(digests.as_bytes(), &place)?;
            let mut marker = Marker {
                copy: copy.id,
                is_committed: false,
                old_salt,
                new_salt,
                expected: Expected::Contents(Secret { cipher, place }.token()),
            };
            match self.apply(db, &mut marker, statements, Some(open.clone())).await? {
                Applied::Outdated => continue,
                Applied::Rejected(e) => return Err(e),
                Applied::Committed | Applied::Uncertain => {}
            }
            self.forget_biometrics(db).await;
            self.forget_dropped_password()?;
            self.replica_tried.store(false, std::sync::atomic::Ordering::Relaxed);
            self.progress("verify", attempt);
            return self.finish(db, marker, Some(open)).await;
        }
        Err(ROWS_CHANGED.to_string())
    }

    /// Look again at a change whose result wasn't known.
    pub(super) async fn check_change(&self, db: &DbState) -> Result<ChangeReport, String> {
        let _guard = self.writes.lock().await;
        let marker = self.marker(db).await?.ok_or("There is nothing left to check.")?;
        let open = match &self.inner()?.session {
            Session::Unsettled(open) => open.clone(),
            Session::Unlocked(open) => Some(open.clone()),
            _ => None,
        };
        self.finish(db, marker, open).await
    }

    // ── Restoring ───────────────────────────────────────────────────

    /// Make the vault exactly what it is in a copy. What it is now becomes a copy
    /// first, with the same password.
    pub(super) async fn restore(
        &self,
        db: &DbState,
        id: &str,
        password: &str,
    ) -> Result<ChangeReport, String> {
        let _guard = self.writes.lock().await;
        let (dir, name) = (self.copies_dir()?, id.to_string());
        let secret = Zeroizing::new(password.to_string());
        let (copy, label) =
            tokio::task::spawn_blocking(move || vault_copies::open(&dir, &name, &secret))
                .await
                .map_err(|e| e.to_string())??;
        let new_config = VaultConfig::of(&copy.tables);
        if new_config.format() != 1 && !self.allows_upgrade {
            return Err(VAULT_UPGRADE_OFF.to_string());
        }
        let copy = self.with_own_device_key(db, copy).await?;
        if new_config.format() > FORMAT || new_config.format.is_none() {
            return Err("This copy is from another version of Badami.".to_string());
        }
        for attempt in 1..=ATTEMPTS {
            self.progress("pull", attempt);
            db.pull_latest().await?;
            let present = self.read_all(db).await?;
            let config = VaultConfig::of(&present);
            if config.format.is_none() {
                return Err(NOT_MIGRATED.to_string());
            }
            if new_config.format() == 1 && !new_config.has_password && is_synced(db).await
                && config.has_password
            {
                return Err("This copy is from before the vault had a master password, and your \
                            other devices couldn't read it. Turn off sync first."
                    .to_string());
            }
            let (statements, expected) = restore_statements(db, &copy, &present, &config).await?;
            if is_synced(db).await {
                check_size(&statements)?;
            }
            self.progress("copy", attempt);
            let saved = self
                .write_copy(
                    present,
                    Reason::Restore,
                    label.password_hint.clone(),
                    label.salt.clone(),
                    password,
                )
                .await?;
            self.progress("convert", attempt);
            let mut marker = Marker {
                copy: saved.id,
                is_committed: false,
                old_salt: text(Some(config.salt.clone())),
                new_salt: text(Some(new_config.salt.clone())),
                expected: Expected::Rows(expected),
            };
            match self.apply(db, &mut marker, statements, None).await? {
                Applied::Outdated => continue,
                Applied::Rejected(e) => return Err(e),
                Applied::Committed | Applied::Uncertain => {}
            }
            self.forget_biometrics(db).await;
            self.progress("verify", attempt);
            return self.finish(db, marker, None).await;
        }
        Err(ROWS_CHANGED.to_string())
    }

    /// The tables of a copy. Rows that need the device key of a computer that isn't
    /// this one, or of before it was lost, get the present one.
    async fn with_own_device_key(&self, db: &DbState, copy: Copy) -> Result<Vec<Table>, String> {
        let Copy { mut tables, computer_keys: old } = copy;
        let mut own = self.computer_keys().await?;
        own.push(Zeroizing::new(super::credential::legacy_pem_key()));
        let old = Keys { keys: old, format: 1 };
        let own = Keys { keys: own, format: 1 };
        let mut to = None;
        for (name, column) in [
            ("credential_fields", "encrypted_value"),
            ("credential_env_vars", "encrypted_value"),
            ("credential_totp", "encrypted_secret"),
            ("credential_history", "encrypted_value"),
            ("pem_keys", "encrypted_data"),
        ] {
            let Some(table) = tables.iter_mut().find(|table| table.name == name) else { continue };
            let position = |name: &str| table.columns.iter().position(|column| column == name);
            let (Some(data), Some(iv)) = (position(column), position("iv")) else { continue };
            for row in &mut table.rows {
                let cipher = Cipher {
                    data: super::vault::value_to_bytes(row[data].clone()),
                    iv: super::vault::value_to_bytes(row[iv].clone()),
                };
                let place = Place::digests();
                if own.open(&cipher, &place).is_some() {
                    continue;
                }
                let Some(value) = old.open(&cipher, &place) else { continue };
                if to.is_none() {
                    to = Some(Keys { keys: vec![self.device_key(db).await?], format: 1 });
                }
                if let Some(to) = &to {
                    let [new_data, new_iv] = to.encrypt_values(&value, &place)?;
                    row[data] = new_data;
                    row[iv] = new_iv;
                }
            }
        }
        Ok(tables)
    }

    // ── Damaged items ───────────────────────────────────────────────

    /// Go on with the part of a damaged item that can be trusted. The user chose to
    /// give up the rest.
    pub(super) async fn repair(&self, db: &DbState, id: &str) -> Result<(), String> {
        self.ensure_open(db).await?;
        let guard = self.writes.lock().await;
        let (keys, config_guard) = self.write_session()?;
        let tables = read_tables(db, Some(id)).await?;
        let item = items(&tables).pop().ok_or("This item doesn't exist any more.")?;
        let meta: Meta = item.trusted_meta(&keys).ok_or(DAMAGED)?;
        let lost = |secret: &Option<Secret>| {
            secret.as_ref().is_none_or(|secret| secret.open(&keys).is_none())
        };
        let mut row = vec![Value::Text(item.id.clone())];
        row.extend(meta.values(&item.id, &keys)?);
        let mut statements = vec![config_guard];
        statements.extend(guards(&tables, Some(id)));
        statements.extend(update_rows("credentials", &META_COLUMNS, &[row]));
        // Text that was added next to a good value takes only itself away
        let is_good = |field: &FieldRow| {
            field.encrypted.as_ref().is_some_and(|secret| secret.open(&keys).is_some())
        };
        statements.extend(item.fields.iter().filter(|field| is_good(field)).map(|field| {
            (
                "UPDATE credential_fields SET plain_value = NULL WHERE id = ?".to_string(),
                vec![Value::Text(field.id.clone())],
            )
        }));
        let mut remove = |table: &str, id: &str| {
            let sql = format!("DELETE FROM {table} WHERE id = ?");
            statements.push((sql, vec![Value::Text(id.to_string())]));
        };
        for field in item.fields.iter().filter(|f| f.value(&keys).is_none() && !is_good(f)) {
            remove("credential_fields", &field.id);
        }
        for var in item.vars.iter().filter(|var| lost(&var.encrypted)) {
            remove("credential_env_vars", &var.id);
        }
        let lost_totp = item.totp.as_ref().filter(|totp| lost(&totp.encrypted));
        if let Some(totp) = lost_totp {
            remove("credential_totp", &totp.id);
        }
        statements.push((
            "UPDATE credentials SET updated_at = ?, has_totp = ? WHERE id = ?".to_string(),
            vec![
                super::vault::timestamp(),
                Value::Integer((item.totp.is_some() && lost_totp.is_none()).into()),
                Value::Text(item.id.clone()),
            ],
        ));
        if let Err(e) = db.run_transaction(statements).await {
            return Err(self.write_failed(db, e).await);
        }
        self.init_locked(db).await?;
        drop(guard);
        self.notify();
        Ok(())
    }
}

/// Rows that link to the vault, or that those rows need: a column, the table it
/// points to, and whether the row makes no sense without it.
const LINKED: [(&str, &[(&str, &str, bool)]); 6] = [
    ("pem_keys", &[]),
    (
        "server_credentials",
        &[
            ("project_id", "projects", false),
            ("pem_key_id", "pem_keys", false),
            ("credential_id", "credentials", false),
        ],
    ),
    (
        "db_connections",
        &[
            ("project_id", "projects", false),
            ("ssh_server_id", "server_credentials", false),
            ("credential_id", "credentials", false),
        ],
    ),
    (
        "api_env_variables",
        &[("environment_id", "api_environments", true), ("credential_id", "credentials", false)],
    ),
    (
        "api_collection_variables",
        &[("collection_id", "api_collections", true), ("credential_id", "credentials", false)],
    ),
    (
        "api_requests",
        &[("collection_id", "api_collections", true), ("folder_id", "api_folders", false)],
    ),
];

/// What makes `present` the state of `copy`, and what the items are then.
///
/// The items and the settings become exactly those of the copy. Rows that link to
/// them stay as they are. They only get back what was lost since: a link to
/// something that was deleted, and rows that were deleted themselves.
async fn restore_statements(
    db: &DbState,
    copy: &[Table],
    present: &[Table],
    config: &VaultConfig,
) -> Result<(Vec<Statement>, Digests), String> {
    let table = |tables: &[Table], name: &str| tables.iter().find(|t| t.name == name).cloned();
    let ids_in = |tables: &[Table], name: &str| -> HashSet<String> {
        rows(tables, name).filter_map(|row| row.text("id")).collect()
    };
    // Parents that a row can point to afterwards
    let mut parents: BTreeMap<&str, HashSet<String>> = BTreeMap::new();
    for name in ["projects", "api_environments", "api_collections", "api_folders", "api_requests"] {
        let found = query(db, &format!("SELECT id FROM {name}"), vec![]).await?;
        parents.insert(name, found.into_iter().filter_map(|mut row| text(row.pop())).collect());
    }
    parents.insert("credentials", ids_in(copy, "credentials"));

    let mut statements = vec![settings_row(), config_guard(config)];
    statements.extend(guards(present, None));
    let mut expected = Vec::new();
    for name in ITEM_TABLES {
        let Some(now) = table(present, name) else { return Err(NOT_MIGRATED.to_string()) };
        let mut then = table(copy, name)
            .unwrap_or_else(|| Table { name: name.to_string(), columns: vec![], rows: vec![] });
        if then.columns.iter().any(|column| !now.columns.contains(column)) {
            return Err("This copy is from another version of Badami.".to_string());
        }
        if name == "credentials" {
            let project = then.columns.iter().position(|column| column == "project_id");
            for row in &mut then.rows {
                let Some(value) = project.map(|index| &mut row[index]) else { continue };
                if text(Some(value.clone())).is_some_and(|id| !parents["projects"].contains(&id)) {
                    *value = Value::Null;
                }
            }
            let set: Vec<_> = then
                .columns
                .iter()
                .filter(|column| *column != "id")
                .map(|column| format!("{column} = excluded.{column}"))
                .collect();
            // Deleting and adding an item again would cut its links
            let conflict = format!("ON CONFLICT (id) DO UPDATE SET {}", set.join(", "));
            let ids = serde_json::json!(ids_in(copy, name)).to_string();
            statements.push((
                "DELETE FROM credentials WHERE id NOT IN (SELECT value FROM json_each(?))".into(),
                vec![Value::Text(ids)],
            ));
            statements.extend(insert_rows(name, &then.columns, then.rows.clone(), &conflict));
        } else {
            statements.push((format!("DELETE FROM {name}"), vec![]));
            statements.extend(insert_rows(name, &then.columns, then.rows.clone(), ""));
        }
        expected.push(then);
    }

    let known_before = |name: &str| ids_in(present, name);
    for (name, links) in LINKED {
        let (Some(now), Some(then)) = (table(present, name), table(copy, name)) else { continue };
        let mut present_ids = match parents.remove(name) {
            Some(all) => all,
            None => known_before(name),
        };
        let aliases: HashSet<String> =
            rows(present, name).filter_map(|row| row.text("alias")).collect();
        let columns: Vec<String> =
            then.columns.iter().filter(|column| now.columns.contains(column)).cloned().collect();
        let mut missing = Vec::new();
        let mut relink: BTreeMap<&str, Vec<Vec<Value>>> = BTreeMap::new();
        for row in rows(copy, name) {
            let Some(id) = row.text("id") else { continue };
            if present_ids.contains(&id) {
                for (column, parent, _) in links {
                    let Some(target) = row.text(column) else { continue };
                    let came_back = parents.get(parent).is_some_and(|ids| ids.contains(&target))
                        && !known_before(parent).contains(&target)
                        && *parent != "projects"
                        && !parent.starts_with("api_");
                    if came_back {
                        let link = vec![Value::Text(id.clone()), Value::Text(target)];
                        relink.entry(column).or_default().push(link);
                    }
                }
                continue;
            }
            let has_parent = |column: &str, parent: &str| {
                row.text(column).is_none_or(|id| parents.get(parent).is_some_and(|p| p.contains(&id)))
            };
            let is_orphan =
                links.iter().any(|(column, parent, needed)| *needed && !has_parent(column, parent));
            if is_orphan || row.text("alias").is_some_and(|alias| aliases.contains(&alias)) {
                continue;
            }
            missing.push(
                columns
                    .iter()
                    .map(|column| match links.iter().find(|(name, ..)| name == column) {
                        Some((_, parent, _)) if !has_parent(column, parent) => Value::Null,
                        _ => row.value(column),
                    })
                    .collect(),
            );
            present_ids.insert(id);
        }
        statements.extend(insert_rows(name, &columns, missing, ""));
        for (column, links) in relink {
            for (sql, params) in update_rows(name, &[column], &links) {
                statements.push((format!("{sql} AND {name}.{column} IS NULL"), params));
            }
        }
        parents.insert(name, present_ids);
    }

    let settings = table(copy, "vault_config").ok_or("This copy is damaged.")?;
    let set: Vec<_> =
        settings.columns.iter().map(|column| format!("{column} = excluded.{column}")).collect();
    let conflict = format!("ON CONFLICT (id) DO UPDATE SET {}", set.join(", "));
    statements.extend(insert_rows("vault_config", &settings.columns, settings.rows, &conflict));
    Ok((statements, row_digests(&expected)))
}

// ─── Tauri commands ─────────────────────────────────────────────────

type Db<'a> = tauri::State<'a, DbState>;
type Vault<'a> = tauri::State<'a, VaultState>;

/// Encrypt names, addresses, notes and tags too. Other computers need this version
/// of Badami afterwards.
#[tauri::command]
pub async fn vault_upgrade(
    password: String,
    db: Db<'_>,
    state: Vault<'_>,
) -> Result<ChangeReport, String> {
    state.upgrade(&db, password).await
}

#[tauri::command]
pub async fn vault_restore(
    id: String,
    password: String,
    db: Db<'_>,
    state: Vault<'_>,
) -> Result<ChangeReport, String> {
    let password = Zeroizing::new(password);
    state.restore(&db, &id, &password).await
}

/// Read the server again after a change whose result wasn't known.
#[tauri::command]
pub async fn vault_check_change(db: Db<'_>, state: Vault<'_>) -> Result<ChangeReport, String> {
    state.check_change(&db).await
}

/// The change that still has to be checked, also after a restart.
#[tauri::command]
pub async fn vault_pending_change(
    db: Db<'_>,
    state: Vault<'_>,
) -> Result<Option<ChangeReport>, String> {
    Ok(state.marker(&db).await?.map(|marker| {
        let state_of = match marker.is_committed {
            true => ChangeState::NotDownloaded,
            false => ChangeState::Uncertain,
        };
        state.report(&marker, state_of, None, Vec::new())
    }))
}

#[tauri::command]
pub async fn credential_repair(
    id: String,
    db: Db<'_>,
    state: Vault<'_>,
) -> Result<(), String> {
    state.repair(&db, &id).await
}

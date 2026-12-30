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

use super::db::{DbState, Table, MAYBE_SAVED, NOT_SAVED};
use super::vault::{
    config_guard, config_statement, is_synced, query, scrub_statement,
    device_key_rows, opens_with, OpenKeys, SecretKey, Session, Statement, VaultConfig, VaultState, VaultStatus,
    DEVICE_KEY_MISSING, FORMAT, NOT_MIGRATED,
    PASSWORD_CHANGED, ROWS_CHANGED, VAULT_PENDING, VAULT_UPGRADE_OFF, WRONG_PASSWORD,
};
use super::vault_copies::{self, Copy, CopyInfo, Label, Reason};
use super::vault_rows::{
    guards, insert_rows, items, read_tables, rows, text, update_rows, Cipher, FieldRow, Keys, Meta,
    Parts, Place, Row, Secret, StoredItem, DAMAGED, FIELD, ITEM_TABLES, META_COLUMNS, TOTP, VAR,
};
use super::vault_items::UrlMatch;
use libsql::Value;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use zeroize::Zeroizing;

/// Device setting with the `Marker` of a change that isn't checked yet
pub(super) const MARKER: &str = "vault_change";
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
    /// Read back, and it isn't all what it should be. The user decides what to do.
    NotVerified,
    /// Saved on the server, but this device couldn't read it back yet
    NotDownloaded,
    /// Read back, and only the master password can tell whether it is right
    NeedsPassword,
    /// The connection dropped, so it may or may not be saved
    Uncertain,
    /// It turned out that the server never got it. Nothing changed.
    Rejected,
    /// Not started: the user first has to accept what a copy can't bring back
    Incomplete,
}

impl ChangeState {
    fn is_final(self) -> bool {
        matches!(self, Self::Saved | Self::Verified | Self::Rejected | Self::Incomplete)
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum What {
    Missing,
    /// It isn't what it was
    Changed,
    /// The same, and it has a newer time, so it can be an edit
    Edited,
    /// A key or a link that should be back
    Link,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Difference {
    pub what: What,
    pub id: String,
    /// Not known for an item that is missing, or without the keys
    pub name: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct ChangeReport {
    pub state: ChangeState,
    pub reason: Option<String>,
    pub backup: Option<CopyInfo>,
    pub differs: Vec<Difference>,
    /// What a copy can't bring back, as text
    pub missing: Vec<String>,
}

impl ChangeReport {
    fn of(state: ChangeState) -> Self {
        Self { state, reason: None, backup: None, differs: Vec::new(), missing: Vec::new() }
    }
}

/// `updated_at` and a hash of everything in it, for each item.
type Digests = BTreeMap<String, (String, String)>;

/// The settings that say how a vault is protected, and what proves its password
#[derive(Serialize, Deserialize, Clone, PartialEq)]
struct Settings {
    format: i64,
    has_password: bool,
    salt: Option<String>,
    verifier: [Option<String>; 3],
    hint: Option<String>,
}

impl Settings {
    fn of(tables: &[Table]) -> Self {
        let config = VaultConfig::of(tables);
        let row = rows(tables, "vault_config").next();
        let column = |name: &str| row.as_ref().and_then(|row| row.text(name));
        Self {
            format: config.format(),
            has_password: config.has_password,
            salt: text(Some(config.salt)),
            verifier: ["verifier", "verifier_iv", "verifier_salt"].map(column),
            hint: config.hint,
        }
    }

    /// What `config_statement` writes.
    fn made_by(statement: &Statement, format: i64) -> Self {
        let value = |index: usize| text(Some(statement.1[index].clone()));
        Self {
            format,
            has_password: statement.1[0] == Value::Integer(1),
            hint: value(1),
            salt: value(2),
            verifier: [value(3), value(4), value(2)],
        }
    }
}

/// Kept on this device from before a change is sent until it was checked.
#[derive(Serialize, Deserialize)]
struct Marker {
    copy: String,
    is_committed: bool,
    old: Settings,
    /// What the change gives the vault. The server is only believed when it has this.
    target: Settings,
    /// `vault_config.updated_at`, which is another one for every change of the whole
    /// vault: it tells which of them the server has. A change stops when it isn't `from`.
    from: String,
    to: String,
    /// Put in place of `from` to stop a request that may still be on its way
    fence: Option<String>,
    expected: Expected,
    /// The unchecked change that a restore replaces. It comes back when the restore
    /// didn't happen.
    previous: Option<Box<Marker>>,
}

impl Marker {
    /// The version of the vault got another name, and nothing else changed.
    fn renamed(mut self, from: &str, to: &str) -> Self {
        for version in [&mut self.from, &mut self.to].into_iter().chain(self.fence.as_mut()) {
            if version == from {
                *version = to.to_string();
            }
        }
        self
    }
}

#[derive(Serialize, Deserialize)]
enum Expected {
    /// Hashes of decrypted items, which must not be readable: a short password
    /// could be guessed from one. A token that the new key opens.
    Contents(String),
    /// Hashes of the stored rows, for a restore
    Rows { items: Digests, links: Vec<Link> },
}

/// Never the same twice: the time, with a random part below a millisecond.
fn new_version() -> String {
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3f");
    format!("{now}{:06}Z", rand::rngs::OsRng.next_u32() % 1_000_000)
}

fn version_of(tables: &[Table]) -> String {
    let row = rows(tables, "vault_config").next();
    row.and_then(|row| row.text("updated_at")).unwrap_or_default()
}

/// Stop unless this is the version. Only a change of the whole vault makes a new one.
fn version_guard(version: &str) -> Statement {
    (
        "UPDATE vault_config SET updated_at = NULL WHERE updated_at IS NOT ?".to_string(),
        vec![Value::Text(version.to_string())],
    )
}

fn set_version(version: &str) -> Statement {
    (
        "UPDATE vault_config SET updated_at = ? WHERE id = 'singleton'".to_string(),
        vec![Value::Text(version.to_string())],
    )
}

/// A column of a row that links to the vault, and what it has after a restore.
#[derive(Serialize, Deserialize, Clone)]
struct Link {
    table: String,
    id: String,
    /// Shown when it is wrong
    name: String,
    column: String,
    value: Option<String>,
    /// It is a key that this computer has to be able to read
    opens: bool,
}

enum Applied {
    /// Saved, or without an answer
    Sent,
    /// Something changed since it was read, so nothing was written
    Outdated,
    Rejected(String),
}

type Outcome = (ChangeState, Option<&'static str>, Vec<Difference>);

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
    let is_whole = item.read(keys).is_some() && item.is_readable(keys);
    let whole = (is_whole, item.trusted_meta(keys), rest, fields, vars, totp, history);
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
                .filter(|(column, value)| **value != Value::Null && *column != "last_used_at")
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

/// Items that aren't what they should be. More of them than before is no loss.
fn differences(
    expected: &Digests,
    found: &Digests,
    items: &[StoredItem],
    keys: Option<&Keys>,
) -> Vec<Difference> {
    let what = |(id, (time, digest)): (&String, &(String, String))| {
        let what = match found.get(id) {
            None => What::Missing,
            Some((_, found)) if found == digest => return None,
            Some((found, _)) if found == time => What::Changed,
            Some(_) => What::Edited,
        };
        let item = items.iter().find(|item| item.id == *id);
        let name = item.zip(keys).and_then(|(item, keys)| item.trusted_meta(keys)).map(|m| m.name);
        Some(Difference { what, id: id.clone(), name })
    };
    expected.iter().filter_map(what).collect()
}

fn lost_links(expected: &[Link], tables: &[Table], keys: &[SecretKey]) -> Vec<Difference> {
    expected
        .iter()
        .filter(|link| {
            !rows(tables, &link.table).any(|row| {
                row.text("id").as_ref() == Some(&link.id) && row.text(&link.column) == link.value
                    && (!link.opens
                        || row.cipher("encrypted_data", "iv").is_some_and(|c| opens_with(&c, keys)))
            })
        })
        .map(|link| Difference {
            what: What::Link,
            id: link.id.clone(),
            name: Some(link.name.clone()),
        })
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
        let Some(secret) = secret else { return Ok(false) };
        if let Some(value) = secret.open(from) {
            let [data, iv] = to.encrypt_values(value.as_bytes(), &secret.place)?;
            rows.push(vec![Value::Text(id.to_string()), data, iv]);
            return Ok::<_, String>(true);
        }
        Ok(false)
    };
    for item in items {
        let mut parts = Parts::of(item);
        for field in &item.fields {
            let has_plain = field.plain.as_ref().is_some_and(|plain| !plain.is_empty());
            if from.is_sealed() && has_plain {
                if seal(&field.id, &field.encrypted, &mut sealed_fields)? {
                    let row = &sealed_fields[sealed_fields.len() - 1];
                    parts.replace(FIELD, &field.key, field.encrypted.as_ref(), &row[1..]);
                }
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
            parts.replace(FIELD, &field.key, field.encrypted.as_ref(), &row[1..]);
            fields.push(row);
        }
        for var in &item.vars {
            if seal(&var.id, &var.encrypted, &mut vars)? {
                let row = &vars[vars.len() - 1];
                parts.replace(VAR, &var.id, var.encrypted.as_ref(), &row[1..]);
            }
        }
        if let Some(totp) = &item.totp {
            if seal(&totp.id, &totp.encrypted, &mut totps)? {
                parts.replace(TOTP, "", totp.encrypted.as_ref(), &totps[totps.len() - 1][1..]);
            }
        }
        for entry in &item.history {
            seal(&entry.id, &entry.encrypted, &mut history)?;
        }
        if let Some(meta) = item.trusted_meta(from) {
            // Parts that don't belong together still don't afterwards
            let parts = match !from.is_sealed() || item.belongs_together(from) {
                true => parts.hash(item.deleted_at.as_deref()),
                false => String::new(),
            };
            let mut row = vec![Value::Text(item.id.clone())];
            row.extend(meta.values(&item.id, to, parts)?);
            if from.is_sealed() && item.has_plain_meta {
                row.truncate(3);
                sealed_metas.push(row);
            } else {
                metas.push(row);
            }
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

/// The tests end the process at each of these.
pub(super) fn step() {
    #[cfg(test)]
    super::db_replica::tests::step();
}

const NOT_THE_SAME: &str = "Not everything is what it should be.";

impl Expected {
    fn is_contents(&self) -> bool {
        matches!(self, Self::Contents(_))
    }
}

/// While the server can't be asked
fn unanswered(marker: &Marker) -> Outcome {
    match marker.is_committed {
        true => (
            ChangeState::NotDownloaded,
            Some("Saved on the sync server, but it can't be reached to check the result."),
            Vec::new(),
        ),
        false => (
            ChangeState::Uncertain,
            Some("The connection dropped, so the change may or may not be saved."),
            Vec::new(),
        ),
    }
}

// ─── Sending and checking ───────────────────────────────────────────

impl VaultState {
    async fn marker(&self, db: &DbState) -> Result<Option<Marker>, String> {
        match db.device_setting(MARKER).await {
            Ok(Some(json)) => serde_json::from_str(&json).map(Some).map_err(|e| e.to_string()),
            Ok(None) => Ok(None),
            Err(e) => {
                // `badami.db` is broken. A vault of format 1 opens without it, as in 1.20.
                let config = VaultConfig::of(&db.snapshot(&[("vault_config", "")], None).await?);
                if config.format() == 1 { Ok(None) } else { Err(e) }
            }
        }
    }

    pub(super) async fn is_marked(&self, db: &DbState) -> Result<bool, String> {
        Ok(self.marker(db).await?.is_some())
    }

    /// `refuse_pending` for callers that hold `writes`.
    pub(super) async fn refuse_marked(&self, db: &DbState) -> Result<(), String> {
        match self.is_marked(db).await? {
            true => Err(VAULT_PENDING.to_string()),
            false => Ok(()),
        }
    }

    /// The recovery copies of changes that aren't checked yet, newest first. A restore can
    /// have replaced one that comes back.
    pub(super) async fn unchecked_copies(&self, db: &DbState) -> Result<Vec<String>, String> {
        let marker = self.marker(db).await?;
        let chain = std::iter::successors(marker.as_ref(), |marker| marker.previous.as_deref());
        Ok(chain.map(|marker| marker.copy.clone()).collect())
    }

    async fn set_marker(&self, db: &DbState, marker: Option<&Marker>) -> Result<(), String> {
        let json = marker.map(|marker| serde_json::json!(marker).to_string());
        db.set_device_setting(MARKER, json.as_deref()).await?;
        let report = marker.map(|marker| self.report(marker, unanswered(marker)));
        self.inner()?.pending = report;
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
        step();
        self.set_marker(db, Some(marker)).await?;
        step();
        let session = Session::Unsettled(new_keys);
        let previous = std::mem::replace(&mut self.inner()?.session, session);
        #[cfg(test)]
        let start = std::time::Instant::now();
        let result = db.run_transaction(statements).await;
        #[cfg(test)]
        println!("sent in {:?}", start.elapsed());
        let error = match result {
            Ok(_) => {
                step();
                marker.is_committed = true;
                if let Err(e) = self.set_marker(db, Some(marker)).await {
                    // It still tells that the result has to be read
                    eprintln!("[vault] couldn't note that the change was saved: {e}");
                }
                step();
                return Ok(Applied::Sent);
            }
            Err(e) if e == MAYBE_SAVED => return Ok(Applied::Sent),
            Err(e) => e,
        };
        // The server can have done it and answered with an error all the same, such as when
        // something in between sent the request twice
        if is_synced(db).await && error != NOT_SAVED {
            let keys = match &self.inner()?.session {
                Session::Unsettled(keys) => keys.clone(),
                _ => None,
            };
            if self.settle(db, marker, keys.as_ref()).await?.0 != ChangeState::Rejected {
                return Ok(Applied::Sent);
            }
        }
        self.undo_marker(db, marker).await?;
        self.inner()?.session = previous;
        let is_outdated = ["vault_config.created_at", "vault_config.updated_at"]
            .iter()
            .any(|column| error.contains(column));
        Ok(if is_outdated { Applied::Outdated } else { Applied::Rejected(error) })
    }

    /// Make sure that a request which may still be on its way can't change the vault any
    /// more. Fails when the server doesn't confirm that, or has the change by now.
    async fn fence(&self, db: &DbState, marker: &mut Marker) -> Result<(), String> {
        let version = marker.fence.get_or_insert_with(new_version).clone();
        let pending = self.inner()?.pending.clone();
        // First, or this version would be unknown after a restart
        self.set_marker(db, Some(marker)).await?;
        self.inner()?.pending = pending;
        let statements = vec![settings_row(), version_guard(&marker.from), set_version(&version)];
        db.run_transaction(statements).await.map(|_| ())
    }

    /// Read what the server has, and compare it with what was sent.
    async fn settle(
        &self,
        db: &DbState,
        marker: &mut Marker,
        open: Option<&OpenKeys>,
    ) -> Result<Outcome, String> {
        let not_verified = |reason| Ok((ChangeState::NotVerified, Some(reason), Vec::new()));
        for _ in 0..2 {
            // Without the replica, `badami.db` shows a vault from before sync
            if db.is_stale_copy().await || db.pull_latest().await.is_err() {
                return Ok(unanswered(marker));
            }
            let tables = self.read_all(db).await?;
            let (now, version) = (Settings::of(&tables), version_of(&tables));
            if version == marker.to {
                return match now == marker.target {
                    true => self.compare(marker, &tables, open).await,
                    false => not_verified("The settings of the vault aren't what this change gave it."),
                };
            }
            if now != marker.old || (version != marker.from && Some(&version) != marker.fence.as_ref()) {
                return not_verified("The vault on the sync server isn't the one that this change made.");
            }
            if marker.is_committed {
                return not_verified("The sync server saved this change, and doesn't have it any more.");
            }
            if version != marker.from || !is_synced(db).await {
                let reason = "The sync server never got the change.";
                return Ok((ChangeState::Rejected, Some(reason), Vec::new()));
            }
            // This proves nothing yet: the server can still be busy with the request
            if let Err(e) = self.fence(db, marker).await {
                eprintln!("[vault] the last change can still arrive: {e}");
            }
        }
        Ok(unanswered(marker))
    }

    /// Compare a vault that has the version and the settings of the change.
    async fn compare(
        &self,
        marker: &Marker,
        tables: &[Table],
        open: Option<&OpenKeys>,
    ) -> Result<Outcome, String> {
        let differs = match &marker.expected {
            Expected::Rows { items, links } => {
                let mut differs = differences(items, &row_digests(tables), &[], None);
                let mut keys = Vec::new();
                if links.iter().any(|link| link.opens) {
                    keys = self.recovery_keys(tables, &[]).await?;
                }
                differs.extend(lost_links(links, tables, &keys));
                differs
            }
            Expected::Contents(token) => {
                let not_verified =
                    |reason| Ok((ChangeState::NotVerified, Some(reason), Vec::new()));
                let Some(open) = open else {
                    return match marker.target.has_password {
                        true => Ok((ChangeState::NeedsPassword, None, Vec::new())),
                        false => not_verified(
                            "The key of this computer is gone, so the result can't be checked.",
                        ),
                    };
                };
                if marker.target.has_password
                    && !VaultConfig::of(tables).is_verified_by(&open.key)
                {
                    return not_verified("Your master password couldn't open this vault later.");
                }
                let mut keys = vec![open.key.clone()];
                keys.extend(open.computer_keys.iter().cloned());
                let keys = Keys { keys, format: marker.target.format };
                let expected: Option<Digests> = Secret::from_token(token)
                    .and_then(|secret| secret.open(&keys))
                    .and_then(|json| serde_json::from_str(&json).ok());
                let Some(expected) = expected else {
                    return not_verified("Badami can't compare it with the vault from before.");
                };
                let items = items(tables);
                differences(&expected, &content_digests(&items, &keys), &items, Some(&keys))
            }
        };
        Ok(match differs.is_empty() {
            true => (ChangeState::Verified, None, differs),
            false => (ChangeState::NotVerified, Some(NOT_THE_SAME), differs),
        })
    }

    /// After a change that didn't happen: forget it. The one that it was going to replace
    /// is back then, and this returns true.
    async fn undo_marker(&self, db: &DbState, marker: &mut Marker) -> Result<bool, String> {
        let previous = marker.previous.take().map(|previous| match &marker.fence {
            Some(fence) => previous.renamed(&marker.from, fence),
            None => *previous,
        });
        self.set_marker(db, previous.as_ref()).await?;
        Ok(previous.is_some())
    }

    /// `settle`, and what follows from it. Returns the keys that open the vault after a
    /// verified change. In every other case but `Rejected` the marker stays, and then the
    /// one that it replaced is back.
    async fn settle_change(
        &self,
        db: &DbState,
        marker: &mut Marker,
        open: Option<OpenKeys>,
    ) -> Result<(ChangeReport, Option<OpenKeys>), String> {
        self.inner()?.session = Session::Unsettled(open.clone());
        let open = match open {
            None if !marker.target.has_password => {
                let key = self.stored_device_key()?;
                let computer_keys = self.computer_keys().await?;
                key.map(|key| OpenKeys { key, computer_keys })
            }
            open => open,
        };
        let outcome = self.settle(db, marker, open.as_ref()).await?;
        let (state, _, _) = outcome;
        step();
        let report = self.report(marker, outcome);
        if state == ChangeState::Verified {
            // What was asked for, and never what the server says
            self.remember(db, marker.target.format, marker.target.has_password).await?;
            step();
        }
        if state.is_final() {
            let is_open = match state {
                ChangeState::Rejected => self.undo_marker(db, marker).await?,
                _ => {
                    self.set_marker(db, None).await?;
                    false
                }
            };
            step();
            self.inner()?.session = match is_open {
                true => Session::Unsettled(None),
                false => Session::Uninitialised,
            };
            return Ok((report, open.filter(|_| state == ChangeState::Verified)));
        }
        let mut inner = self.inner()?;
        inner.session = Session::Unsettled(open);
        inner.pending = Some(report.clone());
        drop(inner);
        Ok((report, None))
    }

    /// Open the vault that a verified change made.
    async fn open_target(
        &self,
        db: &DbState,
        marker: &Marker,
        open: OpenKeys,
    ) -> Result<Option<VaultStatus>, String> {
        let tables = db.snapshot(&[("vault_config", "")], None).await?;
        // Something else can have changed it since
        if Settings::of(&tables) != marker.target || version_of(&tables) != marker.to {
            return Ok(None);
        }
        let config = VaultConfig::of(&tables);
        self.start_session(db, Some(open), config).await.map(Some)
    }

    /// Before the vault is opened: look how a change ended that wasn't checked yet.
    /// `None` when the vault can be opened as usual.
    pub(super) async fn resume_change(&self, db: &DbState) -> Result<Option<VaultStatus>, String> {
        // More than one when a restore didn't replace the change from before it
        while let Some(mut marker) = self.marker(db).await? {
            let open = match &self.inner()?.session {
                Session::Unsettled(open) => open.clone(),
                _ => None,
            };
            let (report, open) = self.settle_change(db, &mut marker, open).await?;
            if !report.state.is_final() {
                return self.status().map(Some);
            }
            if let Some(open) = open.filter(|_| marker.expected.is_contents()) {
                return self.open_target(db, &marker, open).await;
            }
        }
        Ok(None)
    }

    pub(super) fn pending_change(&self) -> Result<Option<ChangeReport>, String> {
        Ok(self.inner()?.pending.clone())
    }

    /// For callers that got a password or a key: look first whether it is of any use.
    /// Returns the state when there is nothing left to unlock.
    pub(super) async fn wants_key(&self, db: &DbState) -> Result<Option<VaultStatus>, String> {
        if !self.is_marked(db).await? {
            return Ok(None);
        }
        let status = self.init_locked(db).await?;
        if !status.is_locked {
            return Ok(Some(status));
        }
        let state = self.inner()?.pending.as_ref().map(|report| report.state);
        match state {
            None | Some(ChangeState::NeedsPassword) => Ok(None),
            Some(_) => Err(VAULT_PENDING.to_string()),
        }
    }

    fn report(&self, marker: &Marker, (state, reason, differs): Outcome) -> ChangeReport {
        ChangeReport {
            reason: reason.map(str::to_string),
            backup: self.copy_info(&marker.copy, marker.target.salt.as_deref()),
            differs,
            ..ChangeReport::of(state)
        }
    }

    /// Check a change that was sent, and open the vault with its keys.
    pub(super) async fn finish(
        &self,
        db: &DbState,
        open: Option<OpenKeys>,
    ) -> Result<ChangeReport, String> {
        let mut marker = self.marker(db).await?.ok_or("There is nothing left to check.")?;
        let (report, open) = self.settle_change(db, &mut marker, open).await?;
        if report.state.is_final() {
            let status = match open.filter(|_| marker.expected.is_contents()) {
                Some(open) => self.open_target(db, &marker, open).await?,
                None => None,
            };
            if status.is_none() {
                Box::pin(self.init_locked(db)).await?;
            }
        }
        self.notify();
        Ok(report)
    }

    /// The user takes the vault as it is, though the check found differences. The
    /// recovery copy stays.
    pub(super) async fn accept_change(&self, db: &DbState) -> Result<(), String> {
        let _guard = self.writes.lock().await;
        let marker = self.marker(db).await?.ok_or("There is nothing left to check.")?;
        // As the user was shown it, and not as it may be by now
        let state = self.inner()?.pending.as_ref().map(|report| report.state);
        if state != Some(ChangeState::NotVerified) {
            return Err(VAULT_PENDING.to_string());
        }
        let tables = db.snapshot(&[("vault_config", "")], None).await?;
        // Any other vault still has to be as protected as this device knows it
        if Settings::of(&tables) == marker.target {
            self.remember(db, marker.target.format, marker.target.has_password).await?;
        }
        self.set_marker(db, None).await?;
        self.inner()?.session = Session::Uninitialised;
        let result = self.init_locked(db).await;
        self.notify();
        result.map(|_| ())
    }

    async fn read_all(&self, db: &DbState) -> Result<Vec<Table>, String> {
        let item_tables = ITEM_TABLES.map(|table| (table, ""));
        db.snapshot(&[&item_tables[..], &COPIED_TABLES[..]].concat(), None).await
    }

    async fn write_copy(
        &self,
        tables: Vec<Table>,
        computer_keys: Vec<SecretKey>,
        label: Label,
        password: &str,
    ) -> Result<CopyInfo, String> {
        let (dir, copy) = (self.copies_dir()?, Copy { tables, computer_keys });
        let password = Zeroizing::new(password.to_string());
        tokio::task::spawn_blocking(move || {
            let info = vault_copies::write(&dir, &copy, label, &password)?;
            // What this computer can read has to be readable with the file alone
            let (saved, _) = vault_copies::open(&dir, &info.id, &password)?;
            let is_complete = device_key_rows(&copy.tables)
                .zip(device_key_rows(&saved.tables))
                .all(|(row, saved_row)| {
                    !opens_with(&row, &copy.computer_keys)
                        || opens_with(&saved_row, &saved.computer_keys)
                });
            match is_complete {
                true => Ok(info),
                false => {
                    let _ = std::fs::remove_file(dir.join(&info.id));
                    Err("The copy of your vault can't open every key, so nothing was changed."
                        .to_string())
                }
            }
        })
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
            return Ok(ChangeReport::of(ChangeState::Saved));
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
        self.refuse_marked(db).await?;
        for attempt in 1..=ATTEMPTS {
            self.progress("pull", attempt);
            db.pull_latest().await?;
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
            let computer_keys = self.recovery_keys(&tables, &[key.clone()]).await?;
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
            let open = OpenKeys { key: new_key.clone(), computer_keys: computer_keys.clone() };
            let format = if new_salt.is_some() { FORMAT } else { 1 };
            let to = Keys { keys: vec![new_key], format };

            let (from_version, to_version) = (version_of(&tables), new_version());
            let mut statements =
                vec![settings_row(), config_guard(&config), version_guard(&from_version)];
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
            let settings = config_statement(password, new_hint.clone())?;
            let target = Settings::made_by(&settings, format);
            statements.push(settings);
            statements.push(set_version(&to_version));
            statements.push((
                "UPDATE vault_config SET format = ? WHERE id = 'singleton'".to_string(),
                vec![Value::Integer(format)],
            ));
            if is_synced(db).await {
                check_size(&statements)?;
            }

            self.progress("copy", attempt);
            let old = Settings::of(&tables);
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
                true => (new_hint, target.salt.clone()),
                false => (config.hint.clone(), old.salt.clone()),
            };
            let label = Label {
                reason,
                items: old_items.len(),
                password_hint: copy_hint,
                salt: copy_salt,
                is_unopened: false,
            };
            let copy = self.write_copy(tables, computer_keys, label, &copy_password).await?;

            self.progress("convert", attempt);
            let digests = serde_json::json!(content_digests(&old_items, &from)).to_string();
            let place = Place::digests();
            let cipher = to.encrypt(digests.as_bytes(), &place)?;
            let mut marker = Marker {
                copy: copy.id,
                is_committed: false,
                old,
                target,
                from: from_version,
                to: to_version,
                fence: None,
                previous: None,
                expected: Expected::Contents(Secret { cipher, place }.token()),
            };
            match self.apply(db, &mut marker, statements, Some(open.clone())).await? {
                Applied::Outdated => continue,
                Applied::Rejected(e) => return Err(e),
                Applied::Sent => {}
            }
            self.forget_biometrics(db).await;
            self.forget_dropped_password()?;
            self.replica_tried.store(false, std::sync::atomic::Ordering::Relaxed);
            self.progress("verify", attempt);
            return self.finish(db, Some(open)).await;
        }
        Err(ROWS_CHANGED.to_string())
    }

    /// Look again at a change whose result wasn't known.
    pub(super) async fn check_change(&self, db: &DbState) -> Result<ChangeReport, String> {
        let _guard = self.writes.lock().await;
        let open = match &self.inner()?.session {
            Session::Unsettled(open) => open.clone(),
            _ => None,
        };
        self.finish(db, open).await
    }

    // ── Restoring ───────────────────────────────────────────────────

    /// Make the vault exactly what it is in a copy. What it is now becomes a copy
    /// first, with the same password. `accepted` is what the user was told can't come
    /// back. With anything else of that kind nothing is changed.
    ///
    /// This is also the way out of a change that isn't checked: its marker stays until
    /// that of the restore takes its place. `new_device_key` is the consent to go on
    /// without a lost key of this computer.
    pub(super) async fn restore(
        &self,
        db: &DbState,
        id: &str,
        password: &str,
        accepted: &[String],
        new_device_key: bool,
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
        let copy = self.with_own_device_key(db, copy, new_device_key).await?;
        if new_config.format() > FORMAT || new_config.format.is_none() {
            return Err("This copy is from another version of Badami.".to_string());
        }
        for attempt in 1..=ATTEMPTS {
            self.progress("pull", attempt);
            if db.is_stale_copy().await {
                return Err("The synced vault can't be opened now, so nothing was changed. Check \
                            your connection and try again."
                    .to_string());
            }
            db.pull_latest().await?;
            let mut previous = self.marker(db).await?;
            if let Some(marker) = &mut previous {
                // Its request must not arrive between reading and writing
                let state = self.settle(db, marker, None).await?.0;
                if matches!(state, ChangeState::Uncertain | ChangeState::NotDownloaded) {
                    return Err("The sync server didn't answer, so nothing was changed. Try again."
                        .to_string());
                }
            }
            let present = self.read_all(db).await?;
            let config = VaultConfig::of(&present);
            if config.format.is_none() {
                return Err(NOT_MIGRATED.to_string());
            }
            if new_config.format() == 1 && !new_config.has_password && is_synced(db).await
                // The server can say that there is none
                && (config.has_password || self.knows_password(db).await?)
            {
                return Err("This copy is from before the vault had a master password, and your \
                            other devices couldn't read it. Turn off sync first."
                    .to_string());
            }
            let is_unopened = previous.is_some();
            let computer_keys = match self.recovery_keys(&present, &[]).await {
                // Nobody may be able to open this vault, so it is kept as it is
                Err(_) if is_unopened => self.computer_keys().await?,
                keys => keys?,
            };
            let to = new_version();
            let Restore { statements, expected, missing } =
                restore_statements(db, &copy, &present, &config, &computer_keys, &to).await?;
            if missing.iter().any(|text| !accepted.contains(text)) {
                return Ok(ChangeReport { missing, ..ChangeReport::of(ChangeState::Incomplete) });
            }
            if is_synced(db).await {
                check_size(&statements)?;
            }
            self.progress("copy", attempt);
            let saved_label = Label {
                reason: Reason::Restore,
                items: rows(&present, "credentials").count(),
                password_hint: label.password_hint.clone(),
                salt: label.salt.clone(),
                is_unopened,
            };
            let (old, from) = (Settings::of(&present), version_of(&present));
            let saved = self.write_copy(present, computer_keys, saved_label, password).await?;
            self.progress("convert", attempt);
            let mut marker = Marker {
                copy: saved.id,
                is_committed: false,
                old,
                target: Settings::of(&copy),
                from,
                to,
                fence: None,
                expected,
                previous: previous.map(Box::new),
            };
            match self.apply(db, &mut marker, statements, None).await? {
                Applied::Outdated => continue,
                Applied::Rejected(e) => return Err(e),
                Applied::Sent => {}
            }
            self.forget_biometrics(db).await;
            self.progress("verify", attempt);
            return self.finish(db, None).await;
        }
        Err(ROWS_CHANGED.to_string())
    }

    /// The tables of a copy. Rows that need the device key of a computer that isn't
    /// this one, or of before it was lost, get the present one.
    async fn with_own_device_key(
        &self,
        db: &DbState,
        copy: Copy,
        new_device_key: bool,
    ) -> Result<Vec<Table>, String> {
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
                    let key = match self.device_key(db).await {
                        Err(e) if e == DEVICE_KEY_MISSING && new_device_key => {
                            self.new_device_key()?
                        }
                        key => key?,
                    };
                    to = Some(Keys { keys: vec![key], format: 1 });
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
    /// Returns whether its addresses can be from another version of the item. The
    /// password then isn't filled on any of them until the user allows it.
    pub(super) async fn repair(&self, db: &DbState, id: &str) -> Result<bool, String> {
        self.ensure_open(db).await?;
        let guard = self.writes.lock().await;
        let (keys, config_guard) = self.write_session()?;
        let tables = read_tables(db, Some(id)).await?;
        let item = items(&tables).pop().ok_or("This item doesn't exist any more.")?;
        let mut meta: Meta = item.trusted_meta(&keys).ok_or(DAMAGED)?;
        let is_mixed = keys.is_sealed() && !item.belongs_together(&keys);
        if is_mixed {
            meta.urls.iter_mut().for_each(|entry| entry.r#match = UrlMatch::Never);
        }
        let lost = |secret: &Option<Secret>| {
            secret.as_ref().is_none_or(|secret| secret.open(&keys).is_none())
        };
        let mut parts = Parts::default();
        let mut statements = vec![config_guard];
        statements.extend(guards(&tables, Some(id)));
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
        for field in &item.fields {
            match field.value(&keys).is_some() || is_good(field) {
                true => parts.add(FIELD, &field.key, field.sensitive, field.encrypted.as_ref()),
                false => remove("credential_fields", &field.id),
            }
        }
        for var in &item.vars {
            match lost(&var.encrypted) {
                false => parts.add(VAR, &var.id, true, var.encrypted.as_ref()),
                true => remove("credential_env_vars", &var.id),
            }
        }
        let lost_totp = item.totp.as_ref().filter(|totp| lost(&totp.encrypted));
        match (&item.totp, lost_totp) {
            (_, Some(totp)) => remove("credential_totp", &totp.id),
            (Some(totp), None) => parts.add(TOTP, "", true, totp.encrypted.as_ref()),
            (None, None) => {}
        }
        let mut row = vec![Value::Text(item.id.clone())];
        row.extend(meta.values(&item.id, &keys, parts.hash(item.deleted_at.as_deref()))?);
        statements.extend(update_rows("credentials", &META_COLUMNS, &[row]));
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
        Ok(is_mixed && !meta.urls.is_empty())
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
struct Restore {
    statements: Vec<Statement>,
    expected: Expected,
    /// What can't come back, as text for the user
    missing: Vec<String>,
}

/// What a row of a linked table is called in a text
fn row_name(table: &str, row: &Row<'_>) -> String {
    let (kind, column) = match table {
        "pem_keys" => ("SSH key", "alias"),
        "server_credentials" => ("server", "name"),
        "db_connections" => ("database", "name"),
        "api_requests" => ("API request", "name"),
        "credentials" => ("item", "type"),
        _ => ("API variable", "var_key"),
    };
    format!("{kind} \"{}\"", row.text(column).unwrap_or_default())
}

/// What a column points to, in a text
fn target_name(parent: &str) -> &str {
    match parent {
        "projects" => "project",
        "pem_keys" => "SSH key",
        "server_credentials" => "server",
        "api_folders" => "folder",
        "credentials" => "item",
        _ => "collection",
    }
}

async fn restore_statements(
    db: &DbState,
    copy: &[Table],
    present: &[Table],
    config: &VaultConfig,
    computer_keys: &[SecretKey],
    version: &str,
) -> Result<Restore, String> {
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
    let mut missing = Vec::new();
    let mut expected_links = Vec::new();

    // What uses an item that the copy doesn't have
    let gone: Vec<String> = ids_in(present, "credentials")
        .difference(&parents["credentials"])
        .map(|id| format!("CRED:{id}:"))
        .collect();
    for (name, _) in LINKED {
        for row in rows(present, name) {
            let is_cut = row.values.iter().any(|value| match value {
                Value::Text(text) => gone.iter().any(|link| {
                    link[5..link.len() - 1] == **text || text.contains(link.as_str())
                }),
                _ => false,
            });
            if is_cut {
                missing.push(format!(
                    "The {} uses an item that isn't in this copy, and loses it.",
                    row_name(name, &row)
                ));
            }
        }
    }

    let mut statements =
        vec![settings_row(), config_guard(config), version_guard(&version_of(present))];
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
            let mut without = 0;
            for row in &mut then.rows {
                let Some(value) = project.map(|index| &mut row[index]) else { continue };
                if text(Some(value.clone())).is_some_and(|id| !parents["projects"].contains(&id)) {
                    *value = Value::Null;
                    without += 1;
                }
            }
            if without > 0 {
                missing.push(format!(
                    "{without} {} to a project that was deleted, and will have none.",
                    if without == 1 { "item belongs" } else { "items belong" }
                ));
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
        let mut added = Vec::new();
        let mut relink: BTreeMap<&str, Vec<Vec<Value>>> = BTreeMap::new();
        for row in rows(copy, name) {
            let Some(id) = row.text("id") else { continue };
            let label = row_name(name, &row);
            let reads = |row: &Row<'_>| {
                name == "pem_keys"
                    && row.cipher("encrypted_data", "iv").is_some_and(|c| opens_with(&c, computer_keys))
            };
            let opens = reads(&row);
            let mut expect = |column: &str, value: Option<String>| {
                expected_links.push(Link {
                    table: name.to_string(),
                    id: id.clone(),
                    name: label.clone(),
                    column: column.to_string(),
                    value,
                    opens,
                });
            };
            let present_row = rows(present, name).find(|row| row.text("id").as_ref() == Some(&id));
            if present_row.is_some_and(|row| opens && !reads(&row)) {
                expect("iv", row.text("iv"));
                statements.push((
                    "UPDATE pem_keys SET encrypted_data = ?, iv = ? WHERE id = ?".to_string(),
                    vec![row.value("encrypted_data"), row.value("iv"), Value::Text(id.clone())],
                ));
            }
            if present_ids.contains(&id) {
                for (column, parent, _) in links {
                    let Some(target) = row.text(column) else { continue };
                    let came_back = parents.get(parent).is_some_and(|ids| ids.contains(&target))
                        && !known_before(parent).contains(&target)
                        && *parent != "projects"
                        && !parent.starts_with("api_");
                    let now = rows(present, name).find(|row| row.text("id").as_ref() == Some(&id));
                    let is_cut = now.is_some_and(|row| row.text(column).is_none());
                    if came_back && is_cut {
                        expect(column, Some(target.clone()));
                        let link = vec![Value::Text(id.clone()), Value::Text(target)];
                        relink.entry(column).or_default().push(link);
                    }
                }
                continue;
            }
            let has_parent = |column: &str, parent: &str| {
                row.text(column).is_none_or(|id| parents.get(parent).is_some_and(|p| p.contains(&id)))
            };
            if row.text("alias").is_some_and(|alias| aliases.contains(&alias)) {
                missing.push(format!(
                    "The {label} can't come back, because another key has that name now."
                ));
                continue;
            }
            let lost: Vec<_> = links.iter().filter(|(column, parent, _)| !has_parent(column, parent)).collect();
            if let Some((_, parent, _)) = lost.iter().find(|(_, _, needed)| *needed) {
                missing.push(format!(
                    "The {label} can't come back, because its {} was deleted.",
                    if *parent == "api_environments" { "environment" } else { "collection" }
                ));
                continue;
            }
            for (_, parent, _) in &lost {
                missing.push(format!(
                    "The {label} comes back without its {}.",
                    target_name(parent)
                ));
            }
            for (column, parent, _) in links {
                expect(column, row.text(column).filter(|_| has_parent(column, parent)));
            }
            if *name == *"pem_keys" {
                expect("iv", row.text("iv"));
            }
            added.push(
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
        statements.extend(insert_rows(name, &columns, added, ""));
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
    statements.push(set_version(version));
    missing.dedup();
    let expected = Expected::Rows {
        items: row_digests(&expected),
        links: expected_links,
    };
    Ok(Restore { statements, expected, missing })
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
    accepted: Vec<String>,
    new_device_key: bool,
    db: Db<'_>,
    state: Vault<'_>,
) -> Result<ChangeReport, String> {
    let password = Zeroizing::new(password);
    state.restore(&db, &id, &password, &accepted, new_device_key).await
}

/// Read the server again after a change whose result wasn't known.
#[tauri::command]
pub async fn vault_check_change(db: Db<'_>, state: Vault<'_>) -> Result<ChangeReport, String> {
    state.check_change(&db).await
}

/// The change that still has to be checked. Known after `vault_init`.
#[tauri::command]
pub fn vault_pending_change(state: Vault<'_>) -> Result<Option<ChangeReport>, String> {
    state.pending_change()
}

/// Go on with the vault as it is, though the check found differences.
#[tauri::command]
pub async fn vault_accept_change(db: Db<'_>, state: Vault<'_>) -> Result<(), String> {
    state.accept_change(&db).await
}

#[tauri::command]
pub async fn credential_repair(
    id: String,
    db: Db<'_>,
    state: Vault<'_>,
) -> Result<bool, String> {
    state.repair(&db, &id).await
}

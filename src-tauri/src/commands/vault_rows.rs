//! Items as they are stored, in either format of the vault.
//!
//! Format 1 is what Badami 1.20 reads and writes: plain names, and values
//! encrypted without saying where they belong. In format 2 everything that tells
//! something about an item is encrypted, and bound to its `Place`: a value that
//! was moved to another row, field or table doesn't open.

use super::db::{DbState, Table};
use super::vault::{decrypt_bytes, encrypt_bytes, SecretKey, Statement};
use super::totp::TotpInput;
use super::vault_items::{ItemUrl, UrlMatch};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use libsql::Value;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use zeroize::Zeroizing;

/// The tables that hold items
pub const ITEM_TABLES: [&str; 5] = [
    "credentials",
    "credential_fields",
    "credential_totp",
    "credential_env_vars",
    "credential_history",
];

pub const DAMAGED: &str = "This item has data that Badami didn't write, or that can't be read. \
    Open it in Credentials to restore or repair it.";

// ─── Encryption ─────────────────────────────────────────────────────

/// Where a value belongs. Format 2 encrypts with it as associated data.
#[derive(Serialize, Deserialize, Clone)]
pub struct Place {
    table: String,
    /// The credential, or the row of `vault_config`
    owner: String,
    key: String,
    purpose: String,
}

impl Place {
    fn new(table: &str, owner: &str, key: &str, purpose: &str) -> Self {
        let [table, owner, key, purpose] = [table, owner, key, purpose].map(str::to_string);
        Self { table, owner, key, purpose }
    }

    pub fn meta(id: &str) -> Self {
        Self::new("credentials", id, "", "meta")
    }

    /// `sensitive` counts too: text that isn't a secret is shown right away.
    pub fn field(id: &str, key: &str, sensitive: bool) -> Self {
        let purpose = if sensitive { "secret" } else { "text" };
        Self::new("credential_fields", id, key, purpose)
    }

    pub fn var(id: &str, var_id: &str, name: &str) -> Self {
        let key = serde_json::json!([var_id, name]).to_string();
        Self::new("credential_env_vars", id, &key, "secret")
    }

    pub fn totp(id: &str) -> Self {
        Self::new("credential_totp", id, "", "secret")
    }

    pub fn history(id: &str, entry_id: &str, field_key: &str) -> Self {
        let key = serde_json::json!([entry_id, field_key]).to_string();
        Self::new("credential_history", id, &key, "secret")
    }

    pub fn verifier() -> Self {
        Self::new("vault_config", "singleton", "", "verifier")
    }

    /// Not in a table: what an unfinished change has to be checked against
    pub fn digests() -> Self {
        Self::new("device_settings", "vault_change", "", "digests")
    }

    fn bytes(&self) -> Vec<u8> {
        let Self { table, owner, key, purpose } = self;
        serde_json::json!(["badami-vault", 2, table, owner, key, purpose]).to_string().into_bytes()
    }
}

/// An encrypted value and its iv
#[derive(Clone, PartialEq)]
pub struct Cipher {
    pub data: Vec<u8>,
    pub iv: Vec<u8>,
}

impl Cipher {
    /// `data` and `iv` as they are stored: base64 in format 2, which takes a third
    /// of the space of the lists in format 1.
    pub fn values(&self, format: i64) -> [Value; 2] {
        [&self.data, &self.iv].map(|bytes| match format {
            2 => Value::Text(STANDARD.encode(bytes)),
            _ => super::vault::bytes_to_value(bytes),
        })
    }
}

/// The keys of the open vault, and how it stores things.
pub struct Keys {
    /// The first one encrypts. Format 1 can also have rows with the others.
    pub keys: Vec<SecretKey>,
    pub format: i64,
}

impl Keys {
    pub fn is_sealed(&self) -> bool {
        self.format == 2
    }

    pub fn open(&self, cipher: &Cipher, place: &Place) -> Option<Zeroizing<Vec<u8>>> {
        let Cipher { data, iv } = cipher;
        match self.is_sealed() {
            true => decrypt_bytes(data, iv, self.keys.first()?, &place.bytes()),
            false => self.keys.iter().find_map(|key| decrypt_bytes(data, iv, key, b"")),
        }
    }

    pub fn encrypt(&self, plaintext: &[u8], place: &Place) -> Result<Cipher, String> {
        let key = self.keys.first().ok_or("The vault isn't open.")?;
        let bound = if self.is_sealed() { place.bytes() } else { Vec::new() };
        let (data, iv) = encrypt_bytes(plaintext, key, &bound)?;
        Ok(Cipher { data, iv })
    }

    /// `encrypt`, as the two values to store.
    pub fn encrypt_values(&self, plaintext: &[u8], place: &Place) -> Result<[Value; 2], String> {
        Ok(self.encrypt(plaintext, place)?.values(self.format))
    }
}

/// An encrypted value that knows its place.
#[derive(Clone)]
pub struct Secret {
    pub cipher: Cipher,
    pub place: Place,
}

impl Secret {
    /// `None` when it was encrypted with another key, or for another place.
    pub fn open(&self, keys: &Keys) -> Option<Zeroizing<String>> {
        let mut bytes = keys.open(&self.cipher, &self.place)?;
        String::from_utf8(std::mem::take(&mut *bytes)).ok().map(Zeroizing::new)
    }

    /// AES-GCM adds 16 bytes to the text.
    pub fn is_blank(&self) -> bool {
        self.cipher.data.len() <= 16
    }

    /// Still encrypted, for the windows of Badami. Only `from_token` reads it.
    pub fn token(&self) -> String {
        let Cipher { data, iv } = &self.cipher;
        let parts = (&self.place, STANDARD.encode(data), STANDARD.encode(iv));
        STANDARD.encode(serde_json::json!(parts).to_string())
    }

    pub fn from_token(token: &str) -> Option<Self> {
        let json = STANDARD.decode(token).ok()?;
        let (place, data, iv): (Place, String, String) = serde_json::from_slice(&json).ok()?;
        let cipher = Cipher { data: STANDARD.decode(data).ok()?, iv: STANDARD.decode(iv).ok()? };
        Some(Self { cipher, place })
    }
}

/// The secrets of an item, as they are stored. A hash of all of them is encrypted
/// with the names: a single part of an older version of the item doesn't fit then,
/// such as an old address next to the present password.
#[derive(Default)]
pub struct Parts(Vec<Part>);

type Part = (&'static str, String, bool, Vec<u8>, Vec<u8>);

pub const FIELD: &str = "field";
pub const VAR: &str = "var";
pub const TOTP: &str = "totp";

impl Parts {
    pub fn of(item: &StoredItem) -> Self {
        let mut parts = Self::default();
        for field in &item.fields {
            parts.add(FIELD, &field.key, field.sensitive, field.encrypted.as_ref());
        }
        for var in &item.vars {
            parts.add(VAR, &var.id, true, var.encrypted.as_ref());
        }
        if let Some(totp) = &item.totp {
            parts.add(TOTP, "", true, totp.encrypted.as_ref());
        }
        parts
    }

    pub fn add(&mut self, kind: &'static str, key: &str, sensitive: bool, secret: Option<&Secret>) {
        let (data, iv) =
            secret.map(|s| (s.cipher.data.clone(), s.cipher.iv.clone())).unwrap_or_default();
        self.0.push((kind, key.to_string(), sensitive, data, iv));
    }

    /// Add a secret from the values that are going to be stored.
    pub fn add_values(&mut self, kind: &'static str, key: &str, sensitive: bool, values: &[Value]) {
        let [data, iv] = [0, 1].map(|i| super::vault::value_to_bytes(values[i].clone()));
        self.0.push((kind, key.to_string(), sensitive, data, iv));
    }

    pub fn remove(&mut self, kind: &str, is_removed: impl Fn(&str) -> bool) {
        self.0.retain(|part| part.0 != kind || !is_removed(&part.1));
    }

    /// The same secret, encrypted again.
    pub fn replace(&mut self, kind: &str, key: &str, old: Option<&Secret>, values: &[Value]) {
        let (old_data, old_iv) =
            old.map(|s| (&s.cipher.data[..], &s.cipher.iv[..])).unwrap_or_default();
        let is_old =
            |part: &&mut Part| part.0 == kind && part.1 == key && part.3 == old_data && part.4 == old_iv;
        if let Some(part) = self.0.iter_mut().find(is_old) {
            [part.3, part.4] = [0, 1].map(|i| super::vault::value_to_bytes(values[i].clone()));
        }
    }

    /// Whether the item is in the trash counts too, or a login could come back.
    pub fn hash(mut self, deleted_at: Option<&str>) -> String {
        self.0.sort();
        let whole = serde_json::to_vec(&(deleted_at, &self.0)).unwrap_or_default();
        STANDARD.encode(Sha256::digest(whole))
    }
}

// ─── Rows ───────────────────────────────────────────────────────────

pub fn text(value: Option<Value>) -> Option<String> {
    match value {
        Some(Value::Text(text)) => Some(text),
        Some(Value::Integer(number)) => Some(number.to_string()),
        Some(Value::Real(number)) => Some(number.to_string()),
        _ => None,
    }
}

/// A row by the names of its columns. Columns that a migration still has to add
/// are NULL.
pub struct Row<'a> {
    pub table: &'a Table,
    pub values: &'a [Value],
}

impl Row<'_> {
    pub fn value(&self, column: &str) -> Value {
        let index = self.table.columns.iter().position(|name| name == column);
        index.map_or(Value::Null, |index| self.values[index].clone())
    }

    pub fn text(&self, column: &str) -> Option<String> {
        text(Some(self.value(column)))
    }

    fn required(&self, column: &str) -> String {
        self.text(column).unwrap_or_default()
    }

    pub fn integer(&self, column: &str) -> Option<i64> {
        match self.value(column) {
            Value::Integer(number) => Some(number),
            Value::Real(number) => Some(number as i64),
            Value::Text(text) => text.parse().ok(),
            _ => None,
        }
    }

    /// `None` when there is no encrypted value.
    pub fn cipher(&self, data: &str, iv: &str) -> Option<Cipher> {
        let data = self.value(data);
        (data != Value::Null).then(|| Cipher {
            data: super::vault::value_to_bytes(data),
            iv: super::vault::value_to_bytes(self.value(iv)),
        })
    }
}

pub fn rows<'a>(tables: &'a [Table], name: &str) -> impl Iterator<Item = Row<'a>> {
    let table = tables.iter().find(|table| table.name == name);
    table.into_iter().flat_map(|table| {
        table.rows.iter().map(move |values| Row { table, values: values.as_slice() })
    })
}

/// What names an item
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
#[serde(default)]
pub struct Meta {
    pub name: String,
    pub username: Option<String>,
    /// The first website, also in `urls`
    pub url: Option<String>,
    pub urls: Vec<ItemUrl>,
    pub service_name: Option<String>,
    /// JSON list, as the column has it
    pub tags: Option<String>,
    pub notes: Option<String>,
}

/// What `encrypted_meta` holds
#[derive(Serialize, Deserialize)]
struct SealedMeta<M> {
    #[serde(flatten)]
    meta: M,
    /// `Parts::hash` of the item. Empty for one that was damaged already.
    parts: String,
}

/// The columns that `Meta::values` fills, and `encrypted_meta` and `iv` first
pub const META_COLUMNS: [&str; 9] = [
    "encrypted_meta", "iv", "name", "username", "url", "urls", "service_name", "tags", "notes",
];

impl Meta {
    /// The columns of format 1. Badami 1.20 only knows `url`: when that isn't the
    /// first of the list, it was changed there.
    fn plain(row: &Row<'_>) -> Self {
        let mut meta = Self {
            name: row.required("name"),
            username: row.text("username"),
            url: None,
            urls: row
                .text("urls")
                .and_then(|urls| serde_json::from_str(&urls).ok())
                .unwrap_or_default(),
            service_name: row.text("service_name"),
            tags: row.text("tags"),
            notes: row.text("notes"),
        };
        meta.url = meta.urls.first().map(|entry| entry.url.clone());
        meta.set_url(row.text("url").filter(|url| !url.is_empty()));
        meta
    }

    /// Change the first website, for callers that don't know about the list.
    pub fn set_url(&mut self, url: Option<String>) {
        if self.url == url {
            return;
        }
        if !self.urls.is_empty() {
            self.urls.remove(0);
        }
        if let Some(url) = url {
            self.urls.retain(|entry| entry.url != url);
            self.urls.insert(0, ItemUrl::new(url));
        }
        self.url = self.urls.first().map(|entry| entry.url.clone());
    }

    pub fn set_urls(&mut self, urls: Vec<ItemUrl>) {
        self.urls = Vec::new();
        for mut entry in urls {
            entry.url = entry.url.trim().to_string();
            if !entry.url.is_empty() && !self.urls.iter().any(|known| known.url == entry.url) {
                self.urls.push(entry);
            }
        }
        self.url = self.urls.first().map(|entry| entry.url.clone());
    }

    pub fn tag_list(&self) -> Vec<String> {
        self.tags.as_deref().and_then(|tags| serde_json::from_str(tags).ok()).unwrap_or_default()
    }

    pub fn set_tags(&mut self, tags: &[String]) {
        self.tags = (!tags.is_empty()).then(|| serde_json::json!(tags).to_string());
    }

    /// Values for `META_COLUMNS`, in the format of `keys`. `parts` is the
    /// `Parts::hash` that the item has afterwards.
    pub fn values(&self, id: &str, keys: &Keys, parts: String) -> Result<Vec<Value>, String> {
        if keys.is_sealed() {
            let sealed = SealedMeta { meta: self, parts };
            let json = Zeroizing::new(serde_json::to_vec(&sealed).map_err(|e| e.to_string())?);
            let mut values = keys.encrypt_values(&json, &Place::meta(id))?.to_vec();
            // The name can't be NULL
            values.push(Value::Text(String::new()));
            values.resize(META_COLUMNS.len(), Value::Null);
            return Ok(values);
        }
        let optional = |text: &Option<String>| super::vault::text_or_null(text.clone());
        let urls = (!self.urls.is_empty()).then(|| serde_json::json!(self.urls).to_string());
        Ok(vec![
            Value::Null,
            Value::Null,
            Value::Text(self.name.clone()),
            optional(&self.username),
            optional(&self.url),
            optional(&urls),
            optional(&self.service_name),
            optional(&self.tags),
            optional(&self.notes),
        ])
    }
}

pub struct FieldRow {
    pub id: String,
    pub key: String,
    pub label: String,
    pub sensitive: bool,
    pub encrypted: Option<Secret>,
    pub plain: Option<String>,
    pub order: i64,
}

impl FieldRow {
    /// `None` when it can't be read, or can't be trusted.
    pub fn value(&self, keys: &Keys) -> Option<Zeroizing<String>> {
        let has_plain = self.plain.as_ref().is_some_and(|plain| !plain.is_empty());
        if keys.is_sealed() && has_plain {
            return None;
        }
        match &self.encrypted {
            Some(secret) => secret.open(keys),
            None => Some(Zeroizing::new(self.plain.clone().unwrap_or_default())),
        }
    }
}

pub struct VarRow {
    pub id: String,
    pub key: String,
    pub encrypted: Option<Secret>,
    pub order: i64,
}

pub struct TotpRow {
    pub id: String,
    pub encrypted: Option<Secret>,
    pub digits: Option<i64>,
    pub period: Option<i64>,
    pub algorithm: Option<String>,
}

impl TotpRow {
    /// `None` when the secret can't be read.
    pub fn input(&self, keys: &Keys) -> Option<TotpInput> {
        Some(TotpInput {
            secret: self.encrypted.as_ref()?.open(keys)?,
            digits: self.digits.and_then(|digits| digits.try_into().ok()).unwrap_or(6),
            period: self.period.and_then(|period| period.try_into().ok()).unwrap_or(30),
            algorithm: self.algorithm.clone().unwrap_or_else(|| "SHA1".to_string()),
        })
    }
}

pub struct HistoryRow {
    pub id: String,
    pub key: String,
    pub encrypted: Option<Secret>,
    pub changed_at: String,
    pub seq: i64,
}

pub struct StoredItem {
    pub id: String,
    pub project_id: Option<String>,
    pub r#type: String,
    pub environment: Option<String>,
    pub expires_at: Option<String>,
    pub has_totp: bool,
    pub sort_order: i64,
    pub favorite: bool,
    pub deleted_at: Option<String>,
    pub last_used_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    sealed_meta: Option<Cipher>,
    meta_iv: Option<String>,
    plain_meta: Meta,
    /// One of the plain columns has something in it
    pub has_plain_meta: bool,
    pub fields: Vec<FieldRow>,
    pub vars: Vec<VarRow>,
    pub totp: Option<TotpRow>,
    /// Newest first
    pub history: Vec<HistoryRow>,
}

impl StoredItem {
    fn new(row: &Row<'_>) -> Self {
        Self {
            id: row.required("id"),
            project_id: row.text("project_id"),
            r#type: row.required("type"),
            environment: row.text("environment"),
            expires_at: row.text("expires_at"),
            has_totp: row.integer("has_totp") == Some(1),
            sort_order: row.integer("sort_order").unwrap_or_default(),
            favorite: row.integer("favorite") == Some(1),
            deleted_at: row.text("deleted_at"),
            last_used_at: row.text("last_used_at"),
            created_at: row.required("created_at"),
            updated_at: row.required("updated_at"),
            sealed_meta: row.cipher("encrypted_meta", "iv"),
            meta_iv: row.text("iv"),
            plain_meta: Meta::plain(row),
            has_plain_meta: META_COLUMNS[2..]
                .iter()
                .any(|column| match row.value(column) {
                    Value::Null => false,
                    Value::Text(text) => !text.is_empty(),
                    _ => true,
                }),
            fields: Vec::new(),
            vars: Vec::new(),
            totp: None,
            history: Vec::new(),
        }
    }

    /// The iv of the names as it is stored
    pub fn meta_iv(&self) -> Option<String> {
        self.meta_iv.clone()
    }

    pub fn field(&self, key: &str) -> Option<&FieldRow> {
        self.fields.iter().find(|field| field.key == key)
    }

    /// The part of the names that Badami wrote. In format 2 that is only what is
    /// encrypted for this item, whatever else is in the row.
    pub fn trusted_meta(&self, keys: &Keys) -> Option<Meta> {
        match keys.is_sealed() {
            true => self.open_meta(keys).map(|sealed| sealed.meta),
            false => self.sealed_meta.is_none().then(|| self.plain_meta.clone()),
        }
    }

    fn open_meta(&self, keys: &Keys) -> Option<SealedMeta<Meta>> {
        let cipher = self.sealed_meta.as_ref()?;
        serde_json::from_slice(&keys.open(cipher, &Place::meta(&self.id))?).ok()
    }

    /// Every secret can be read.
    pub fn is_readable(&self, keys: &Keys) -> bool {
        let opens = |secret: &Option<Secret>| {
            secret.as_ref().is_some_and(|secret| keys.open(&secret.cipher, &secret.place).is_some())
        };
        self.fields.iter().all(|field| field.value(keys).is_some())
            && self.vars.iter().all(|var| opens(&var.encrypted))
            && self.totp.iter().all(|totp| opens(&totp.encrypted))
    }

    /// `None` when the item is damaged: something in it can't be read, wasn't written
    /// by this version, or is from another version of the item. Nothing of it may be used then.
    ///
    /// Format 1 has always had values of lost keys, and goes on with the rest.
    pub fn read(&self, keys: &Keys) -> Option<Meta> {
        if !keys.is_sealed() {
            return self.trusted_meta(keys);
        }
        let is_intact =
            !self.has_plain_meta && self.belongs_together(keys) && self.is_readable(keys);
        self.trusted_meta(keys).filter(|_| is_intact)
    }

    /// In format 2: the names and the secrets are from the same version of the item.
    pub fn belongs_together(&self, keys: &Keys) -> bool {
        self.open_meta(keys)
            .is_some_and(|meta| meta.parts == Parts::of(self).hash(self.deleted_at.as_deref()))
    }
}

/// The items in these tables, in the order of the list.
pub fn items(tables: &[Table]) -> Vec<StoredItem> {
    let mut items: Vec<_> =
        rows(tables, "credentials").map(|row| StoredItem::new(&row)).collect();
    items.sort_by(|a, b| {
        a.sort_order.cmp(&b.sort_order).then_with(|| b.created_at.cmp(&a.created_at))
    });
    let index: HashMap<String, usize> =
        items.iter().enumerate().map(|(i, item)| (item.id.clone(), i)).collect();
    let owner = |row: &Row<'_>| index.get(&row.required("credential_id")).copied();
    let secret = |cipher: Option<Cipher>, place: Place| Some(Secret { cipher: cipher?, place });

    for row in rows(tables, "credential_fields") {
        let Some(item) = owner(&row).map(|i| &mut items[i]) else { continue };
        let key = row.required("field_key");
        let sensitive = row.integer("is_sensitive") != Some(0);
        let place = Place::field(&item.id, &key, sensitive);
        item.fields.push(FieldRow {
            id: row.required("id"),
            label: row.required("field_label"),
            encrypted: secret(row.cipher("encrypted_value", "iv"), place),
            plain: row.text("plain_value"),
            order: row.integer("field_order").unwrap_or_default(),
            key,
            sensitive,
        });
    }
    for row in rows(tables, "credential_env_vars") {
        let Some(item) = owner(&row).map(|i| &mut items[i]) else { continue };
        let (id, key) = (row.required("id"), row.required("var_key"));
        let place = Place::var(&item.id, &id, &key);
        item.vars.push(VarRow {
            encrypted: secret(row.cipher("encrypted_value", "iv"), place),
            order: row.integer("var_order").unwrap_or_default(),
            id,
            key,
        });
    }
    for row in rows(tables, "credential_totp") {
        let Some(item) = owner(&row).map(|i| &mut items[i]) else { continue };
        item.totp = Some(TotpRow {
            id: row.required("id"),
            encrypted: secret(row.cipher("encrypted_secret", "iv"), Place::totp(&item.id)),
            digits: row.integer("digits"),
            period: row.integer("period_seconds"),
            algorithm: row.text("algorithm"),
        });
    }
    for row in rows(tables, "credential_history") {
        let Some(item) = owner(&row).map(|i| &mut items[i]) else { continue };
        let (id, key) = (row.required("id"), row.required("field_key"));
        let place = Place::history(&item.id, &id, &key);
        item.history.push(HistoryRow {
            encrypted: secret(row.cipher("encrypted_value", "iv"), place),
            changed_at: row.required("changed_at"),
            seq: row.integer("seq").unwrap_or_default(),
            id,
            key,
        });
    }
    for item in &mut items {
        item.fields.sort_by_key(|field| field.order);
        item.vars.sort_by_key(|var| var.order);
        item.history.sort_by(|a, b| (b.seq, &b.changed_at, &b.id).cmp(&(a.seq, &a.changed_at, &a.id)));
    }
    items
}

/// Everything about all items, or one of them.
pub async fn read_tables(db: &DbState, id: Option<&str>) -> Result<Vec<Table>, String> {
    let tables = ITEM_TABLES.map(|table| {
        let filter = match (id, table) {
            (None, _) => "",
            (_, "credentials") => "WHERE id = ?1",
            _ => "WHERE credential_id = ?1",
        };
        (table, filter)
    });
    db.snapshot(&tables, id).await
}

pub async fn read_items(db: &DbState, id: Option<&str>) -> Result<Vec<StoredItem>, String> {
    Ok(items(&read_tables(db, id).await?))
}

// ─── Statements ─────────────────────────────────────────────────────

/// Columns that a guard leaves out: values that always change with their iv, and
/// places in a list and times of use, which are no reason to stop.
const UNGUARDED: [&str; 7] = [
    "encrypted_meta", "encrypted_value", "encrypted_secret", "last_used_at", "sort_order",
    "field_order", "var_order",
];

/// `quote()` of SQLite. No guarded column holds a REAL.
fn quote(value: &Value) -> String {
    match value {
        Value::Text(text) => format!("'{}'", text.replace('\'', "''")),
        Value::Integer(number) => number.to_string(),
        Value::Blob(blob) => {
            format!("X'{}'", blob.iter().map(|byte| format!("{byte:02X}")).collect::<String>())
        }
        _ => "NULL".to_string(),
    }
}

/// Stop the transaction unless the server has exactly these rows: no other ones,
/// none missing, none changed. `id` when they are those of one item.
pub fn guards(tables: &[Table], id: Option<&str>) -> Vec<Statement> {
    let guard = |table: &Table| {
        let columns: Vec<_> = table
            .columns
            .iter()
            .enumerate()
            .filter(|(_, name)| !UNGUARDED.contains(&name.as_str()))
            .collect();
        let sql: Vec<_> = columns.iter().map(|(_, name)| format!("quote({name})")).collect();
        let mut rows: Vec<_> = table.rows.iter().collect();
        let id_index = table.columns.iter().position(|name| name == "id").unwrap_or(0);
        rows.sort_by_cached_key(|row| text(Some(row[id_index].clone())));
        let known: Vec<String> = rows
            .iter()
            .map(|row| {
                columns.iter().map(|(i, _)| quote(&row[*i])).collect::<Vec<_>>().join(",")
            })
            .collect();
        let owner = if table.name == "credentials" { "id" } else { "credential_id" };
        let filter = id.map(|_| format!("WHERE {owner} = ?2")).unwrap_or_default();
        let mut parts: Vec<&[String]> = known.chunks(GUARD_ROWS).collect();
        // The part after the last row has to be empty
        parts.push(&[]);
        let sql = sql.join(" || ',' || ");
        let statement = |(index, part): (usize, &[String])| {
            let mut params = vec![Value::Text(part.join(";"))];
            params.extend(id.map(|id| Value::Text(id.to_string())));
            let offset = if part.is_empty() { known.len() } else { index * GUARD_ROWS };
            (
                format!(
                    "UPDATE vault_config SET updated_at = NULL WHERE ?1 IS NOT \
                     (SELECT COALESCE(group_concat(version, ';'), '') FROM \
                       (SELECT {sql} AS version FROM {} {filter} \
                        ORDER BY id LIMIT {GUARD_ROWS} OFFSET {offset}))",
                    table.name,
                ),
                params,
            )
        };
        parts.into_iter().enumerate().map(statement).collect::<Vec<_>>()
    };
    let is_guarded = |table: &&Table| ITEM_TABLES.contains(&table.name.as_str());
    tables.iter().filter(is_guarded).flat_map(guard).collect()
}

/// A sync server refuses values over some MB, so long lists go in parts.
const GUARD_ROWS: usize = 2000;
const BATCH_ROWS: usize = 500;
const BATCH_BYTES: usize = 512 * 1024;

fn to_json(value: &Value) -> serde_json::Value {
    match value {
        Value::Text(text) => serde_json::json!(text),
        Value::Integer(number) => serde_json::json!(number),
        Value::Real(number) => serde_json::json!(number),
        _ => serde_json::Value::Null,
    }
}

/// Many rows as one JSON parameter, which takes few statements and little space.
fn batches(rows: &[Vec<Value>]) -> Vec<Value> {
    let mut batches = Vec::new();
    let mut batch: Vec<String> = Vec::new();
    let mut size = 0;
    for row in rows {
        let row: Vec<_> = row.iter().map(to_json).collect();
        let json = serde_json::json!(row).to_string();
        if batch.len() == BATCH_ROWS || (size + json.len() > BATCH_BYTES && !batch.is_empty()) {
            batches.push(Value::Text(format!("[{}]", batch.join(","))));
            batch.clear();
            size = 0;
        }
        size += json.len();
        batch.push(json);
    }
    if !batch.is_empty() {
        batches.push(Value::Text(format!("[{}]", batch.join(","))));
    }
    batches
}

/// Set `columns` of rows by their id, which comes first in each of `rows`.
pub fn update_rows(table: &str, columns: &[&str], rows: &[Vec<Value>]) -> Vec<Statement> {
    let set: Vec<_> = columns
        .iter()
        .enumerate()
        .map(|(i, column)| format!("{column} = j.value ->> {}", i + 1))
        .collect();
    let sql = format!(
        "UPDATE {table} SET {} FROM json_each(?) AS j WHERE {table}.id = j.value ->> 0",
        set.join(", ")
    );
    batches(rows).into_iter().map(|batch| (sql.clone(), vec![batch])).collect()
}

/// Add rows. `conflict` is an ON CONFLICT clause.
pub fn insert_rows<S: AsRef<str>>(
    table: &str,
    columns: &[S],
    rows: Vec<Vec<Value>>,
    conflict: &str,
) -> Vec<Statement> {
    let names = columns.iter().map(|name| name.as_ref()).collect::<Vec<_>>().join(", ");
    // JSON has no blobs
    let (with_blob, rows): (Vec<_>, Vec<_>) =
        rows.into_iter().partition(|row| row.iter().any(|value| matches!(value, Value::Blob(_))));
    let picks: Vec<_> = (0..columns.len()).map(|i| format!("value ->> {i}")).collect();
    let sql = format!(
        "INSERT INTO {table} ({names}) SELECT {} FROM json_each(?) WHERE true {conflict}",
        picks.join(", ")
    );
    let mut statements: Vec<Statement> =
        batches(&rows).into_iter().map(|batch| (sql.clone(), vec![batch])).collect();
    let marks = vec!["?"; columns.len()].join(", ");
    statements.extend(with_blob.into_iter().map(|row| {
        (format!("INSERT INTO {table} ({names}) VALUES ({marks}) {conflict}"), row)
    }));
    statements
}

impl ItemUrl {
    pub fn new(url: String) -> Self {
        Self { url, r#match: UrlMatch::Domain }
    }
}

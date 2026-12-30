//! Adding many items at once, from a file of Badami or another password manager.
//!
//! A login is the same one when type, website and user name are the same. With
//! nothing new in the file it is skipped. With another password it is updated: the
//! old password goes to the history, and what the vault doesn't have yet is added.
//! When notes or other things without a history are different, both are kept. Items
//! without a website are never updated, because a name alone doesn't tell that they
//! are the same.
//!
//! This is for files of other programs. `vault_change` puts a recovery copy back.

use super::credentials::{
    new_id, next_sort_orders, update, CredentialInput, EnvVarInput, FieldInput, NewRows,
};
use super::db::DbState;
use super::vault::{query, VaultState};
use super::vault_items::{stored_url, ItemUrl};
use super::vault_rows::{guards, items as items_in, read_tables, text, Keys, Meta, StoredItem};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use zeroize::Zeroizing;

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    Added,
    Updated,
    Skipped,
}

#[derive(Serialize, Default)]
pub struct ImportReport {
    pub added: usize,
    pub updated: usize,
    pub skipped: usize,
    /// What happened to each item, in the order of the list
    pub results: Vec<Outcome>,
}

impl ImportReport {
    fn push(&mut self, outcome: Outcome) {
        match outcome {
            Outcome::Added => self.added += 1,
            Outcome::Updated => self.updated += 1,
            Outcome::Skipped => self.skipped += 1,
        }
        self.results.push(outcome);
    }
}

/// Type, website and user name. Without a website, the name takes its place.
#[derive(PartialEq, Eq, Hash, Clone)]
struct Identity {
    r#type: String,
    host: Option<String>,
    name: String,
    username: String,
}

impl Identity {
    fn new(r#type: &str, name: &str, username: Option<&String>, urls: &[ItemUrl]) -> Self {
        let host = urls.iter().find_map(|entry| {
            let url = stored_url(&entry.url)?;
            let host = url.host_str()?.to_string();
            Some(match url.port() {
                Some(port) => format!("{host}:{port}"),
                None => host,
            })
        });
        Self {
            r#type: r#type.to_string(),
            name: if host.is_some() { String::new() } else { name.trim().to_lowercase() },
            host,
            username: username.map(|name| name.trim().to_string()).unwrap_or_default(),
        }
    }
}

fn input_urls(input: &CredentialInput) -> Vec<ItemUrl> {
    match &input.urls {
        Some(urls) if !urls.is_empty() => urls.clone(),
        _ => input.url.iter().cloned().map(ItemUrl::new).collect(),
    }
}

/// "https://a.com" and "https://a.com/" are the same.
fn same_address(a: &str, b: &str) -> bool {
    a == b || matches!((stored_url(a), stored_url(b)), (Some(a), Some(b)) if a == b)
}

/// Make an item safe to store: values of other programs can be anything.
fn clean(mut input: CredentialInput) -> CredentialInput {
    if let Some(Some(totp)) = &input.totp {
        match totp.normalized() {
            Ok(totp) => input.totp = Some(Some(totp)),
            Err(_) => {
                // Can't make codes, but the user may still need it
                let value = Some(totp.secret.clone()).filter(|secret| !secret.trim().is_empty());
                if value.is_some() {
                    input.fields.push(FieldInput {
                        key: "totp_secret".to_string(),
                        label: "TOTP secret".to_string(),
                        sensitive: true,
                        value,
                    });
                }
                input.totp = None;
            }
        }
    }
    input.fields.retain(|field| field.value.as_ref().is_some_and(|value| !value.is_empty()));
    input.env_vars.retain(|var| var.value.is_some());
    if input.name.trim().is_empty() {
        let host = input_urls(&input).iter().find_map(|entry| {
            stored_url(&entry.url).and_then(|url| url.host_str().map(str::to_string))
        });
        input.name = host.or_else(|| input.username.clone()).unwrap_or_else(|| "Untitled".into());
    }
    let is_past = |time: &String| {
        chrono::DateTime::parse_from_rfc3339(time).is_ok_and(|time| time <= chrono::Utc::now())
    };
    input.created_at = input.created_at.filter(is_past);
    input.deleted_at = input.deleted_at.filter(is_past);
    input
}

/// Fingerprint of an item of the file, to find it there twice.
fn digest(input: &CredentialInput) -> [u8; 32] {
    let whole = CredentialInput { id: None, created_at: None, ..input.clone() };
    let json = Zeroizing::new(serde_json::to_vec(&whole).unwrap_or_default());
    Sha256::digest(json.as_slice()).into()
}

/// What the file has and a stored item doesn't.
#[derive(Default)]
struct Difference {
    replaced: Vec<FieldInput>,
    missing: Vec<FieldInput>,
    vars: Vec<EnvVarInput>,
    adds_totp: bool,
    /// Websites, tags, or a text that is empty in the vault
    adds_text: bool,
    /// Another value for something without a history. Taking it over would lose the
    /// stored one, and leaving it out the one of the file.
    conflicts: bool,
}

impl Difference {
    fn is_empty(&self) -> bool {
        self.replaced.is_empty()
            && self.missing.is_empty()
            && self.vars.is_empty()
            && !self.adds_totp
            && !self.adds_text
            && !self.conflicts
    }
}

/// Fields that `Identity` compares
const IDENTITY_FIELDS: [&str; 3] = ["url", "username", "email_address"];

fn compare(item: &StoredItem, meta: &Meta, input: &CredentialInput, keys: &Keys) -> Difference {
    let mut difference = Difference::default();
    for field in input.fields.iter().filter(|field| !IDENTITY_FIELDS.contains(&&*field.key)) {
        let stored = item.field(&field.key);
        match stored.map(|stored| stored.value(keys)) {
            None => difference.missing.push(field.clone()),
            Some(Some(value)) if value.is_empty() => difference.missing.push(field.clone()),
            Some(value) if value == field.value => {}
            Some(_) if stored.is_some_and(|stored| stored.sensitive) => {
                difference.replaced.push(field.clone());
            }
            Some(_) => difference.conflicts = true,
        }
    }
    for var in &input.env_vars {
        match item.vars.iter().find(|stored| stored.key == var.key) {
            None => difference.vars.push(EnvVarInput { id: None, ..var.clone() }),
            Some(stored) => {
                let value = stored.encrypted.as_ref().and_then(|secret| secret.open(keys));
                difference.conflicts |= value != var.value;
            }
        }
    }
    if let Some(Some(totp)) = &input.totp {
        match &item.totp {
            None => difference.adds_totp = true,
            Some(stored) => {
                let stored = stored.input(keys).and_then(|stored| stored.normalized().ok());
                difference.conflicts |= stored.as_ref() != Some(totp);
            }
        }
    }
    for (stored, new) in [
        (&meta.notes, &input.notes),
        (&meta.service_name, &input.service_name),
        (&item.expires_at, &input.expires_at),
    ] {
        let trimmed = |text: &Option<String>| {
            text.as_ref().map(|text| text.trim().to_string()).filter(|text| !text.is_empty())
        };
        match (trimmed(stored), trimmed(new)) {
            (_, None) => {}
            (None, Some(_)) => difference.adds_text = true,
            (Some(stored), Some(new)) => difference.conflicts |= stored != new,
        }
    }
    let tags = meta.tag_list();
    difference.adds_text |= input.tags.iter().any(|tag| !tags.contains(tag));
    for entry in input_urls(input) {
        match meta.urls.iter().find(|known| same_address(&known.url, &entry.url)) {
            None => difference.adds_text = true,
            // Another rule says where the password goes, so the user decides
            Some(known) => difference.conflicts |= known.r#match != entry.r#match,
        }
    }
    difference
}

/// The stored item with the new secrets, and what else it was missing.
fn merged(
    item: &StoredItem,
    meta: &Meta,
    input: &CredentialInput,
    difference: Difference,
) -> CredentialInput {
    let mut result = CredentialInput::unchanged(item, meta);
    let mut urls = meta.urls.clone();
    for entry in input_urls(input) {
        if !urls.iter().any(|known| same_address(&known.url, &entry.url)) {
            urls.push(entry);
        }
    }
    result.urls = Some(urls);
    for tag in &input.tags {
        if !result.tags.contains(tag) {
            result.tags.push(tag.clone());
        }
    }
    let fill = |stored: &mut Option<String>, new: &Option<String>| {
        if stored.as_ref().is_none_or(|text| text.trim().is_empty()) {
            stored.clone_from(new);
        }
    };
    fill(&mut result.notes, &input.notes);
    fill(&mut result.service_name, &input.service_name);
    fill(&mut result.expires_at, &input.expires_at);

    let keep = |field: &super::vault_rows::FieldRow| FieldInput {
        key: field.key.clone(),
        label: field.label.clone(),
        sensitive: field.sensitive,
        value: None,
    };
    result.fields = item.fields.iter().map(keep).collect();
    for field in difference.replaced.into_iter().chain(difference.missing) {
        match result.fields.iter_mut().find(|stored| stored.key == field.key) {
            Some(stored) => stored.value = field.value,
            None => result.fields.push(field),
        }
    }
    result.env_vars = item
        .vars
        .iter()
        .map(|var| EnvVarInput { id: Some(var.id.clone()), key: var.key.clone(), value: None })
        .chain(difference.vars)
        .collect();
    if difference.adds_totp {
        result.totp = input.totp.clone();
    }
    result
}

struct Known {
    index: usize,
    meta: Meta,
    is_updated: bool,
}

pub async fn import(
    db: &DbState,
    vault: &VaultState,
    items: Vec<CredentialInput>,
    dry_run: bool,
) -> Result<ImportReport, String> {
    vault.keys(db).await?;
    vault.note_activity();
    let guard = vault.writes.lock().await;
    // `VAULT_LOCKED` when it was locked while waiting
    vault.open_keys()?;
    let (keys, config_guard) = vault.write_session()?;

    let tables = read_tables(db, None).await?;
    let stored = items_in(&tables);
    let mut used_ids: HashSet<String> = stored.iter().map(|item| item.id.clone()).collect();
    let mut known: HashMap<Identity, Vec<Known>> = HashMap::new();
    for (index, item) in stored.iter().enumerate().filter(|(_, item)| item.deleted_at.is_none()) {
        if let Some(meta) = item.read(&keys) {
            let identity =
                Identity::new(&item.r#type, &meta.name, meta.username.as_ref(), &meta.urls);
            known.entry(identity).or_default().push(Known { index, meta, is_updated: false });
        }
    }
    let projects: HashSet<String> = query(db, "SELECT id FROM projects", vec![])
        .await?
        .into_iter()
        .filter_map(|mut row| text(row.pop()))
        .collect();
    let mut sort_orders = next_sort_orders(db).await?;

    let mut report = ImportReport::default();
    let mut updates = Vec::new();
    let mut rows = NewRows::default();
    let mut seen = HashSet::new();
    for input in items {
        let mut input = clean(input);
        let identity =
            Identity::new(&input.r#type, &input.name, input.username.as_ref(), &input_urls(&input));
        let is_repeated = !seen.insert(digest(&input));
        // Something from the trash goes back to the trash
        let candidates = match input.deleted_at {
            Some(_) => None,
            None => known.get_mut(&identity),
        };
        if let Some(candidates) = candidates {
            let find = |known: &Known| compare(&stored[known.index], &known.meta, &input, &keys);
            if is_repeated || candidates.iter().any(|known| find(known).is_empty()) {
                report.push(Outcome::Skipped);
                continue;
            }
            if let ([one], Some(_)) = (candidates.as_mut_slice(), &identity.host) {
                let item = &stored[one.index];
                let difference = compare(item, &one.meta, &input, &keys);
                if !one.is_updated && !difference.conflicts {
                    let input = merged(item, &one.meta, &input, difference);
                    updates.extend(update(&keys, item, &input)?);
                    one.is_updated = true;
                    report.push(Outcome::Updated);
                    continue;
                }
            }
        } else if is_repeated {
            report.push(Outcome::Skipped);
            continue;
        }

        let id = match input.id.take() {
            Some(id) if !id.is_empty() && id.len() <= 64 && !used_ids.contains(&id) => id,
            _ => new_id(),
        };
        used_ids.insert(id.clone());
        input.project_id = input.project_id.filter(|project| projects.contains(project));
        let order = sort_orders.entry(input.project_id.clone()).or_default();
        rows.add(&keys, &id, &input, *order)?;
        *order += 1;
        report.push(Outcome::Added);
    }

    if dry_run || report.added + report.updated == 0 {
        return Ok(report);
    }
    let mut statements = vec![config_guard];
    if !updates.is_empty() {
        statements.extend(guards(&tables, None));
    }
    statements.extend(updates);
    statements.extend(rows.into_statements());
    if let Err(e) = db.run_transaction(statements).await {
        return Err(vault.write_failed(db, e).await);
    }
    drop(guard);
    vault.notify();
    Ok(report)
}

/// Add items, all or nothing. `dry_run` only tells what would happen.
#[tauri::command]
pub async fn credential_import(
    items: Vec<CredentialInput>,
    dry_run: Option<bool>,
    db: tauri::State<'_, DbState>,
    state: tauri::State<'_, VaultState>,
) -> Result<ImportReport, String> {
    import(&db, &state, items, dry_run.unwrap_or_default()).await
}

//! The vault for everything outside the Credentials page: the browser extension
//! and Quick Access.


use super::credentials::{save, save_with, CredentialInput, FieldInput};
use super::db::DbState;
use super::totp::{current_code, TotpCode};
use super::vault::{timestamp, VaultState};
use super::vault_rows::{read_items, Keys, Meta, StoredItem, DAMAGED};
use libsql::Value;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use url::Url;
use zeroize::Zeroizing;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VaultItem {
    pub id: String,
    pub r#type: String,
    pub name: String,
    pub username: Option<String>,
    pub url: Option<String>,
    pub urls: Vec<ItemUrl>,
    pub service_name: Option<String>,
    pub has_password: bool,
    pub has_totp: bool,
    pub favorite: bool,
    pub last_used_at: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ItemUrl {
    pub url: String,
    #[serde(default)]
    pub r#match: UrlMatch,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum UrlMatch {
    /// Every host of the same registrable domain
    #[default]
    Domain,
    /// The same host and port
    Host,
    /// The same address, apart from the query
    Exact,
    /// Never on this host, whatever the other addresses of the item say
    Never,
}

pub struct NewLogin {
    /// `None` adds a login
    pub id: Option<String>,
    pub name: String,
    pub username: Option<String>,
    pub password: Zeroizing<String>,
    pub url: Option<String>,
}

/// Items outside the trash that can be trusted. `VAULT_LOCKED` when locked.
pub async fn list(db: &DbState, vault: &VaultState) -> Result<Vec<VaultItem>, String> {
    let keys = vault.keys(db).await?;
    let items = read_items(db, None).await?;
    Ok(items
        .into_iter()
        .filter(|item| item.deleted_at.is_none())
        .filter_map(|item| {
            let meta = item.read(&keys)?;
            let password = item.field("password").and_then(|field| field.encrypted.as_ref());
            Some(VaultItem {
                has_password: password.is_some_and(|password| !password.is_blank()),
                has_totp: item.totp.is_some(),
                id: item.id,
                r#type: item.r#type,
                name: meta.name,
                username: meta.username,
                url: meta.url,
                urls: meta.urls,
                service_name: meta.service_name,
                favorite: item.favorite,
                last_used_at: item.last_used_at,
            })
        })
        .collect())
}

/// An item to take a secret from. Not one in the trash, and never a damaged one.
async fn usable(db: &DbState, id: &str, keys: &Keys) -> Result<Option<StoredItem>, String> {
    let item = read_items(db, Some(id)).await?.pop().filter(|item| item.deleted_at.is_none());
    match item {
        Some(item) if item.read(keys).is_none() => Err(DAMAGED.to_string()),
        item => Ok(item),
    }
}

const UNREADABLE: &str = "This value can't be decrypted with the vault's key.";

pub async fn password(
    db: &DbState,
    vault: &VaultState,
    id: &str,
) -> Result<Option<Zeroizing<String>>, String> {
    let keys = vault.keys(db).await?;
    let Some(item) = usable(db, id, &keys).await? else { return Ok(None) };
    let cipher = item.field("password").and_then(|field| field.encrypted.as_ref());
    let Some(cipher) = cipher.filter(|cipher| !cipher.is_blank()) else { return Ok(None) };
    let password = cipher.open(&keys).ok_or(UNREADABLE)?;
    vault.note_activity();
    mark_used(db, id).await;
    Ok(Some(password))
}

pub async fn totp(
    db: &DbState,
    vault: &VaultState,
    id: &str,
) -> Result<Option<TotpCode>, String> {
    let keys = vault.keys(db).await?;
    let Some(totp) = usable(db, id, &keys).await?.and_then(|item| item.totp) else { return Ok(None) };
    let secret = totp.encrypted.as_ref().and_then(|c| c.open(&keys)).ok_or(UNREADABLE)?;
    vault.note_activity();
    current_code(
        &secret,
        totp.digits.and_then(|digits| digits.try_into().ok()).unwrap_or(6),
        totp.period.and_then(|period| period.try_into().ok()).unwrap_or(30),
        totp.algorithm.as_deref().unwrap_or("SHA1"),
    )
    .map(Some)
}

/// Remember when an item was used last. Without a connection to the sync server
/// it is skipped, because the password must not wait for it.
pub async fn mark_used(db: &DbState, id: &str) {
    let statement = (
        "UPDATE credentials SET last_used_at = ? WHERE id = ?".to_string(),
        vec![timestamp(), Value::Text(id.to_string())],
    );
    let save = db.run_transaction(vec![statement]);
    if !matches!(tokio::time::timeout(Duration::from_secs(2), save).await, Ok(Ok(_))) {
        eprintln!("[vault] couldn't save when an item was used");
    }
}

/// The field that holds the user name of a type
fn username_field(r#type: &str) -> Option<(&'static str, &'static str)> {
    match r#type {
        "web_login" | "app_account" => Some(("username", "Username / Email")),
        "database" | "server_access" => Some(("username", "Username")),
        "email" => Some(("email_address", "Email Address")),
        _ => None,
    }
}

fn field(key: &str, label: &str, sensitive: bool, value: Zeroizing<String>) -> FieldInput {
    FieldInput { key: key.to_string(), label: label.to_string(), sensitive, value: Some(value) }
}

/// Add a login, or give a stored item another password. An update changes only
/// the password and the user name, and the old password goes to the history.
pub async fn save_login(
    db: &DbState,
    vault: &VaultState,
    login: NewLogin,
) -> Result<String, String> {
    let NewLogin { id, name, username, password, url } = login;
    if password.is_empty() {
        return Err("There is no password to save.".to_string());
    }
    let username = username.map(|name| name.trim().to_string()).filter(|name| !name.is_empty());
    let page = match url.as_deref().map(str::trim).filter(|url| !url.is_empty()) {
        Some(url) => Some(page_url(url).ok_or("This address can't be saved.")?),
        None => None,
    };
    // The path and the query can hold tokens
    let origin = page.as_ref().map(|page| page.origin().ascii_serialization());

    let Some(id) = id else {
        let host = page.as_ref().and_then(Url::host_str).unwrap_or_default().to_string();
        let name = Some(name.trim().to_string()).filter(|name| !name.is_empty()).unwrap_or(host);
        if name.is_empty() {
            return Err("Give this login a name.".to_string());
        }
        let plain = |text: &Option<String>| Zeroizing::new(text.clone().unwrap_or_default());
        let input = CredentialInput {
            id: None,
            project_id: None,
            r#type: "web_login".to_string(),
            name,
            fields: vec![
                field("url", "URL / Website", false, plain(&origin)),
                field("username", "Username / Email", false, plain(&username)),
                field("password", "Password", true, password),
            ],
            username,
            urls: None,
            url: origin,
            service_name: None,
            environment: "none".to_string(),
            tags: Vec::new(),
            expires_at: None,
            notes: None,
            favorite: None,
            env_vars: Vec::new(),
            removed_env_vars: Vec::new(),
            totp: None,
            created_at: None,
            deleted_at: None,
        };
        return save(db, vault, input).await;
    };

    save_with(db, vault, Some(&id), move |stored| {
        let (item, meta) = stored.ok_or("This item doesn't exist any more.")?;
        new_password(item, meta, username, password, page)
    })
    .await
}

fn new_password(
    item: &StoredItem,
    meta: &Meta,
    username: Option<String>,
    password: Zeroizing<String>,
    page: Option<Url>,
) -> Result<CredentialInput, String> {
    if item.deleted_at.is_some() {
        return Err("This item is in the trash.".to_string());
    }
    if let Some(page) = page.filter(|_| !meta.urls.is_empty()) {
        if !urls_match(&meta.urls, &page) {
            return Err("This item belongs to another website.".to_string());
        }
    }
    let mut input = CredentialInput::unchanged(item, meta);
    // Fields keep their place in this list
    input.fields = item
        .fields
        .iter()
        .map(|field| FieldInput {
            key: field.key.clone(),
            label: field.label.clone(),
            sensitive: field.sensitive,
            value: None,
        })
        .collect();
    let mut set = |field: FieldInput| {
        match input.fields.iter_mut().find(|stored| stored.key == field.key) {
            Some(stored) => *stored = field,
            None => input.fields.push(field),
        }
    };
    set(field("password", "Password", true, password));
    if let Some((username, (key, label))) = username.zip(username_field(&item.r#type)) {
        if meta.username.as_ref() != Some(&username) {
            set(field(key, label, false, Zeroizing::new(username.clone())));
            input.username = Some(username);
        }
    }
    Ok(input)
}

// ─── Matching ───────────────────────────────────────────────────────

/// Whether the login of an item may be filled on a page.
pub fn matches(item: &VaultItem, page: &Url) -> bool {
    urls_match(&item.urls, page)
}

fn urls_match(urls: &[ItemUrl], page: &Url) -> bool {
    if !is_web(page) {
        return false;
    }
    let urls: Vec<_> =
        urls.iter().filter_map(|entry| Some((stored_url(&entry.url)?, entry.r#match))).collect();
    let is_blocked = |(url, rule): &(Url, UrlMatch)| {
        *rule == UrlMatch::Never && host(url) == host(page)
    };
    !urls.iter().any(is_blocked) && urls.iter().any(|(url, rule)| url_matches(url, *rule, page))
}

fn is_web(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https") && host(url).is_some()
}

/// Lower case and in punycode, as `Url` keeps it.
fn host(url: &Url) -> Option<&str> {
    url.host_str().map(|host| host.strip_suffix('.').unwrap_or(host)).filter(|h| !h.is_empty())
}

fn page_url(text: &str) -> Option<Url> {
    Url::parse(text).ok().filter(is_web)
}

/// An address as the user typed it. Without a scheme it means https, except for
/// this computer and IP addresses, which rarely have it.
pub fn stored_url(text: &str) -> Option<Url> {
    let text = text.trim();
    if text.contains("://") {
        return page_url(text);
    }
    let url = page_url(&format!("https://{text}"))?;
    if is_local(&url) {
        return page_url(&format!("http://{text}"));
    }
    Some(url)
}

/// An IP address or this computer: other ports are other servers.
pub fn is_local(url: &Url) -> bool {
    !matches!(url.host(), Some(url::Host::Domain(_)))
        || host(url).is_some_and(|host| host == "localhost" || host.ends_with(".localhost"))
}

/// The part of a host that one owner registered, such as "example.co.uk".
/// `None` for an ending that anyone can register under, and unknown endings.
fn registrable_domain(url: &Url) -> Option<&str> {
    if is_local(url) {
        return None;
    }
    let domain = psl::domain(host(url)?.as_bytes())?;
    domain.suffix().is_known().then(|| std::str::from_utf8(domain.as_bytes()).ok())?
}

fn url_matches(url: &Url, rule: UrlMatch, page: &Url) -> bool {
    if url.scheme() == "https" && page.scheme() != "https" {
        return false;
    }
    let same_host =
        host(url) == host(page) && url.port_or_known_default() == page.port_or_known_default();
    match rule {
        UrlMatch::Never => false,
        UrlMatch::Host => same_host,
        UrlMatch::Exact => {
            same_host && url.scheme() == page.scheme() && url.path() == page.path()
        }
        UrlMatch::Domain => match (registrable_domain(url), registrable_domain(page)) {
            (Some(url), Some(page)) => url == page,
            _ => same_host,
        },
    }
}

// ─── Touch ID ───────────────────────────────────────────────────────

/// Whether the vault can be opened with a fingerprint right now.
pub async fn touch_id_on(app: &tauri::AppHandle) -> bool {
    use tauri::Manager;
    let status = app.state::<VaultState>().biometric_status(&app.state::<DbState>()).await;
    status.is_ok_and(|status| status.available && status.enabled)
}

/// Open the vault with a fingerprint. `reason` completes "Badami is trying to".
pub async fn touch_id_unlock(app: &tauri::AppHandle, reason: &str) -> Result<(), String> {
    use tauri::Manager;
    let vault = app.state::<VaultState>();
    vault.biometric_unlock(&app.state::<DbState>(), reason).await.map(|_| ())
}

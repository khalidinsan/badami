//! What an extension can ask, and what Badami answers. The page's address
//! decides what is given away, and it is checked here, never in the browser.

use super::server::{Client, Hub};
use super::transport::{Message, MAX_MESSAGE};
use crate::commands::password_gen::{generate_password, PasswordOptions};
use crate::commands::vault_items::{self, matches, NewLogin, VaultItem};
use crate::commands::vault::VAULT_LOCKED;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use subtle::ConstantTimeEq;
use url::Url;
use zeroize::Zeroizing;

const MAX_SEARCH_RESULTS: usize = 30;
const CLIPBOARD_SECONDS: u32 = 30;

pub struct Fault {
    code: &'static str,
    message: String,
}

impl Fault {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }

    fn bad(what: &str) -> Self {
        Self::new("bad_request", format!("The {what} is missing or not valid."))
    }
}

type Answer<T> = Result<T, Fault>;

pub fn failure(id: &Value, code: &str, message: &str) -> Vec<u8> {
    json!({ "id": id, "ok": false, "error": { "code": code, "message": message } })
        .to_string()
        .into_bytes()
}

#[derive(Serialize)]
struct Success<'a, T> {
    id: &'a Value,
    ok: bool,
    #[serde(flatten)]
    body: T,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    r#type: String,
    token: Option<Zeroizing<String>>,
    browser: Option<String>,
    code: Option<String>,
    url: Option<Zeroizing<String>>,
    item_id: Option<String>,
    query: Option<Zeroizing<String>>,
    name: Option<String>,
    username: Option<String>,
    password: Option<Zeroizing<String>>,
    field: Option<String>,
    value: Option<Zeroizing<String>>,
    options: Option<GenerateOptions>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct GenerateOptions {
    length: Option<usize>,
    uppercase: Option<bool>,
    lowercase: Option<bool>,
    numbers: Option<bool>,
    symbols: Option<bool>,
    exclude_ambiguous: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PublicItem<'a> {
    id: &'a str,
    name: &'a str,
    username: Option<&'a str>,
    url: Option<&'a str>,
    has_totp: bool,
    favorite: bool,
}

impl<'a> From<&'a VaultItem> for PublicItem<'a> {
    fn from(item: &'a VaultItem) -> Self {
        Self {
            id: &item.id,
            name: &item.name,
            username: item.username.as_deref(),
            url: item.url.as_deref(),
            has_totp: item.has_totp,
            favorite: item.favorite,
        }
    }
}

#[derive(Serialize)]
struct Filled<'a> {
    username: &'a str,
    password: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    totp: Option<String>,
}

/// An id is given back as it came, so it has to be small.
fn is_valid_id(id: &Value) -> bool {
    match id {
        Value::String(text) => text.len() <= 64,
        Value::Number(number) => number.is_i64() || number.is_u64(),
        _ => false,
    }
}

/// Text of 1 to `max` characters without control characters
fn line<T: AsRef<str>>(value: Option<T>, max: usize, what: &str) -> Answer<T> {
    value
        .filter(|value| {
            let text = value.as_ref();
            !text.trim().is_empty()
                && text.chars().count() <= max
                && !text.chars().any(char::is_control)
        })
        .ok_or_else(|| Fault::bad(what))
}

/// The same, but it can be empty
fn optional_line(value: Option<String>, max: usize, what: &str) -> Answer<String> {
    match value {
        Some(text) if !text.is_empty() => line(Some(text), max, what),
        _ => Ok(String::new()),
    }
}

fn secret(value: Option<Zeroizing<String>>, what: &str) -> Answer<Zeroizing<String>> {
    value
        .filter(|value| !value.is_empty() && value.chars().count() <= 4096)
        .ok_or_else(|| Fault::bad(what))
}

fn page(url: Option<Zeroizing<String>>) -> Answer<Url> {
    url.filter(|url| url.len() <= 16 * 1024)
        .and_then(|url| Url::parse(&url).ok())
        .filter(|url| matches!(url.scheme(), "http" | "https") && url.host().is_some())
        .ok_or_else(|| Fault::bad("address"))
}

fn item_id(id: Option<String>) -> Answer<String> {
    id.filter(|id| {
        (1..=64).contains(&id.len())
            && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte))
    })
    .ok_or_else(|| Fault::bad("item"))
}

fn has_login(item: &VaultItem) -> bool {
    item.has_password || item.has_totp
}

/// `Null` when there is none.
pub fn id_of(message: &[u8]) -> Value {
    #[derive(Deserialize)]
    struct Envelope {
        #[serde(default)]
        id: Value,
    }
    serde_json::from_slice::<Envelope>(message).map_or(Value::Null, |envelope| envelope.id)
}

pub fn busy(message: &[u8]) -> Message {
    let id = Some(id_of(message)).filter(is_valid_id).unwrap_or_default();
    failure(&id, "denied", "Too many requests at once.").into()
}

/// The answer to one line from a browser, or `None` when it needs none.
pub async fn answer(hub: &Hub, client: &Client, message: Message) -> Option<Message> {
    let id = id_of(&message);
    let request = serde_json::from_slice::<Request>(&message);
    drop(message);
    if let (Value::Null, Ok(request)) = (&id, &request) {
        // From the host itself, so Settings can say which browser is connected
        if request.r#type == "host" {
            client.set_host(request.browser.as_deref().and_then(super::browsers::find));
            return None;
        }
    }
    let result = match request {
        Ok(request) if is_valid_id(&id) => handle(hub, client, &id, request).await,
        _ => Err(Fault::new("bad_request", "This isn't a valid request.")),
    };
    let id = if is_valid_id(&id) { &id } else { &Value::Null };
    Some(result.unwrap_or_else(|fault| failure(id, fault.code, &fault.message).into()))
}

fn success(id: &Value, body: impl Serialize) -> Answer<Message> {
    // Room for the longest secrets, so that growing leaves no copies behind
    let mut answer = Zeroizing::new(Vec::with_capacity(16 * 1024));
    serde_json::to_writer(&mut *answer, &Success { id, ok: true, body })
        .map_err(|_| Fault::new("failed", "Badami couldn't write the answer."))?;
    if answer.len() > MAX_MESSAGE {
        return Err(Fault::new("failed", "There are too many items to show."));
    }
    Ok(answer)
}

async fn handle(hub: &Hub, client: &Client, id: &Value, request: Request) -> Answer<Message> {
    let token = request.token.as_deref().map(String::as_str);
    let settings = |locked: bool| {
        json!({ "locked": locked, "offerToSave": hub.offers_to_save() })
    };
    match request.r#type.as_str() {
        "hello" => {
            let name = line(request.browser, 40, "browser")?;
            let paired = match token {
                Some(token) => client.authenticate(hub, token)?.is_some(),
                None => false,
            };
            client.set_name(name);
            let mut body = settings(hub.is_locked().await);
            body["appVersion"] = json!(env!("CARGO_PKG_VERSION"));
            body["paired"] = json!(paired);
            return success(id, body);
        }
        "pair" => {
            let name = line(request.browser, 40, "browser")?;
            let code = request
                .code
                .filter(|code| code.len() == 6 && code.bytes().all(|byte| byte.is_ascii_digit()))
                .ok_or_else(|| Fault::bad("code"))?;
            let token = hub.pair(client, name, code).await?;
            return success(id, json!({ "token": token.as_str() }));
        }
        _ => {}
    }

    let not_paired = || Fault::new("not_paired", "Connect this browser with Badami first.");
    let browser = client
        .authenticate(hub, token.ok_or_else(not_paired)?)?
        .ok_or_else(not_paired)?;
    let (db, vault) = (hub.desktop.db(), hub.desktop.vault());
    let failed = |error: String| vault_fault(hub, error);
    let list = || async { vault_items::list(db, vault).await.map_err(failed) };

    let kind = request.r#type.as_str();
    if matches!(kind, "unlock" | "search" | "fill" | "totp" | "copy" | "generate" | "save" | "open") {
        hub.user_acted();
    }

    match kind {
        "status" => {
            let mut body = settings(hub.is_locked().await);
            body["touchId"] = json!(hub.desktop.touch_id_on().await);
            success(id, body)
        }
        "unlock" => {
            let site = match request.url {
                None => None,
                url => page(url)?.host_str().map(str::to_string),
            };
            hub.unlock(browser.name, site).await?;
            success(id, json!({}))
        }
        "logins" => {
            let page = page(request.url)?;
            let mut items = list().await?;
            items.retain(|item| has_login(item) && matches(item, &page));
            items.sort_by(|a, b| {
                (b.favorite, &b.last_used_at).cmp(&(a.favorite, &a.last_used_at))
            });
            let items: Vec<PublicItem> = items.iter().map(Into::into).collect();
            success(id, json!({ "items": items }))
        }
        "search" => {
            let query = match request.query {
                Some(query) if !query.is_empty() => line(Some(query), 200, "search")?.to_lowercase(),
                _ => String::new(),
            };
            let found = |text: &Option<String>| {
                text.as_ref().is_some_and(|text| text.to_lowercase().contains(&query))
            };
            let items = list().await?;
            let items: Vec<PublicItem> = items
                .iter()
                .filter(|item| has_login(item))
                .filter(|item| {
                    item.name.to_lowercase().contains(&query)
                        || found(&item.username)
                        || found(&item.url)
                        || found(&item.service_name)
                })
                .take(MAX_SEARCH_RESULTS)
                .map(Into::into)
                .collect();
            success(id, json!({ "items": items }))
        }
        "fill" => {
            let (wanted, page) = (item_id(request.item_id)?, page(request.url)?);
            hub.count_secret()?;
            let item = find(list().await?, &wanted)?;
            require_match(&item, &page)?;
            let password = vault_items::password(db, vault, &item.id).await.map_err(failed)?;
            let totp = if item.has_totp {
                vault_items::totp(db, vault, &item.id).await.map_err(failed)?
            } else {
                None
            };
            success(
                id,
                Filled {
                    username: item.username.as_deref().unwrap_or_default(),
                    password: password.as_deref().map_or("", String::as_str),
                    totp: totp.map(|totp| totp.code),
                },
            )
        }
        "totp" => {
            let (wanted, page) = (item_id(request.item_id)?, page(request.url)?);
            hub.count_secret()?;
            let item = find(list().await?, &wanted)?;
            require_match(&item, &page)?;
            let totp = vault_items::totp(db, vault, &item.id)
                .await
                .map_err(failed)?
                .ok_or_else(|| Fault::new("not_found", "This item has no one-time code."))?;
            success(
                id,
                json!({
                    "code": totp.code,
                    "remainingSeconds": totp.remaining_seconds,
                    "period": totp.period,
                }),
            )
        }
        // The secret goes to the clipboard and not to the browser, so the page
        // doesn't matter
        "copy" => {
            let value = match (request.item_id, request.field, request.value) {
                (None, None, value) => secret(value, "text")?,
                (Some(wanted), Some(field), None) => {
                    let wanted = item_id(Some(wanted))?;
                    if !matches!(field.as_str(), "username" | "password" | "totp") {
                        return Err(Fault::bad("field"));
                    }
                    hub.count_secret()?;
                    let item = find(list().await?, &wanted)?;
                    match field.as_str() {
                        "username" => item.username.map(Zeroizing::new),
                        "password" => {
                            vault_items::password(db, vault, &item.id).await.map_err(failed)?
                        }
                        _ => vault_items::totp(db, vault, &item.id)
                            .await
                            .map_err(failed)?
                            .map(|totp| Zeroizing::new(totp.code)),
                    }
                    .ok_or_else(|| Fault::new("not_found", "This item doesn't have that."))?
                }
                _ => return Err(Fault::bad("item")),
            };
            hub.desktop.copy(value).map_err(|error| {
                eprintln!("[browser] couldn't copy: {error}");
                Fault::new("failed", "Badami couldn't use the clipboard.")
            })?;
            success(id, json!({ "clearsInSeconds": CLIPBOARD_SECONDS }))
        }
        "generate" => {
            let options = request.options.unwrap_or_default();
            if options.length.is_some_and(|length| !(4..=128).contains(&length)) {
                return Err(Fault::bad("length"));
            }
            let generated = generate_password(PasswordOptions {
                length: options.length,
                uppercase: options.uppercase,
                lowercase: options.lowercase,
                numbers: options.numbers,
                symbols: options.symbols,
                exclude_ambiguous: options.exclude_ambiguous,
            })
            .map_err(|error| Fault::new("bad_request", error))?;
            success(id, json!({ "password": Zeroizing::new(generated.password).as_str() }))
        }
        "checkLogin" => {
            // Also while locked, so that the extension doesn't keep the login
            if !hub.offers_to_save() {
                return Err(Fault::new("denied", "Offering to save logins is turned off in Badami."));
            }
            let page = page(request.url)?;
            let username = optional_line(request.username, 500, "username")?;
            let password = secret(request.password, "password")?;
            hub.count_check()?;
            let mut known = list().await?;
            known.retain(|item| {
                item.has_password
                    && matches(item, &page)
                    && (username.is_empty()
                        || item.username.as_ref().is_some_and(|name| name.eq_ignore_ascii_case(&username)))
            });
            if known.is_empty() || (username.is_empty() && known.len() > 1) {
                return success(id, json!({ "result": "new" }));
            }
            for item in &known {
                let stored = vault_items::password(db, vault, &item.id).await.map_err(failed)?;
                let same = stored.is_some_and(|stored| {
                    bool::from(stored.as_bytes().ct_eq(password.as_bytes()))
                });
                if same {
                    return success(id, json!({ "result": "same", "itemId": item.id, "name": item.name }));
                }
            }
            let item = &known[0];
            success(id, json!({ "result": "changed", "itemId": item.id, "name": item.name }))
        }
        "save" => {
            let page = page(request.url)?;
            let name = optional_line(request.name, 200, "name")?;
            let username = optional_line(request.username, 500, "username")?;
            let password = secret(request.password, "password")?;
            let host = page.host_str().unwrap_or_default().to_string();
            let mut login = NewLogin {
                id: None,
                name: if name.is_empty() { host } else { name },
                username: Some(username).filter(|username| !username.is_empty()),
                password,
                // The rest of an address can hold secrets, such as a reset link
                url: Some(page.origin().ascii_serialization()),
            };
            if let Some(wanted) = request.item_id {
                // Another site must not be able to replace this password
                let item = find(list().await?, &item_id(Some(wanted))?)?;
                require_match(&item, &page)?;
                login.name = item.name;
                login.id = Some(item.id);
            }
            let saved = vault_items::save_login(db, vault, login).await.map_err(failed)?;
            success(id, json!({ "itemId": saved }))
        }
        "open" => {
            let item = request.item_id.map(|id| item_id(Some(id))).transpose()?;
            hub.desktop.open(item.as_deref());
            success(id, json!({}))
        }
        _ => Err(Fault::new("bad_request", "Badami doesn't know this request.")),
    }
}

fn find(items: Vec<VaultItem>, id: &str) -> Answer<VaultItem> {
    items
        .into_iter()
        .find(|item| item.id == id)
        .ok_or_else(|| Fault::new("not_found", "This item isn't in Badami any more."))
}

fn require_match(item: &VaultItem, page: &Url) -> Answer<()> {
    if matches(item, page) {
        return Ok(());
    }
    Err(Fault::new("no_match", "This item belongs to another website."))
}

fn vault_fault(hub: &Hub, error: String) -> Fault {
    // It can also be locked between two steps, with another text
    if error == VAULT_LOCKED || hub.desktop.vault().get_key().is_err() {
        return Fault::new("locked", "Unlock Badami first.");
    }
    eprintln!("[browser] vault: {error}");
    Fault::new("failed", "Badami couldn't use the vault. Open Badami to see why.")
}

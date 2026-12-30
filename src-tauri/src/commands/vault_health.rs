//! Weak, reused, old and leaked passwords.

use super::db::DbState;
use super::password_gen::estimate_strength;
use super::vault::VaultState;
use super::vault_items::{is_local, stored_url};
use super::vault_rows::{read_items, StoredItem};
use futures_util::{stream, StreamExt, TryStreamExt};
use serde::Serialize;
use sha1::{Digest, Sha1};
use std::collections::{HashMap, HashSet};
use zeroize::Zeroizing;

/// Scores under this count as weak
const WEAK_UNDER: u8 = 3;
const RANGE_API: &str = "https://api.pwnedpasswords.com/range";

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ItemHealth {
    pub id: String,
    pub weak: bool,
    pub reused_with: Vec<String>,
    /// Days since the password was changed, or since the item was added
    pub old_days: i64,
    /// A website of the item isn't encrypted on its way
    pub insecure_url: bool,
}

#[derive(Serialize, Debug)]
pub struct HealthReport {
    pub items: Vec<ItemHealth>,
}

/// Items outside the trash that have a password, with that password.
async fn passwords(
    db: &DbState,
    vault: &VaultState,
) -> Result<Vec<(StoredItem, Zeroizing<String>)>, String> {
    let keys = vault.keys(db).await?;
    let items = read_items(db, None).await?;
    Ok(items
        .into_iter()
        .filter(|item| item.deleted_at.is_none())
        .filter_map(|item| {
            item.read(&keys)?;
            let password = item.field("password")?.encrypted.as_ref()?.open(&keys)?;
            (!password.is_empty()).then_some((item, password))
        })
        .collect())
}

fn days_since(time: &str) -> i64 {
    // SQLite's datetime() has no zone; it is UTC
    chrono::DateTime::parse_from_rfc3339(time)
        .map(|time| time.to_utc())
        .or_else(|_| {
            chrono::NaiveDateTime::parse_from_str(time, "%Y-%m-%d %H:%M:%S").map(|t| t.and_utc())
        })
        .map_or(0, |time| (chrono::Utc::now() - time).num_days().max(0))
}

pub async fn health(db: &DbState, vault: &VaultState) -> Result<HealthReport, String> {
    let keys = vault.keys(db).await?;
    let items = passwords(db, vault).await?;
    let work = move || {
        let mut same: HashMap<&str, Vec<&str>> = HashMap::new();
        for (item, password) in &items {
            same.entry(password.as_str()).or_default().push(&item.id);
        }
        let items = items
            .iter()
            .map(|(item, password)| {
                let meta = item.read(&keys).unwrap_or_default();
                let hints = [Some(meta.name.as_str()), meta.username.as_deref()];
                let hints: Vec<&str> = hints.into_iter().flatten().collect();
                let insecure_url = meta.urls.iter().any(|entry| {
                    stored_url(&entry.url)
                        .is_some_and(|url| url.scheme() == "http" && !is_local(&url))
                });
                ItemHealth {
                    id: item.id.clone(),
                    weak: estimate_strength(password, &hints).score < WEAK_UNDER,
                    reused_with: same[password.as_str()]
                        .iter()
                        .filter(|id| **id != item.id)
                        .map(|id| id.to_string())
                        .collect(),
                    old_days: days_since(
                        item.history
                            .iter()
                            .find(|entry| entry.key == "password")
                            .map_or(&item.created_at, |entry| &entry.changed_at),
                    ),
                    insecure_url,
                }
            })
            .collect();
        HealthReport { items }
    };
    tokio::task::spawn_blocking(work).await.map_err(|e| e.to_string())
}

// ─── Leaked passwords ───────────────────────────────────────────────

/// SHA-1 in capitals, as the API has it.
fn leak_hash(password: &str) -> String {
    Sha1::digest(password.as_bytes()).iter().map(|byte| format!("{byte:02X}")).collect()
}

/// How often the rest of a hash is in an answer of `SUFFIX:COUNT` lines.
fn count_in(answer: &str, suffix: &str) -> u64 {
    answer
        .lines()
        .filter_map(|line| line.trim().split_once(':'))
        .find(|(known, _)| known.eq_ignore_ascii_case(suffix))
        .and_then(|(_, count)| count.trim().parse().ok())
        .unwrap_or(0)
}

/// How often the password of each item is in known leaks. Only the first five
/// characters of a hash go to the server, which answers with hundreds of
/// hashes that start with them.
async fn breaches(
    db: &DbState,
    vault: &VaultState,
    ids: &[String],
    api: &str,
) -> Result<HashMap<String, u64>, String> {
    let hashes: HashMap<String, String> = passwords(db, vault)
        .await?
        .iter()
        .filter(|(item, _)| ids.contains(&item.id))
        .map(|(item, password)| (item.id.clone(), leak_hash(password)))
        .collect();
    let failed = |_| "Couldn't reach haveibeenpwned.com. Check your connection and try again.";
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .user_agent("Badami")
        .build()
        .map_err(failed)?;
    let prefixes: HashSet<String> = hashes.values().map(|hash| hash[..5].to_string()).collect();
    let answers: HashMap<String, String> = stream::iter(prefixes)
        .map(|prefix| {
            // Padding hides how many hashes there are
            let request = client.get(format!("{api}/{prefix}")).header("Add-Padding", "true");
            async move {
                let response = request.send().await?.error_for_status()?;
                Ok::<_, reqwest::Error>((prefix, response.text().await?))
            }
        })
        .buffer_unordered(6)
        .try_collect()
        .await
        .map_err(failed)?;
    Ok(hashes
        .into_iter()
        .map(|(id, hash)| {
            let count = answers.get(&hash[..5]).map_or(0, |answer| count_in(answer, &hash[5..]));
            (id, count)
        })
        .collect())
}

// ─── Tauri commands ─────────────────────────────────────────────────

#[tauri::command]
pub async fn vault_health(
    db: tauri::State<'_, DbState>,
    state: tauri::State<'_, VaultState>,
) -> Result<HealthReport, String> {
    health(&db, &state).await
}

/// Only for a click of the user, because it asks another server.
#[tauri::command]
pub async fn vault_breach_check(
    ids: Vec<String>,
    db: tauri::State<'_, DbState>,
    state: tauri::State<'_, VaultState>,
) -> Result<HashMap<String, u64>, String> {
    breaches(&db, &state, &ids, RANGE_API).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vault_leaks_are_found_by_the_rest_of_the_hash() {
        let hash = leak_hash("password");
        assert_eq!(hash, "5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8");
        let answer = "003D68EB55068C33ACE09247EE4C639306B:3\r\n\
                      1E4C9B93F3F0682250B6CF8331B7EE68FD8:9545824\r\nABC:0";
        assert_eq!(count_in(answer, &hash[5..]), 9_545_824);
        assert_eq!(count_in(answer, "FFF"), 0);
    }
}

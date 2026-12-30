//! Which items Quick Access shows, and in what order.

use super::platform::FrontApp;
use crate::commands::vault_items::VaultItem;

/// Why an item is near the top of the list before anything is typed
#[derive(serde::Serialize, Clone, Copy, PartialEq, PartialOrd, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Group {
    App,
    Favorite,
    Recent,
    Other,
}

struct Entry {
    item: VaultItem,
    name: String,
    username: String,
    service: String,
    hosts: Vec<String>,
    addresses: String,
    group: Group,
}

/// The items with their search texts, made once per opening of the window.
pub struct Index(Vec<Entry>);

impl Index {
    pub fn new(items: Vec<VaultItem>, app: Option<&FrontApp>) -> Self {
        let app = app.and_then(AppKeys::new);
        let lower = |text: &Option<String>| text.as_deref().unwrap_or_default().to_lowercase();
        let mut entries: Vec<Entry> = items
            .into_iter()
            .map(|item| {
                let addresses: Vec<String> = item
                    .url
                    .iter()
                    .chain(item.urls.iter().map(|entry| &entry.url))
                    .map(|url| url.to_lowercase())
                    .collect();
                let mut entry = Entry {
                    name: item.name.to_lowercase(),
                    username: lower(&item.username),
                    service: lower(&item.service_name),
                    hosts: addresses.iter().map(|url| host(url).to_string()).collect(),
                    addresses: addresses.join(" "),
                    group: Group::Other,
                    item,
                };
                entry.group = if app.as_ref().is_some_and(|app| app.fits(&entry)) {
                    Group::App
                } else if entry.item.favorite {
                    Group::Favorite
                } else if entry.item.last_used_at.is_some() {
                    Group::Recent
                } else {
                    Group::Other
                };
                entry
            })
            .collect();
        // The order without a query, and between equally good matches
        entries.sort_by(|a, b| {
            (a.group as u8)
                .cmp(&(b.group as u8))
                .then_with(|| b.item.last_used_at.cmp(&a.item.last_used_at))
                .then_with(|| a.name.cmp(&b.name))
        });
        Self(entries)
    }

    /// The best items, and how many there are in all.
    pub fn search(&self, query: &str, limit: usize) -> (Vec<(&VaultItem, Group)>, usize) {
        let query = query.to_lowercase();
        let words: Vec<&str> = query.split_whitespace().collect();
        let mut found: Vec<(u32, &Entry)> =
            self.0.iter().filter_map(|entry| Some((entry.score(&words)?, entry))).collect();
        // Stable, so equal scores keep the order above
        found.sort_by_key(|(score, _)| std::cmp::Reverse(*score));
        let total = found.len();
        let best = found.into_iter().take(limit).map(|(_, e)| (&e.item, e.group)).collect();
        (best, total)
    }
}

impl Entry {
    /// `None` unless every word is found somewhere.
    fn score(&self, words: &[&str]) -> Option<u32> {
        let mut total = 0;
        for word in words {
            let host = self.hosts.iter().map(|host| quality(host, word)).max().unwrap_or(0);
            total += [
                quality(&self.name, word) * 10,
                quality(&self.service, word) * 8,
                host * 8,
                quality(&self.username, word) * 6,
                u32::from(self.addresses.contains(word)) * 100,
                u32::from(is_abbreviation(word, &self.name)) * 80,
            ]
            .into_iter()
            .max()
            .filter(|best| *best > 0)?;
        }
        Some(total)
    }
}

/// How well one word of the query fits a text, 0 when it doesn't.
fn quality(text: &str, word: &str) -> u32 {
    match text.find(word) {
        None => 0,
        Some(0) if text.len() == word.len() => 100,
        Some(0) => 80,
        Some(_) => {
            let starts_word = text.match_indices(word).any(|(at, _)| {
                text[..at].chars().next_back().is_some_and(|before| !before.is_alphanumeric())
            });
            if starts_word { 60 } else { 35 }
        }
    }
}

/// "gh" for "GitHub": the letters are all there, in order, from the first one.
fn is_abbreviation(word: &str, name: &str) -> bool {
    if word.chars().count() < 2 || word.chars().next() != name.chars().next() {
        return false;
    }
    let mut letters = name.chars();
    word.chars().all(|wanted| letters.any(|letter| letter == wanted))
}

/// The host of an address, which may lack a scheme.
fn host(address: &str) -> &str {
    let rest = address.split_once("://").map_or(address, |(_, rest)| rest);
    let rest = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let rest = rest.rsplit('@').next().unwrap_or_default();
    let rest = rest.split(':').next().unwrap_or_default();
    rest.strip_prefix("www.").unwrap_or(rest)
}

/// What an item can have in common with the app in front.
struct AppKeys {
    /// "slack"
    name: String,
    /// "spotify.com" of com.spotify.client
    domain: Option<String>,
}

/// Their page is not known, so nothing is suggested for them.
const BROWSERS: &[&str] = &[
    "com.apple.safari", "com.google.chrome", "org.mozilla", "com.microsoft.edge", "com.brave.",
    "company.thebrowser", "com.operasoftware", "com.vivaldi", "org.chromium", "app.zen-browser",
    "com.kagi.", "com.duckduckgo", "org.torproject", "ai.perplexity.comet", "com.openai.atlas",
];
const BROWSER_NAMES: &[&str] = &[
    "chrome", "googlechrome", "firefox", "msedge", "microsoftedge", "safari", "brave", "opera",
    "vivaldi", "chromium",
];

fn letters(text: &str) -> String {
    text.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

impl AppKeys {
    fn new(app: &FrontApp) -> Option<Self> {
        let name = letters(&app.name);
        let bundle = app.bundle_id.as_deref().unwrap_or_default().to_lowercase();
        if app.is_self
            || BROWSERS.iter().any(|browser| bundle.starts_with(browser))
            || BROWSER_NAMES.contains(&name.as_str())
        {
            return None;
        }
        let mut parts = bundle.split('.');
        let domain = match (parts.next(), parts.next(), parts.next()) {
            // Nearly every app of macOS itself would suggest the Apple account
            (Some("com"), Some("apple"), _) => None,
            (Some(top), Some(company), Some(_)) => Some(format!("{company}.{top}")),
            _ => None,
        };
        Some(Self { name, domain })
    }

    fn fits(&self, entry: &Entry) -> bool {
        let same_name = |text: &str| {
            // "Slack (work)" fits Slack, "Notesnook" doesn't fit Notes
            self.name.chars().count() >= 3
                && (letters(text) == self.name
                    || text
                        .split(|c: char| !c.is_alphanumeric())
                        .next()
                        .is_some_and(|first| first == self.name))
        };
        same_name(&entry.name)
            || same_name(&entry.service)
            || entry.hosts.iter().any(|host| {
                let labels: Vec<&str> = host.split('.').collect();
                let owner = labels.len().checked_sub(2).map(|at| labels[at]);
                (self.name.chars().count() >= 3 && owner == Some(self.name.as_str()))
                    || self.domain.as_deref().is_some_and(|domain| {
                        host.strip_suffix(domain)
                            .is_some_and(|rest| rest.is_empty() || rest.ends_with('.'))
                    })
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(name: &str, username: &str, url: &str) -> VaultItem {
        let some = |text: &str| (!text.is_empty()).then(|| text.to_string());
        VaultItem {
            id: name.to_string(),
            r#type: "web_login".into(),
            name: name.into(),
            username: some(username),
            url: some(url),
            urls: vec![],
            service_name: None,
            has_password: true,
            has_totp: false,
            favorite: false,
            last_used_at: None,
        }
    }

    fn app(name: &str, bundle_id: &str) -> FrontApp {
        FrontApp {
            pid: 1,
            name: name.into(),
            bundle_id: Some(bundle_id.into()),
            is_self: false,
            window: 0,
        }
    }

    fn names(index: &Index, query: &str) -> Vec<String> {
        index.search(query, 50).0.into_iter().map(|(item, _)| item.name.clone()).collect()
    }

    #[test]
    fn the_name_counts_more_than_the_address_and_the_username() {
        let index = Index::new(
            vec![
                item("Work mail", "github@example.com", ""),
                item("Deploy key", "", "https://github.com/org"),
                item("My GitHub", "", ""),
                item("GitHub", "", ""),
                item("Bank", "me", "https://bank.example"),
            ],
            None,
        );
        assert_eq!(names(&index, "GITHUB"), ["GitHub", "Deploy key", "My GitHub", "Work mail"]);
        assert_eq!(names(&index, "bank me"), ["Bank"]);
        assert_eq!(names(&index, "gh"), ["GitHub"]);
        assert_eq!(names(&index, "github.com/org"), ["Deploy key"]);
        assert!(names(&index, "bank github").is_empty());
    }

    #[test]
    fn without_a_query_app_then_favorites_then_last_used() {
        let mut favorite = item("Favorite", "", "");
        favorite.favorite = true;
        let mut old = item("Used before", "", "");
        old.last_used_at = Some("2026-01-01T00:00:00Z".into());
        let mut new = item("Used today", "", "");
        new.last_used_at = Some("2026-02-01T00:00:00Z".into());
        let items = vec![item("Another", "", ""), old, new, favorite, item("Slack (work)", "", "")];
        let index = Index::new(items, Some(&app("Slack", "com.tinyspeck.slackmacgap")));
        assert_eq!(
            names(&index, ""),
            ["Slack (work)", "Favorite", "Used today", "Used before", "Another"]
        );
    }

    #[test]
    fn the_app_in_front_fits_by_name_and_by_domain_only() {
        let group = |item: VaultItem, app: FrontApp| Index::new(vec![item], Some(&app)).0[0].group;
        let spotify = || app("Spotify", "com.spotify.client");
        assert_eq!(group(item("Music", "", "https://accounts.spotify.com"), spotify()), Group::App);
        assert_eq!(group(item("Music", "", "https://spotify.com.evil.net"), spotify()), Group::Other);
        assert_eq!(group(item("Music", "", "https://notspotify.com"), spotify()), Group::Other);
        let notes = app("Notes", "com.apple.Notes");
        assert_eq!(group(item("Notesnook", "", "https://apple.com"), notes), Group::Other);
        let browser = app("Google Chrome", "com.google.Chrome");
        assert_eq!(group(item("Google", "", "https://google.com"), browser), Group::Other);
    }

    #[test]
    fn other_scripts_and_odd_addresses_are_searchable() {
        let index = Index::new(
            vec![
                item("Çalışma", "ÖMER", "http://user:pw@www.example.com:8080/x"),
                item("日本の銀行", "", "not a url"),
            ],
            None,
        );
        assert_eq!(names(&index, "çalış"), ["Çalışma"]);
        assert_eq!(names(&index, "ömer"), ["Çalışma"]);
        assert_eq!(names(&index, "銀行"), ["日本の銀行"]);
        assert_eq!(index.0.iter().filter(|e| e.hosts == ["example.com"]).count(), 1);
    }

    #[test]
    fn two_thousand_items_stay_fast() {
        let items = (0..2000)
            .map(|n| item(&format!("Item {n}"), &format!("user{n}@example.com"), "https://example.com"))
            .collect();
        let index = Index::new(items, None);
        let start = std::time::Instant::now();
        let (best, total) = index.search("item 19 example", 50);
        let took = start.elapsed();
        assert_eq!((best.len(), total > 50), (50, true));
        eprintln!("search in 2,000 items: {took:?}");
        // Far above what it takes, also without optimisation on a busy machine
        assert!(took.as_millis() < 500, "{took:?}");
    }
}

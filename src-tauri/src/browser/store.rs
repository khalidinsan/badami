//! What the browser link remembers on this computer, in a file beside the
//! socket: the settings, and the browsers that were paired.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::{Path, PathBuf};
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

const FILE: &str = "browser.json";
/// The last use is shown by the minute, so not every request writes the file.
const LAST_USE_STEP_SECONDS: i64 = 60;

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", default)]
struct Data {
    enabled: bool,
    offer_to_save: bool,
    paired: Vec<StoredBrowser>,
}

impl Default for Data {
    fn default() -> Self {
        Self { enabled: false, offer_to_save: true, paired: Vec::new() }
    }
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct StoredBrowser {
    #[serde(flatten)]
    browser: PairedBrowser,
    /// SHA-256 of the token. The token is random, so it needs no slow hash.
    token_hash: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PairedBrowser {
    pub id: String,
    pub name: String,
    /// Id in the list of known browsers
    pub browser: Option<String>,
    pub paired_at: String,
    pub last_used_at: String,
}

fn read(dir: &Path) -> Data {
    std::fs::read(dir.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

pub fn is_turned_off(dir: &Path) -> bool {
    !read(dir).enabled
}

pub fn token_hash(token: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(token))
}

fn random<const N: usize>() -> Zeroizing<String> {
    let mut bytes = Zeroizing::new([0u8; N]);
    OsRng.fill_bytes(bytes.as_mut());
    Zeroizing::new(URL_SAFE_NO_PAD.encode(bytes.as_ref()))
}

pub struct Store {
    dir: PathBuf,
    data: Data,
}

impl Store {
    pub fn open(dir: PathBuf) -> Self {
        Self { data: read(&dir), dir }
    }

    /// Nothing changes when it can't be saved.
    fn change(&mut self, change: impl FnOnce(&mut Data)) -> Result<(), String> {
        let mut data = self.data.clone();
        change(&mut data);
        self.write(&data)
            .map_err(|e| format!("Couldn't save the browser settings: {e}"))?;
        self.data = data;
        Ok(())
    }

    fn write(&self, data: &Data) -> std::io::Result<()> {
        std::fs::create_dir_all(&self.dir)?;
        let temp = self.dir.join(format!("{FILE}.tmp"));
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut file = options.open(&temp)?;
        file.write_all(&serde_json::to_vec(data)?)?;
        file.sync_all()?;
        std::fs::rename(temp, self.dir.join(FILE))
    }

    pub fn is_enabled(&self) -> bool {
        self.data.enabled
    }

    pub fn set_enabled(&mut self, on: bool) -> Result<(), String> {
        self.change(|data| data.enabled = on)
    }

    pub fn offers_to_save(&self) -> bool {
        self.data.offer_to_save
    }

    pub fn set_offer_to_save(&mut self, on: bool) -> Result<(), String> {
        self.change(|data| data.offer_to_save = on)
    }

    pub fn paired(&self) -> Vec<PairedBrowser> {
        self.data.paired.iter().map(|stored| stored.browser.clone()).collect()
    }

    /// The paired browser with this token. Notes that it was used.
    pub fn authenticate(&mut self, token: &str) -> Option<PairedBrowser> {
        let hash = token_hash(token);
        let index = self.data.paired.iter().fold(None, |found, stored| {
            let same = bool::from(stored.token_hash.as_bytes().ct_eq(hash.as_bytes()));
            if same { Some(&stored.browser.id) } else { found }
        });
        let index = index.and_then(|id| self.position(id))?;
        let now = chrono::Utc::now();
        let last_use = chrono::DateTime::parse_from_rfc3339(&self.data.paired[index].browser.last_used_at);
        if last_use.map_or(true, |at| (now - at.to_utc()).num_seconds() >= LAST_USE_STEP_SECONDS) {
            // Only for the list in Settings, so a full disk doesn't stop filling
            let _ = self.change(|data| data.paired[index].browser.last_used_at = now.to_rfc3339());
        }
        Some(self.data.paired[index].browser.clone())
    }

    fn position(&self, id: &str) -> Option<usize> {
        self.data.paired.iter().position(|stored| stored.browser.id == id)
    }

    /// Returns the token, which only the browser keeps.
    pub fn pair(&mut self, name: String, browser: Option<String>) -> Result<Zeroizing<String>, String> {
        let token = random::<32>();
        let now = chrono::Utc::now().to_rfc3339();
        let stored = StoredBrowser {
            browser: PairedBrowser {
                id: random::<12>().to_string(),
                name,
                browser,
                paired_at: now.clone(),
                last_used_at: now,
            },
            token_hash: token_hash(&token),
        };
        self.change(|data| data.paired.push(stored))?;
        Ok(token)
    }

    pub fn forget(&mut self, id: &str) -> Result<(), String> {
        self.change(|data| data.paired.retain(|stored| stored.browser.id != id))
    }
}

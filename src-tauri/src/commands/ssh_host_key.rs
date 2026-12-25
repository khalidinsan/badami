//! Trust-on-first-use verification of SSH server host keys.
//!
//! Must run after the handshake and before authentication, so that secrets are
//! never sent to a server whose identity the user has not accepted.

use base64::Engine;
use ssh2::{HashType, Session};
use std::collections::BTreeMap;
use std::fs;
use std::io::ErrorKind;
use std::path::Path;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

/// `host:port` to the SHA-256 fingerprint the user trusted.
type KnownHosts = BTreeMap<String, String>;

/// Serialises checks, so opening a terminal and a file manager together asks once.
static LOCK: Mutex<()> = Mutex::new(());

/// Check the server's host key, asking the user about new or changed ones.
/// Blocks on a dialog: call it from a blocking thread, never the main one.
pub fn verify(app: &AppHandle, session: &Session, host: &str, port: u16) -> Result<(), String> {
    let hash = session
        .host_key_hash(HashType::Sha256)
        .ok_or("Host key verification failed: the server sent no host key")?;
    // Same format as `ssh-keygen -lf`, so users can compare the two.
    let fingerprint = format!(
        "SHA256:{}",
        base64::engine::general_purpose::STANDARD_NO_PAD.encode(hash)
    );
    let store = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Host key verification failed: {e}"))?
        .join("ssh_known_hosts.json");
    let server = format!("{}:{port}", host.to_lowercase());

    check(&store, &server, &fingerprint, |trusted| {
        let (title, message, accept, kind) = match trusted {
            None => (
                "Unknown SSH server",
                format!(
                    "This is the first connection to {server}.\n\nHost key fingerprint:\n{fingerprint}\n\nTrust this server only if the fingerprint is the one you expect."
                ),
                "Trust",
                MessageDialogKind::Info,
            ),
            Some(old) => (
                "SSH host key changed",
                format!(
                    "The host key of {server} is different from the one you trusted. The server may have been reinstalled, or someone may be intercepting the connection.\n\nTrusted:\n{old}\n\nReceived:\n{fingerprint}\n\nReplace the key only if you know why it changed."
                ),
                "Replace Key",
                MessageDialogKind::Warning,
            ),
        };
        app.dialog()
            .message(message)
            .title(title)
            .kind(kind)
            .buttons(MessageDialogButtons::OkCancelCustom(
                accept.into(),
                "Cancel".into(),
            ))
            .blocking_show()
    })
    .map_err(|e| format!("Host key verification failed: {e}"))
}

/// `ask` receives the previously trusted fingerprint, if any.
fn check(
    store: &Path,
    server: &str,
    fingerprint: &str,
    ask: impl FnOnce(Option<&str>) -> bool,
) -> Result<(), String> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());

    // An unreadable store is an error: treating it as empty would make a
    // changed key look like a first connection.
    let mut known: KnownHosts = match fs::read(store) {
        Ok(data) => serde_json::from_slice(&data)
            .map_err(|e| format!("{} is damaged: {e}", store.display()))?,
        Err(e) if e.kind() == ErrorKind::NotFound => KnownHosts::new(),
        Err(e) => return Err(format!("cannot read {}: {e}", store.display())),
    };

    let trusted = known.get(server).map(String::as_str);
    if trusted == Some(fingerprint) {
        return Ok(());
    }
    if !ask(trusted) {
        return Err(format!("the key of {server} was not trusted"));
    }

    known.insert(server.into(), fingerprint.into());
    let tmp = store.with_extension("json.tmp");
    serde_json::to_vec_pretty(&known)
        .map_err(std::io::Error::from)
        .and_then(|data| fs::write(&tmp, data))
        .and_then(|()| fs::rename(&tmp, store))
        .map_err(|e| format!("cannot save {}: {e}", store.display()))
}

#[cfg(test)]
mod tests {
    use super::check;
    use std::fs;

    #[test]
    fn asks_for_new_and_changed_keys_only() {
        let dir = std::env::temp_dir().join(format!("badami-host-keys-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let store = dir.join("known.json");
        let never = |_: Option<&str>| -> bool { panic!("must not ask") };

        // Declining a new key does not remember it.
        assert!(check(&store, "a:22", "k1", |old| {
            assert_eq!(old, None);
            false
        })
        .is_err());
        assert!(check(&store, "a:22", "k1", |old| old.is_none()).is_ok());
        assert!(check(&store, "a:22", "k1", never).is_ok());

        // Declining a changed key keeps the old one trusted.
        assert!(check(&store, "a:22", "k2", |old| {
            assert_eq!(old, Some("k1"));
            false
        })
        .is_err());
        assert!(check(&store, "a:22", "k1", never).is_ok());

        // Another port is another server.
        assert!(check(&store, "a:2222", "k2", |old| old.is_none()).is_ok());

        assert!(check(&store, "a:22", "k2", |_| true).is_ok());
        assert!(check(&store, "a:22", "k2", never).is_ok());
        assert!(check(&store, "a:2222", "k2", never).is_ok());

        // A damaged store fails instead of looking like a first connection.
        fs::write(&store, "{").unwrap();
        assert!(check(&store, "a:22", "k2", never).is_err());

        fs::remove_dir_all(&dir).unwrap();
    }
}

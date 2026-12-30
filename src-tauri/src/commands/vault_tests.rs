//! Behaviour of the whole vault, on a database file with every migration.

use super::credentials::{self, empty_old_trash, save, CredentialInput};
use super::db::tests::*;
use super::db::DbState;
use super::vault::tests::{vault_in, FakeBiometrics, FakeKeyStore};
use super::vault::*;
use super::vault_change::{ChangeReport, ChangeState, What};
use super::vault_copies;
use super::vault_export::{export, tests::read as read_export};
use super::vault_import::{import, Outcome};
use super::vault_items::{self, ItemUrl, NewLogin, UrlMatch, VaultItem};
use super::vault_rows::{read_items, read_tables, text, Keys, Meta};
use super::{credentials_1_20, vault_1_20};
use libsql::Value;
use serde_json::json;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use url::Url;
use zeroize::Zeroizing;

struct Computer {
    dir: TempDir,
    db: DbState,
    store: FakeKeyStore,
    finger: Arc<FakeBiometrics>,
    vault: VaultState,
}

type Result<T> = std::result::Result<T, String>;

impl Computer {
    async fn new() -> Self {
        let dir = TempDir::new();
        let (store, finger) = (FakeKeyStore::default(), Arc::new(FakeBiometrics::default()));
        let db = local_database(&dir.0).await;
        let vault = vault_in(&dir.0, &store, finger.clone());
        vault.init(&db).await.unwrap();
        Self { dir, db, store, finger, vault }
    }

    /// One with an item and the master password "one", in format 1 or 2.
    async fn with_password(format: i64) -> (Self, String) {
        let pc = Self::new().await;
        let id = pc.save(marked()).await;
        if format == 2 {
            pc.set_password(None, Some("one")).await;
        } else {
            pc.set_password_in_old_app("one").await;
            pc.vault.init(&pc.db).await.unwrap();
            pc.unlock("one").await.unwrap();
        }
        (pc, id)
    }

    /// Badami 1.20 on the same database and keychain. Not opened yet.
    fn old_app(&self) -> vault_1_20::VaultState {
        vault_1_20::vault_with(self.device_key())
    }

    async fn set_password_in_old_app(&self, password: &str) {
        let old = self.old_app();
        old.init(&self.db).await.unwrap();
        old.rekey(&self.db, None, Some(password.into()), None).await.unwrap();
    }

    fn device_key(&self) -> Key {
        *self.store.key().unwrap()
    }

    /// As it is installed: format 2 is switched off.
    async fn installed(format_1_password: Option<&str>) -> (Self, String) {
        let mut pc = Self::new().await;
        let id = pc.save(marked()).await;
        if let Some(password) = format_1_password {
            pc.set_password_in_old_app(password).await;
        }
        pc.restart();
        pc.vault.allows_upgrade = false;
        pc.vault.init(&pc.db).await.unwrap();
        if let Some(password) = format_1_password {
            pc.unlock(password).await.unwrap();
        }
        (pc, id)
    }

    /// Start the app again.
    fn restart(&mut self) {
        self.vault = vault_in(&self.dir.0, &self.store, self.finger.clone());
    }

    async fn sql(&self, sql: &str) {
        self.db.run_transaction(vec![(sql.to_string(), vec![])]).await.unwrap();
    }

    async fn one(&self, sql: &str) -> Option<String> {
        text(query(&self.db, sql, vec![]).await.unwrap().pop().and_then(|mut row| row.pop()))
    }

    async fn rekey(&self, old: Option<&str>, new: Option<&str>) -> Result<ChangeReport> {
        let owned = |password: Option<&str>| password.map(str::to_string);
        self.vault.rekey(&self.db, owned(old), owned(new), None).await
    }

    async fn set_password(&self, old: Option<&str>, new: Option<&str>) -> ChangeReport {
        verified(self.rekey(old, new).await)
    }

    async fn upgrade(&self, password: &str) -> Result<ChangeReport> {
        self.vault.upgrade(&self.db, password.into()).await
    }

    async fn unlock(&self, password: &str) -> Result<VaultStatus> {
        self.vault.unlock(&self.db, password.to_string()).await
    }

    async fn save(&self, input: serde_json::Value) -> String {
        self.try_save(input).await.unwrap()
    }

    async fn try_save(&self, input: serde_json::Value) -> Result<String> {
        save(&self.db, &self.vault, serde_json::from_value(input).unwrap()).await
    }

    async fn password_of(&self, id: &str) -> Result<Option<String>> {
        let password = vault_items::password(&self.db, &self.vault, id).await?;
        Ok(password.map(|password| password.to_string()))
    }

    async fn list(&self) -> Vec<VaultItem> {
        vault_items::list(&self.db, &self.vault).await.unwrap()
    }

    /// Everything about all items, decrypted.
    async fn contents(&self) -> serde_json::Value {
        self.contents_with(&self.vault.keys(&self.db).await.unwrap()).await
    }

    async fn contents_with(&self, keys: &Keys) -> serde_json::Value {
        let items = read_items(&self.db, None).await.unwrap();
        items
            .iter()
            .map(|item| {
                let history: Vec<_> = item
                    .history
                    .iter()
                    .map(|h| (&h.key, h.seq, h.encrypted.as_ref().and_then(|s| s.open(keys))))
                    .collect();
                let fields: Vec<_> =
                    item.fields.iter().map(|f| (&f.id, &f.key, &f.label, f.value(keys))).collect();
                let vars: Vec<_> = item
                    .vars
                    .iter()
                    .map(|v| (&v.id, &v.key, v.encrypted.as_ref().and_then(|s| s.open(keys))))
                    .collect();
                let totp = item
                    .totp
                    .as_ref()
                    .map(|t| (t.digits, t.encrypted.as_ref().and_then(|s| s.open(keys))));
                json!([item.id, item.trusted_meta(keys), item.favorite, item.updated_at,
                       item.deleted_at, fields, vars, totp, history])
            })
            .collect()
    }

    /// Every row of the vault and of what links to it, as it is stored.
    async fn stored(&self) -> Vec<String> {
        let names = [
            "credentials", "credential_fields", "credential_totp", "credential_env_vars",
            "credential_history", "vault_config", "pem_keys", "server_credentials",
            "db_connections", "api_env_variables", "ai_messages", "notifications",
        ];
        let tables = self.db.snapshot(&names.map(|name| (name, "")), None).await.unwrap();
        tables
            .iter()
            .map(|table| {
                let mut rows: Vec<_> = table.rows.iter().map(|row| format!("{row:?}")).collect();
                rows.sort();
                format!("{} {rows:?}", table.name)
            })
            .collect()
    }

    /// The plain words that are in the database file or its WAL.
    fn leaks(&self) -> Vec<&'static str> {
        let files: Vec<u8> = ["badami.db", "badami.db-wal"]
            .iter()
            .flat_map(|name| std::fs::read(self.dir.0.join(name)).unwrap_or_default())
            .collect();
        let has = |word: &str| files.windows(word.len()).any(|part| part == word.as_bytes());
        WORDS.iter().copied().filter(|word| has(word)).collect()
    }

    fn pending(&self) -> Option<ChangeState> {
        self.vault.pending_change().unwrap().map(|report| report.state)
    }

    /// An upgrade that the server has, and this computer couldn't check.
    async fn upgraded_offline(links: bool) -> (Self, String) {
        let (pc, id) = Self::with_password(1).await;
        if links {
            pc.link(&id).await;
        }
        pc.fail(|faults| faults.offline_later = true);
        assert_eq!(pc.upgrade("one").await.unwrap().state, ChangeState::NotDownloaded);
        pc.fail(|faults| faults.offline = false);
        (pc, id)
    }

    async fn stored_known(&self) -> String {
        self.db.device_setting("vault_known").await.unwrap().unwrap()
    }

    fn copies(&self) -> Vec<vault_copies::CopyInfo> {
        vault_copies::list(&self.dir.0.join("vault-backups"), None)
    }

    async fn restore(&self, id: &str, password: &str) -> Result<ChangeReport> {
        self.vault.restore(&self.db, id, password, &[], false).await
    }

    fn fail(&self, set: impl FnOnce(&mut Faults)) {
        set(&mut self.db.faults.lock().unwrap());
    }

    /// A server, a database, a variable and a request that use this item.
    async fn link(&self, id: &str) {
        for sql in [
            "INSERT INTO pem_keys (id, alias, encrypted_data, iv, created_at) \
             VALUES ('pem', 'Key', x'0102', x'03', '')".to_string(),
            format!("INSERT INTO server_credentials (id, name, protocol, host, port, username, \
             auth_type, credential_id, pem_key_id, created_at, updated_at) \
             VALUES ('server', 'S', 'ssh', 'h', 22, 'u', 'password', '{id}', 'pem', '', '')"),
            format!("INSERT INTO db_connections (id, name, engine, credential_id, \
             credential_field, created_at, updated_at) \
             VALUES ('db', 'D', 'mysql', '{id}', 'password', '', '')"),
            "INSERT INTO api_collections (id, name, created_at, updated_at) \
             VALUES ('col', 'C', '', '')".into(),
            "INSERT INTO api_environments (id, collection_id, name, created_at, updated_at) \
             VALUES ('env', 'col', 'E', '', '')".into(),
            format!("INSERT INTO api_env_variables (id, environment_id, var_key, credential_id, \
             credential_field) VALUES ('var', 'env', 'V', '{id}', 'password')"),
            format!("INSERT INTO api_requests (id, collection_id, name, headers, created_at, \
             updated_at) VALUES ('req', 'col', 'R', '{{{{ CRED:{id}:password }}}}', '', '')"),
        ] {
            self.sql(&sql).await;
        }
    }

    async fn links(&self) -> Option<String> {
        self.one("SELECT json_array((SELECT credential_id FROM server_credentials), \
                  (SELECT pem_key_id FROM server_credentials), \
                  (SELECT credential_id FROM db_connections), \
                  (SELECT credential_id FROM api_env_variables))").await
    }
}

fn verified(report: Result<ChangeReport>) -> ChangeReport {
    let report = report.unwrap();
    assert_eq!(report.state, ChangeState::Verified, "{report:?}");
    report
}

const WORDS: [&str; 7] = [
    "NameMarker", "user-marker", "site-marker", "service-marker", "note-marker", "tag-marker",
    "host-marker",
];

fn login(name: &str, username: &str, url: &str, password: &str) -> serde_json::Value {
    json!({
        "type": "web_login", "name": name, "username": username, "url": url,
        "fields": [
            { "key": "url", "label": "URL", "sensitive": false, "value": url },
            { "key": "username", "label": "Username", "sensitive": false, "value": username },
            { "key": "password", "label": "Password", "sensitive": true, "value": password },
        ],
    })
}

fn marked() -> serde_json::Value {
    json!({
        "type": "database", "name": "NameMarker", "username": "user-marker",
        "urls": [
            { "url": "https://site-marker.com", "match": "host" },
            { "url": "https://second.site-marker.com" },
        ],
        "service_name": "service-marker", "notes": "note-marker", "tags": ["tag-marker"],
        "favorite": true,
        "fields": [
            { "key": "host", "label": "Host", "sensitive": false, "value": "host-marker" },
            { "key": "password", "label": "Password", "sensitive": true, "value": "s3cret" },
        ],
        "env_vars": [{ "id": null, "key": "TOKEN", "value": "var-secret" }],
        "totp": { "secret": "JBSWY3DPEHPK3PXP" },
    })
}

/// `marked`, stored as `id` and with another password.
fn with_new_password(id: &str, password: &str) -> serde_json::Value {
    let mut input = marked();
    input["id"] = json!(id);
    input["env_vars"] = json!([]);
    input["fields"][1]["value"] = json!(password);
    input
}

// ─── Format 1, together with Badami 1.20 ────────────────────────────

#[tokio::test]
async fn installing_and_unlocking_changes_nothing() {
    for password in [None, Some("one")] {
        let mut pc = Computer::new().await;
        pc.save(marked()).await;
        if let Some(password) = password {
            pc.set_password_in_old_app(password).await;
        }
        let before = pc.stored().await;
        pc.restart();
        let status = pc.vault.init(&pc.db).await.unwrap();
        assert_eq!((status.format, status.damaged), (1, 0));
        if let Some(password) = password {
            pc.unlock(password).await.unwrap();
        }
        assert_eq!(pc.list().await[0].name, "NameMarker");
        assert_eq!(pc.stored().await, before);
        assert!(pc.copies().is_empty());
    }
}

#[tokio::test]
async fn both_versions_read_and_write_format_1() {
    let (pc, id) = Computer::with_password(1).await;
    let old = pc.old_app();
    assert!(old.init(&pc.db).await.unwrap().is_locked);
    assert_eq!(old.unlock(&pc.db, "one".into()).await.unwrap().unreadable, 0);

    // The old one edits what the new one wrote
    let mut input = login("Changed there", "u", "https://new.com", "from 1.20");
    input["id"] = json!(id);
    input["environment"] = json!("none");
    input["tags"] = json!([]);
    input["env_vars"] = json!([]);
    input["removed_env_vars"] = json!([]);
    credentials_1_20::save(&pc.db, &old, serde_json::from_value(input).unwrap()).await.unwrap();
    assert_eq!(pc.password_of(&id).await.unwrap().unwrap(), "from 1.20");
    let item = &pc.list().await[0];
    assert_eq!((&*item.name, item.url.as_deref()), ("Changed there", Some("https://new.com")));
    // The first address was replaced there, and the others are still right
    let urls: Vec<_> = item.urls.iter().map(|entry| &*entry.url).collect();
    assert_eq!(urls, ["https://new.com", "https://second.site-marker.com"]);

    // And the other way around
    pc.save(with_new_password(&id, "from new")).await;
    let sql = "SELECT encrypted_value, iv FROM credential_fields WHERE field_key = 'password'";
    let row = query(&pc.db, sql, vec![]).await.unwrap().pop().unwrap();
    let [value, iv] = <[Value; 2]>::try_from(row).unwrap();
    let bytes = |value| vault_1_20::value_to_bytes(value);
    assert_eq!(old.decrypt(&bytes(value), &bytes(iv)).unwrap(), "from new");
    assert_eq!(pc.one("SELECT name FROM credentials").await.unwrap(), "NameMarker");
}

#[tokio::test]
async fn a_secret_that_was_never_encrypted_is_not_lost() {
    let (pc, id) = Computer::with_password(1).await;
    pc.sql("UPDATE credential_fields SET plain_value = 'plain secret', encrypted_value = NULL, \
            iv = NULL WHERE field_key = 'password'").await;
    let detail = credentials::tests::detail_json(&pc.db, &pc.vault, &id).await;
    assert_eq!(detail["fields"][1]["plain_value"], "plain secret");
    verified(pc.upgrade("one").await);
    assert_eq!(pc.password_of(&id).await.unwrap().unwrap(), "plain secret");
}

#[tokio::test]
async fn version_1_20_cannot_open_or_change_format_2() {
    let (pc, _) = Computer::with_password(1).await;
    // It is open there while this computer upgrades
    let open = pc.old_app();
    open.init(&pc.db).await.unwrap();
    open.unlock(&pc.db, "one".into()).await.unwrap();
    verified(pc.upgrade("one").await);
    let before = pc.stored().await;

    let mut input = login("Old", "u", "https://a.com", "p");
    for list in ["tags", "env_vars", "removed_env_vars"] {
        input[list] = json!([]);
    }
    input["environment"] = json!("none");
    let input = || serde_json::from_value(input.clone()).unwrap();
    let error = credentials_1_20::save(&pc.db, &open, input()).await.unwrap_err();
    assert!(error.contains("changed on another device"), "{error}");
    assert!(open.get_key().is_err());

    let fresh = pc.old_app();
    assert!(fresh.init(&pc.db).await.unwrap().is_locked);
    assert_eq!(fresh.unlock(&pc.db, "one".into()).await.unwrap_err(), "WRONG_PASSWORD");
    for new in [None, Some("two".to_string())] {
        let result = fresh.rekey(&pc.db, Some("one".into()), new, None).await;
        assert_eq!(result.unwrap_err(), "WRONG_PASSWORD");
    }
    assert!(credentials_1_20::save(&pc.db, &fresh, input()).await.is_err());
    assert_eq!(pc.stored().await, before);
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
#[test]
fn no_test_reaches_the_system_keychain() {
    use super::credential::*;
    use super::vault::{DeviceKeyStore, SystemKeyStore};
    let id = || "x".to_string();
    use_of_keychain_stops(|| save_server_password(id(), id()));
    use_of_keychain_stops(|| get_server_password(id()));
    use_of_keychain_stops(|| delete_server_password(id()));
    use_of_keychain_stops(|| save_server_passphrase(id(), id()));
    use_of_keychain_stops(|| get_server_passphrase(id()));
    use_of_keychain_stops(|| delete_server_passphrase(id()));
    use_of_keychain_stops(|| save_db_password(id(), id()));
    use_of_keychain_stops(|| get_db_password(id()));
    use_of_keychain_stops(|| delete_db_password(id()));
    use_of_keychain_stops(|| SystemKeyStore.load());
    use_of_keychain_stops(|| SystemKeyStore.create());
    #[cfg(target_os = "macos")]
    {
        use super::vault_biometric::{Biometrics, SystemBiometrics};
        use_of_keychain_stops(|| SystemBiometrics.load_key());
        use_of_keychain_stops(|| SystemBiometrics.save_key(&[0; 32]));
        use_of_keychain_stops(|| SystemBiometrics.delete_key());
    }
    sync_token_stops();
}

/// The input that Badami 1.20 takes
fn old_input(input: serde_json::Value) -> credentials_1_20::CredentialInput {
    let mut input = input;
    for list in ["tags", "env_vars", "removed_env_vars"] {
        if input[list].is_null() {
            input[list] = json!([]);
        }
    }
    input["environment"] = json!("none");
    serde_json::from_value(input).unwrap()
}

#[tokio::test]
async fn while_it_is_off_nothing_leads_to_format_2() {
    let (pc, _) = Computer::installed(None).await;
    assert!(!pc.vault.status().unwrap().upgrade_available);
    let states = [(None, Some("one")), (Some("one"), Some("two")), (Some("two"), None)];
    for (old, new) in states {
        let report = pc.rekey(old, new).await.unwrap();
        assert_eq!((report.state, report.backup.is_none()), (ChangeState::Saved, true));
        let status = pc.vault.init(&pc.db).await.unwrap();
        assert_eq!((status.format, status.unreadable, status.pending), (1, 0, false));
        assert_eq!(pc.one("SELECT name FROM credentials").await.unwrap(), "NameMarker");
        assert_eq!(pc.one("SELECT COUNT(encrypted_meta) FROM credentials").await.unwrap(), "0");
        // 1.20 agrees
        let old_app = pc.old_app();
        let status = old_app.init(&pc.db).await.unwrap();
        assert_eq!(status.is_locked, new.is_some());
        if let Some(new) = new {
            assert_eq!(old_app.unlock(&pc.db, new.into()).await.unwrap().unreadable, 0);
        }
    }
    pc.rekey(None, Some("one")).await.unwrap();
    assert_eq!(pc.upgrade("one").await.unwrap_err(), VAULT_UPGRADE_OFF);
    assert_eq!(pc.rekey(Some("bad"), Some("two")).await.unwrap_err(), WRONG_PASSWORD);

    // A copy of a vault in format 2
    let (mut other, _) = Computer::with_password(2).await;
    let copy = other.set_password(Some("one"), Some("two")).await.backup.unwrap();
    let before = other.stored().await;
    other.vault.allows_upgrade = false;
    assert_eq!(other.restore(&copy.id, "one").await.unwrap_err(), VAULT_UPGRADE_OFF);
    assert_eq!(other.rekey(Some("two"), Some("x")).await.unwrap_err(), VAULT_UPGRADE_OFF);
    assert_eq!(other.stored().await, before);
}

#[tokio::test]
async fn a_password_change_in_format_1_is_all_or_nothing_and_keeps_the_history() {
    for (old, new) in [(None, Some("one")), (Some("one"), Some("two")), (Some("one"), None)] {
        let (pc, id) = Computer::installed(old).await;
        pc.save(with_new_password(&id, "newer")).await;
        let (stored, contents) = (pc.stored().await, pc.contents().await);
        let mut steps = 0;
        loop {
            pc.fail(|faults| faults.fail_after = Some(steps));
            let Err(error) = pc.rekey(old, new).await else { break };
            assert!(error.contains("interrupted"), "{error}");
            assert_eq!(pc.stored().await, stored, "after {steps} statements");
            steps += 1;
        }
        println!("format 1 {old:?} -> {new:?}: failed at each of {steps} statements");
        assert_eq!(pc.contents().await, contents);
        assert_eq!(credentials::tests::old_values(&pc.db, &pc.vault, &id).await, ["s3cret"]);
    }
    // An old value that another computer just saved stops it, or it would keep the old key
    let (pc, id) = Computer::installed(Some("one")).await;
    pc.fail(|faults| faults.others = vec![(format!(
        "INSERT INTO credential_history (id, credential_id, field_key, encrypted_value, iv, \
         changed_at, seq) VALUES ('h', '{id}', 'password', '[1]', '[2]', '', 1)"), vec![])]);
    assert_eq!(pc.rekey(Some("one"), Some("two")).await.unwrap_err(), ROWS_CHANGED);
}

#[tokio::test]
async fn a_password_change_in_version_1_20_only_loses_the_old_values() {
    let (pc, id) = Computer::installed(Some("one")).await;
    pc.save(with_new_password(&id, "newer")).await;
    let old = pc.old_app();
    old.init(&pc.db).await.unwrap();
    old.rekey(&pc.db, Some("one".into()), Some("two".into()), None).await.unwrap();

    assert!(pc.vault.init(&pc.db).await.unwrap().is_locked);
    let status = pc.unlock("two").await.unwrap();
    assert_eq!((status.unreadable, status.damaged), (0, 0));
    assert_eq!(pc.password_of(&id).await.unwrap().unwrap(), "newer");
    let keys = pc.vault.open_keys().unwrap();
    let readable = |item: &super::vault_rows::StoredItem| -> Vec<bool> {
        item.history.iter().map(|h| h.encrypted.as_ref().unwrap().open(&keys).is_some()).collect()
    };
    let item = read_items(&pc.db, Some(&id)).await.unwrap().pop().unwrap();
    assert_eq!(readable(&item), [false]);
    // And new ones are kept again
    pc.save(with_new_password(&id, "newest")).await;
    let item = read_items(&pc.db, Some(&id)).await.unwrap().pop().unwrap();
    assert_eq!(readable(&item), [true, false]);
}

#[tokio::test]
async fn a_replica_in_format_1_opens_without_the_local_database() {
    for password in [None, Some("one")] {
        let (pc, id) = Computer::installed(password).await;
        let Computer { dir, db, store, finger, .. } = pc;
        let local = TempDir::new();
        let db = beside_replica(db, &local.0).await;
        without_device(&db).await;
        assert!(db.device_setting("x").await.is_err());
        let mut vault = vault_in(&dir.0, &store, finger.clone());
        vault.allows_upgrade = false;
        let pc = Computer { dir, db, store, finger, vault };
        assert_eq!(pc.vault.init(&pc.db).await.unwrap().is_locked, password.is_some());
        if let Some(password) = password {
            assert_eq!(pc.unlock("bad").await.unwrap_err(), WRONG_PASSWORD);
            pc.unlock(password).await.unwrap();
        }
        assert_eq!(pc.list().await[0].name, "NameMarker");
        assert_eq!(pc.password_of(&id).await.unwrap().unwrap(), "s3cret");
        pc.save(with_new_password(&id, "newer")).await;
        assert_eq!(pc.password_of(&id).await.unwrap().unwrap(), "newer");
    }
}

// ─── Upgrading ──────────────────────────────────────────────────────

#[tokio::test]
async fn an_upgrade_encrypts_every_name_and_leaves_none_in_the_file() {
    let (pc, id) = Computer::with_password(1).await;
    pc.save(with_new_password(&id, "newer")).await;
    pc.link(&id).await;
    let before = pc.contents().await;
    let links = pc.links().await;
    assert_eq!(pc.leaks(), WORDS);

    assert_eq!(pc.upgrade("wrong").await.unwrap_err(), WRONG_PASSWORD);
    assert!(pc.copies().is_empty());
    let report = verified(pc.upgrade("one").await);
    assert_eq!(report.backup.unwrap().opens_with, Some("current"));
    assert_eq!(pc.leaks(), [""; 0]);
    assert_eq!(pc.contents().await, before);
    assert_eq!(pc.links().await, links);
    let status = pc.vault.init(&pc.db).await.unwrap();
    assert_eq!((status.format, status.damaged, status.pending), (2, 0, false));
    assert!(!status.cleanup_pending);
    assert_eq!(pc.upgrade("one").await.unwrap_err(), "This vault is upgraded already.");

    // Changing and removing the password keep everything too
    let report = pc.set_password(Some("one"), Some("two")).await;
    assert_eq!(report.backup.unwrap().opens_with, Some("older"));
    assert_eq!(pc.contents().await, before);
    pc.set_password(Some("two"), None).await;
    assert_eq!(pc.contents().await, before);
    assert_eq!(pc.one("SELECT name FROM credentials").await.unwrap(), "NameMarker");
    // Every copy is still there
    assert_eq!(pc.copies().len(), 3);
}

#[tokio::test]
async fn an_empty_vault_can_be_upgraded() {
    let pc = Computer::new().await;
    pc.set_password(None, Some("one")).await;
    pc.vault.lock().await.unwrap();
    assert_eq!(pc.unlock("two").await.unwrap_err(), WRONG_PASSWORD);
    assert_eq!(pc.unlock("one").await.unwrap().format, 2);
}

#[tokio::test]
async fn a_change_that_stops_at_any_statement_changes_nothing() {
    for (format, old, new) in
        [(1, Some("one"), Some("one")), (2, Some("one"), Some("two")), (2, Some("one"), None)]
    {
        let (pc, id) = Computer::with_password(format).await;
        pc.save(with_new_password(&id, "newer")).await;
        pc.link(&id).await;
        let run = || async {
            match format {
                1 => pc.upgrade("one").await,
                _ => pc.rekey(old, new).await,
            }
        };
        let (before, contents) = (pc.stored().await, pc.contents().await);
        let mut steps = 0;
        loop {
            pc.fail(|faults| faults.fail_after = Some(steps));
            let Err(error) = run().await else { break };
            assert!(error.contains("interrupted"), "{error}");
            assert_eq!(pc.stored().await, before, "after {steps} statements");
            assert_eq!(pc.contents().await, contents);
            assert!(!pc.vault.status().unwrap().pending);
            steps += 1;
        }
        println!("{format} {old:?} -> {new:?}: failed at each of {steps} statements");
        assert!(steps > 12, "{steps}");
        assert_eq!(pc.contents().await, contents);
    }
}

#[tokio::test]
async fn without_a_copy_nothing_is_changed() {
    let (pc, _) = Computer::with_password(1).await;
    let before = pc.stored().await;
    let dir = pc.dir.0.join("vault-backups");
    std::fs::write(&dir, "in the way").unwrap();
    let error = pc.upgrade("one").await.unwrap_err();
    assert!(error.contains("copy of your vault"), "{error}");
    assert_eq!(pc.stored().await, before);
    // Saving goes on in format 1, and the next try makes the copy of everything
    pc.save(login("New", "u", "https://a.com", "p")).await;
    std::fs::remove_file(&dir).unwrap();
    let report = verified(pc.upgrade("one").await);
    assert_eq!(report.backup.unwrap().items, 2);
}

/// Needs a volume with less than 1 MB of free space, see the evidence file.
#[tokio::test]
#[ignore]
async fn a_full_disk_leaves_the_vault_and_its_copies_alone() {
    let small = std::path::PathBuf::from(std::env::var("BADAMI_TEST_SMALL_DISK").unwrap());
    let (mut pc, _) = Computer::with_password(1).await;
    let items = (0..3000).map(|i| login(&format!("{i}"), "me", &format!("https://s{i}.com"), "p"));
    import(&pc.db, &pc.vault, inputs(items.collect()), false).await.unwrap();
    pc.vault = vault_in(&small, &pc.store, pc.finger.clone());
    pc.vault.init(&pc.db).await.unwrap();
    let before = pc.stored().await;
    let error = pc.upgrade("one").await.unwrap_err();
    println!("{error}");
    assert!(error.contains("No space left"), "{error}");
    assert_eq!(pc.stored().await, before);
    assert_eq!(std::fs::read_dir(small.join("vault-backups")).unwrap().count(), 0);
}

#[tokio::test]
async fn the_copy_has_everything_also_what_cannot_be_read() {
    let (pc, id) = Computer::with_password(1).await;
    pc.save(with_new_password(&id, "newer")).await;
    pc.link(&id).await;
    let (lost, iv) = encrypt_value("lost", &[9; 32]).unwrap();
    pc.db
        .run_transaction(vec![(
            format!("INSERT INTO credential_env_vars (id, credential_id, var_key, encrypted_value, \
                     iv) VALUES ('lost', '{id}', 'LOST', ?, ?)"),
            vec![bytes_to_value(&lost), bytes_to_value(&iv)],
        )])
        .await
        .unwrap();
    let names = [
        "credentials", "credential_fields", "credential_totp", "credential_env_vars",
        "credential_history", "vault_config", "pem_keys", "server_credentials", "db_connections",
        "api_env_variables", "api_collection_variables", "api_requests",
    ];
    let before = pc.db.snapshot(&names.map(|name| (name, "")), None).await.unwrap();
    let copy = verified(pc.upgrade("one").await).backup.unwrap();

    let dir = pc.dir.0.join("vault-backups");
    assert!(vault_copies::open(&dir, &copy.id, "wrong").is_err());
    let (saved, _) = vault_copies::open(&dir, &copy.id, "one").unwrap();
    assert!(saved.tables == before);
    assert!(saved.computer_keys.iter().any(|key| **key == pc.device_key()));
    let file = std::fs::read_to_string(dir.join(&copy.id)).unwrap();
    assert!(WORDS.iter().all(|word| !file.contains(word)));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = |path: &std::path::Path| path.metadata().unwrap().permissions().mode() & 0o777;
        assert_eq!((mode(&dir), mode(&dir.join(&copy.id))), (0o700, 0o600));
    }
    // An id can't lead to another file
    for id in ["../badami.db", "vault-../../x.json", "/etc/passwd", ""] {
        assert!(vault_copies::open(&dir, id, "one").is_err(), "{id}");
    }

    // The lost secret is still there as it was, and only its item is marked
    assert_eq!(pc.vault.init(&pc.db).await.unwrap().damaged, 1);
    let raw = "SELECT encrypted_value FROM credential_env_vars WHERE id = 'lost'";
    assert_eq!(pc.one(raw).await, text(Some(bytes_to_value(&lost))));
    pc.vault.repair(&pc.db, &id).await.unwrap();
    assert_eq!(pc.password_of(&id).await.unwrap().unwrap(), "newer");
    assert!(pc.one(raw).await.is_none());
}

#[tokio::test]
async fn a_change_by_another_computer_starts_the_upgrade_again() {
    let plain_note = "INSERT INTO credentials (id, type, name, notes, created_at, updated_at) \
                      VALUES ('note', 'secure_note', 'Late', 'late note', '', '2')";
    for sql in [
        plain_note,
        "UPDATE credentials SET name = 'Late', updated_at = '2'",
        "UPDATE credential_fields SET plain_value = 'late' WHERE field_key = 'host'",
        "DELETE FROM credential_totp",
        "UPDATE credential_env_vars SET var_key = 'LATE'",
    ] {
        let (pc, _) = Computer::with_password(1).await;
        pc.fail(|faults| faults.others = vec![(sql.to_string(), vec![])]);
        let report = verified(pc.upgrade("one").await);
        assert_eq!(pc.copies().len(), 2, "{sql}");
        // The copy that counts has the late change, and so has the vault
        let dir = pc.dir.0.join("vault-backups");
        let (saved, _) = vault_copies::open(&dir, &report.backup.unwrap().id, "one").unwrap();
        let restored = Computer::new().await;
        let present = restored.contents().await;
        assert_eq!(present, json!([]));
        assert_eq!(saved.tables[0].rows.len(), pc.list().await.len());
        assert_eq!(pc.vault.init(&pc.db).await.unwrap().damaged, 0, "{sql}");
        assert_eq!(pc.one("SELECT group_concat(name, '') FROM credentials").await.unwrap(), "");
    }
}

#[tokio::test]
async fn the_state_is_only_verified_when_it_was_read_back() {
    // Never sent, sent without an answer, and saved but not downloaded
    for (lose_request, lose_answer, state) in [
        (true, false, ChangeState::Uncertain),
        (false, true, ChangeState::Uncertain),
        (false, false, ChangeState::NotDownloaded),
    ] {
        for restarts in [false, true] {
            let (mut pc, id) = Computer::with_password(1).await;
            let before = pc.contents().await;
            // Offline right after the transaction
            pc.fail(|faults| {
                faults.lose_request = lose_request;
                faults.lose_answer = lose_answer;
                faults.offline_later = true;
            });
            let report = pc.upgrade("one").await.unwrap();
            assert_eq!(report.state, state);
            if restarts {
                pc.restart();
            }
            // Nothing works until the server was asked
            let arrived = !lose_request;
            let status = pc.vault.init(&pc.db).await.unwrap();
            assert!(status.pending && status.is_locked);
            assert_eq!(pc.pending(), Some(state));
            assert_eq!(pc.unlock("one").await.unwrap_err(), VAULT_PENDING);
            assert_eq!(pc.password_of(&id).await.unwrap_err(), VAULT_PENDING);
            assert_eq!(pc.try_save(marked()).await.unwrap_err(), VAULT_PENDING);
            assert_eq!(pc.rekey(Some("one"), Some("two")).await.unwrap_err(), VAULT_PENDING);

            pc.fail(|faults| faults.offline = false);
            let result = pc.vault.check_change(&pc.db).await.unwrap().state;
            match (arrived, restarts) {
                (true, true) => {
                    assert_eq!(result, ChangeState::NeedsPassword);
                    assert_eq!(pc.unlock("bad").await.unwrap_err(), WRONG_PASSWORD);
                    assert_eq!(pc.pending(), Some(result));
                }
                (true, false) => assert_eq!(result, ChangeState::Verified),
                (false, _) => assert_eq!(result, ChangeState::Rejected),
            }
            // The password is the only step that is left
            let mut status = pc.vault.status().unwrap();
            if status.is_locked {
                status = pc.unlock("one").await.unwrap();
            }
            assert_eq!((status.format, status.pending), (if arrived { 2 } else { 1 }, false));
            assert_eq!(pc.pending(), None);
            assert_eq!(pc.contents().await, before);
        }
    }
}

#[tokio::test]
async fn a_result_that_differs_stays_unchecked_until_the_user_decides() {
    let later = "UPDATE credentials SET updated_at = '2099-01-01T00:00:00.000Z'";
    for (edits, what) in [
        (vec!["DELETE FROM credential_env_vars"], What::Changed),
        // Another time is no proof that somebody edited it
        (vec!["DELETE FROM credential_env_vars", later], What::Edited),
        (vec!["UPDATE credentials SET encrypted_meta = 'AAAA'", later], What::Edited),
        (vec!["DELETE FROM credentials"], What::Missing),
    ] {
        let (mut pc, id) = Computer::upgraded_offline(false).await;
        for edit in edits {
            pc.sql(edit).await;
        }
        let report = pc.vault.check_change(&pc.db).await.unwrap();
        assert_eq!(report.state, ChangeState::NotVerified);
        assert_eq!((report.differs.len(), &report.differs[0].id), (1, &id));
        assert_eq!(report.differs[0].what, what);
        let copy = report.backup.unwrap().id;

        for _ in 0..2 {
            assert_eq!(pc.password_of(&id).await.unwrap_err(), VAULT_PENDING);
            assert_eq!(pc.restore(&copy, "bad").await.unwrap_err(), WRONG_PASSWORD);
            assert!(vault_copies::delete(&pc.db, &pc.vault, &copy).await.is_err());
            // Nothing was cleaned up, because nothing was proven
            assert!(pc.db.device_setting("vault_scrub").await.unwrap().is_some());
            pc.restart();
            assert!(pc.vault.init(&pc.db).await.unwrap().pending);
            assert_eq!(pc.pending(), Some(ChangeState::NeedsPassword));
            // It can't be accepted before it was seen
            assert_eq!(pc.vault.accept_change(&pc.db).await.unwrap_err(), VAULT_PENDING);
            let status = pc.unlock("one").await.unwrap();
            assert!(status.pending && status.is_locked);
            assert_eq!(pc.pending(), Some(ChangeState::NotVerified));
        }
        pc.vault.accept_change(&pc.db).await.unwrap();
        assert_eq!(pc.pending(), None);
        assert_eq!(pc.unlock("one").await.unwrap().format, 2);
        assert!(pc.db.device_setting("vault_scrub").await.unwrap().is_none());
        verified(pc.restore(&copy, "one").await);
        pc.unlock("one").await.unwrap();
        assert_eq!(pc.password_of(&id).await.unwrap().unwrap(), "s3cret");
    }
}

#[tokio::test]
async fn a_server_that_answers_with_less_protection_is_never_believed() {
    async fn known(pc: &Computer) -> String {
        pc.db.device_setting("vault_known").await.unwrap().unwrap()
    }
    // Cases A and B of the review, and a vault of format 1 with another password
    for sql in [
        "UPDATE vault_config SET format = 1, has_master_password = 0",
        "UPDATE vault_config SET format = 1, has_master_password = 0, argon2_salt = NULL",
        "UPDATE vault_config SET format = 1, argon2_salt = '[1,2,3]'",
        "UPDATE vault_config SET format = 1",
        "UPDATE vault_config SET has_master_password = 0",
    ] {
        for restarts in [false, true] {
            let (mut pc, id) = Computer::with_password(2).await;
            let before = known(&pc).await;
            assert_eq!(before, r#"{"format":2,"has_password":true}"#);
            pc.fail(|faults| faults.offline_later = true);
            pc.rekey(Some("one"), Some("two")).await.unwrap();
            pc.fail(|faults| faults.offline = false);
            pc.sql(sql).await;
            if restarts {
                pc.restart();
            }
            let status = pc.vault.init(&pc.db).await.unwrap();
            assert!(status.pending && status.is_locked, "{sql}");
            assert_eq!(pc.pending(), Some(ChangeState::NotVerified), "{sql}");
            assert_eq!(pc.unlock("two").await.unwrap_err(), VAULT_PENDING);
            assert_eq!(pc.vault.accept_downgrade(&pc.db).await.unwrap_err(), VAULT_PENDING);
            assert_eq!(known(&pc).await, before);
            // Taking it as it is doesn't lower what this computer expects
            assert_eq!(pc.vault.accept_change(&pc.db).await.unwrap_err(), VAULT_DOWNGRADED);
            assert_eq!(known(&pc).await, before);
            assert!(pc.password_of(&id).await.is_err());
            assert!(pc.try_save(marked()).await.is_err());
        }
    }
}

#[tokio::test]
async fn a_checked_change_is_remembered_as_it_was_asked_for() {
    for new in [Some("two"), None] {
        let (mut pc, id) = Computer::with_password(2).await;
        pc.fail(|faults| faults.offline_later = true);
        pc.rekey(Some("one"), new).await.unwrap();
        pc.fail(|faults| faults.offline = false);
        pc.restart();
        let status = pc.vault.init(&pc.db).await.unwrap();
        assert_eq!(status.pending, new.is_some());
        if let Some(new) = new {
            assert!(!pc.unlock(new).await.unwrap().pending);
        }
        let known = pc.db.device_setting("vault_known").await.unwrap().unwrap();
        let (format, has_password) = (if new.is_some() { 2 } else { 1 }, new.is_some());
        assert_eq!(known, format!(r#"{{"format":{format},"has_password":{has_password}}}"#));
        assert_eq!(pc.password_of(&id).await.unwrap().unwrap(), "s3cret");
    }
}

#[tokio::test]
async fn nothing_reads_or_writes_the_vault_before_the_check() {
    let (pc, id) = Computer::upgraded_offline(false).await;
    pc.sql("DELETE FROM credential_env_vars").await;
    let token = {
        let tables = read_tables(&pc.db, Some(&id)).await.unwrap();
        super::vault_rows::items(&tables)[0].fields[0].encrypted.as_ref().unwrap().token()
    };
    let copy = pc.copies()[0].id.clone();
    let stored = pc.stored().await;
    let (db, vault, ids) = (&pc.db, &pc.vault, vec![id.clone()]);
    macro_rules! refused {
        ($($call:expr),* $(,)?) => { $(
            let error = $call.await.map(|_| ()).unwrap_err();
            assert_eq!(error, VAULT_PENDING, "{}", stringify!($call));
        )* };
    }
    for _ in 0..2 {
        refused!(
            vault_items::list(db, vault),
            vault_items::password(db, vault, &id),
            vault_items::totp(db, vault, &id),
            vault.keys(db),
            pc.try_save(marked()),
            pc.try_save(with_new_password(&id, "x")),
            import(db, vault, inputs(vec![marked()]), false),
            import(db, vault, inputs(vec![marked()]), true),
            credentials::tests::set_trashed(db, vault, &ids, true),
            credentials::tests::set_trashed(db, vault, &ids, false),
            credentials::tests::purge_items(db, vault, &ids),
            vault.repair(db, &id),
            vault.refuse_pending(db),
            pc.rekey(Some("one"), Some("two")),
            pc.upgrade("one"),
            vault.accept_downgrade(db),
            vault.biometric_enable(db),
        );
        assert_eq!(vault.decrypt(&token).unwrap_err(), VAULT_PENDING);
        assert_eq!(vault.get_key().unwrap_err(), VAULT_PENDING);
        assert!(vault.write_session().is_err() && vault.open_keys().is_err());
        // After the first round it was looked at, and it differs
        pc.vault.check_change(db).await.unwrap();
    }
    assert_eq!(pc.stored().await, stored);
    assert_eq!(pc.pending(), Some(ChangeState::NotVerified));
}

/// Requests that the server only gets to after Badami gave up on them.
#[tokio::test]
async fn a_change_that_arrives_late_is_never_missed() {
    for restores in [false, true] {
        for moment in ["before the check", "at the fence", "after the fence"] {
            let (mut pc, id) = Computer::with_password(1).await;
            let before = pc.contents().await;
            let copy = verified(pc.upgrade("one").await).backup.unwrap().id;
            if !restores {
                verified(pc.restore(&copy, "one").await);
                pc.unlock("one").await.unwrap();
            }
            let start = pc.vault.status().unwrap().format;
            pc.fail(|faults| {
                (faults.synced, faults.hold, faults.offline_later) = (true, true, true);
            });
            let report = match restores {
                true => pc.restore(&copy, "one").await,
                false => pc.upgrade("one").await,
            };
            assert_eq!(report.unwrap().state, ChangeState::Uncertain);
            pc.fail(|faults| faults.offline = false);
            match moment {
                "before the check" => drop(release(&pc.db).await.unwrap()),
                "at the fence" => pc.fail(|faults| faults.release_at_next = true),
                _ => {}
            }
            let state = pc.vault.check_change(&pc.db).await.unwrap().state;
            if moment == "after the fence" {
                assert_eq!(state, ChangeState::Rejected);
                let stored = pc.stored().await;
                let error = release(&pc.db).await.unwrap_err();
                assert!(error.contains("vault_config.updated_at"), "{error}");
                assert_eq!(pc.stored().await, stored);
            } else {
                assert_eq!(state, ChangeState::Verified, "{restores} {moment}");
            }
            pc.restart();
            pc.vault.init(&pc.db).await.unwrap();
            let status = pc.unlock("one").await.unwrap();
            let end = if moment == "after the fence" { start } else { 3 - start };
            assert_eq!((status.format, status.pending), (end, false));
            assert_eq!(pc.contents().await, before);
            assert_eq!(pc.password_of(&id).await.unwrap().unwrap(), "s3cret");
        }
    }
}

#[tokio::test]
async fn without_a_confirmed_fence_the_change_stays_open() {
    let (mut pc, _) = Computer::with_password(1).await;
    pc.fail(|faults| (faults.synced, faults.hold, faults.offline_later) = (true, true, true));
    pc.upgrade("one").await.unwrap();
    let held = pc.db.faults.lock().unwrap().held.take();
    // The fence gets no answer: not sent twice, or saved without one
    for lose_request in [true, true, false] {
        pc.fail(|faults| {
            faults.offline = false;
            (faults.lose_request, faults.lose_answer) = (lose_request, !lose_request);
            faults.offline_later = true;
        });
        let state = pc.vault.check_change(&pc.db).await.unwrap().state;
        assert_eq!(state, ChangeState::Uncertain);
        pc.restart();
    }
    // It was saved, and is known again after the restart
    pc.fail(|faults| (faults.offline, faults.held) = (false, held));
    assert_eq!(pc.vault.check_change(&pc.db).await.unwrap().state, ChangeState::Rejected);
    assert!(release(&pc.db).await.is_err());
    assert_eq!(pc.unlock("one").await.unwrap().format, 1);
}

#[tokio::test]
async fn an_error_from_the_server_does_not_prove_that_nothing_changed() {
    for error in [
        "The sync server answered 408 Request Timeout: ",
        "NOT NULL constraint failed: vault_config.updated_at",
        "NOT NULL constraint failed: vault_config.created_at",
    ] {
        for restores in [false, true] {
            let (pc, _) = Computer::with_password(1).await;
            let copy = verified(pc.upgrade("one").await).backup.unwrap().id;
            if !restores {
                verified(pc.restore(&copy, "one").await);
                pc.unlock("one").await.unwrap();
            }
            let copies = pc.copies().len();
            pc.fail(|faults| (faults.synced, faults.wrong_answer) = (true, Some(error.into())));
            verified(match restores {
                true => pc.restore(&copy, "one").await,
                false => pc.upgrade("one").await,
            });
            assert_eq!(pc.copies().len(), copies + 1, "done at the first try");
            assert_eq!(pc.unlock("one").await.unwrap().format, if restores { 1 } else { 2 });
        }
    }
}

#[tokio::test]
async fn a_synced_change_starts_again_or_stops_when_the_server_refused_it() {
    let (pc, id) = Computer::with_password(1).await;
    // An item changes in between: the guard stops it, and the next try has the edit
    let edit = format!("UPDATE credentials SET favorite = 0 WHERE id = '{id}'");
    pc.fail(|faults| (faults.synced, faults.others) = (true, vec![(edit, vec![])]));
    let copies = pc.copies().len();
    verified(pc.upgrade("one").await);
    assert_eq!(pc.copies().len(), copies + 2);
    assert_eq!(pc.one("SELECT favorite FROM credentials").await.unwrap(), "0");
    // Refused at any statement
    let before = pc.contents().await;
    for steps in [0, 1, 2, 5, 8] {
        pc.fail(|faults| faults.fail_after = Some(steps));
        let error = pc.rekey(Some("one"), Some("two")).await.unwrap_err();
        assert!(error.contains("interrupted"), "{error}");
        assert_eq!((pc.pending(), pc.contents().await == before), (None, true));
    }
    pc.set_password(Some("one"), Some("two")).await;
}

#[tokio::test]
async fn a_vault_that_the_password_cannot_open_later_is_not_verified() {
    let changes = [
        "UPDATE vault_config SET verifier = NULL, verifier_iv = NULL",
        "UPDATE vault_config SET verifier = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'",
        "UPDATE vault_config SET verifier_salt = '[1]'",
    ];
    for sql in changes {
        for restores in [false, true] {
            let (mut pc, _) = Computer::with_password(2).await;
            let copy = pc.set_password(Some("one"), Some("two")).await.backup.unwrap().id;
            pc.fail(|faults| faults.offline_later = true);
            if restores {
                pc.restore(&copy, "one").await.unwrap();
            } else {
                pc.rekey(Some("two"), Some("three")).await.unwrap();
            }
            pc.fail(|faults| faults.offline = false);
            pc.sql(sql).await;
            let state = pc.vault.check_change(&pc.db).await.unwrap().state;
            assert_eq!(state, ChangeState::NotVerified, "{sql}");
            pc.restart();
            pc.vault.init(&pc.db).await.unwrap();
            assert_eq!(pc.pending(), Some(ChangeState::NotVerified));
            // The copy is the way out
            verified(pc.restore(&copy, "one").await);
            assert_eq!(pc.unlock("one").await.unwrap().damaged, 0);
        }
    }
}

#[tokio::test]
async fn a_copy_can_be_restored_before_the_change_was_checked() {
    for state in ["needs password", "not verified", "uncertain, saved", "uncertain, lost"] {
        let (mut pc, id) = Computer::with_password(2).await;
        pc.sql("INSERT INTO projects (id, name, created_at, updated_at) VALUES ('p', 'P', '', '')").await;
        pc.sql("UPDATE credentials SET project_id = 'p'").await;
        let before = pc.contents().await;
        let known = pc.stored_known().await;
        pc.fail(|faults| {
            (faults.synced, faults.offline_later) = (true, true);
            faults.lose_answer = state == "uncertain, saved";
            faults.lose_request = state == "uncertain, lost";
        });
        // The new password has a typo that nobody knows
        pc.rekey(Some("one"), Some("x?!")).await.unwrap();
        pc.restart();
        // Without a connection nothing can be restored
        let copy = pc.copies()[0].id.clone();
        assert!(pc.restore(&copy, "one").await.is_err());
        pc.fail(|faults| faults.offline = false);
        if state == "not verified" {
            pc.sql("DELETE FROM credential_totp").await;
            pc.vault.init(&pc.db).await.unwrap();
            pc.unlock("x?!").await.unwrap();
            assert_eq!(pc.pending(), Some(ChangeState::NotVerified));
            pc.restart();
        }
        if !state.starts_with("uncertain") {
            pc.vault.init(&pc.db).await.unwrap();
            assert_eq!(pc.pending(), Some(ChangeState::NeedsPassword));
        }
        let stored = pc.stored().await;
        let marked = || async { pc.vault.unchecked_copies(&pc.db).await.unwrap().into_iter().next() };
        let first = marked().await;
        assert!(first.is_some());

        // Nothing of this decides anything
        assert_eq!(pc.restore(&copy, "bad").await.unwrap_err(), WRONG_PASSWORD);
        assert!(pc.restore("vault-x.json", "one").await.is_err());
        pc.sql("DELETE FROM projects").await;
        let missing = pc.restore(&copy, "one").await.unwrap();
        assert_eq!(missing.state, ChangeState::Incomplete);
        for steps in [0, 3, 9] {
            pc.fail(|faults| faults.fail_after = Some(steps));
            let error = pc.vault.restore(&pc.db, &copy, "one", &missing.missing, false).await.unwrap_err();
            assert!(error.contains("interrupted") || error.contains("didn't answer"), "{error}");
        }
        assert_eq!(marked().await, first);
        assert_eq!(pc.stored_known().await, known);
        if state != "uncertain, lost" {
            assert_eq!(pc.stored().await.len(), stored.len());
            assert!(pc.vault.init(&pc.db).await.unwrap().pending, "{state}");
            assert_eq!(marked().await, first);
        }

        let report = verified(pc.vault.restore(&pc.db, &copy, "one", &missing.missing, false).await);
        assert_eq!(marked().await, None);
        let present = pc.copies().into_iter().find(|c| c.id == report.backup.as_ref().unwrap().id).unwrap();
        assert_eq!(present.is_unopened, state != "uncertain, lost" || present.is_unopened);
        assert!(!pc.unlock("one").await.unwrap().pending);
        let after = pc.contents().await;
        assert_eq!(after, before, "{state}");
        assert_eq!(pc.password_of(&id).await.unwrap().unwrap(), "s3cret");
    }
}

#[tokio::test]
async fn a_restore_that_never_arrived_brings_the_first_change_back() {
    let (mut pc, _) = Computer::with_password(2).await;
    let before = pc.contents().await;
    pc.fail(|faults| (faults.synced, faults.offline_later) = (true, true));
    pc.rekey(Some("one"), Some("two")).await.unwrap();
    pc.fail(|faults| faults.offline = false);
    pc.restart();
    let copy = pc.copies()[0].id.clone();
    let first = pc.vault.unchecked_copies(&pc.db).await.unwrap().into_iter().next();
    // The request of the restore is on its way when the app is closed
    pc.fail(|faults| (faults.hold, faults.offline_later) = (true, true));
    assert_eq!(pc.restore(&copy, "one").await.unwrap().state, ChangeState::Uncertain);
    assert_ne!(pc.vault.unchecked_copies(&pc.db).await.unwrap().into_iter().next(), first);
    pc.restart();
    pc.fail(|faults| faults.offline = false);
    let status = pc.vault.init(&pc.db).await.unwrap();
    assert!(release(&pc.db).await.is_err());
    assert_eq!((status.pending, pc.pending()), (true, Some(ChangeState::NeedsPassword)));
    assert_eq!(pc.vault.unchecked_copies(&pc.db).await.unwrap().into_iter().next(), first);
    let status = pc.unlock("two").await.unwrap();
    assert_eq!((status.is_locked, status.pending), (false, false));
    assert_eq!(pc.contents().await, before);
}

#[tokio::test]
async fn no_copy_of_an_open_change_can_be_deleted() {
    let (mut pc, id) = Computer::with_password(2).await;
    pc.fail(|faults| (faults.synced, faults.offline_later) = (true, true));
    pc.rekey(Some("one"), Some("forgotten")).await.unwrap();
    pc.fail(|faults| faults.offline = false);
    pc.restart();
    let first = pc.copies()[0].id.clone();
    // Two restores without an answer, one on top of the other. Only the first one arrives.
    for arrives in [true, false] {
        pc.fail(|faults| {
            (faults.lose_answer, faults.lose_request) = (arrives, !arrives);
            faults.offline_later = true;
        });
        let state = pc.restore(&first, "one").await.unwrap().state;
        assert_eq!(state, ChangeState::Uncertain);
        pc.fail(|faults| faults.offline = false);
    }
    // The oldest one is from an earlier change, which was checked
    let copies: Vec<_> = pc.copies().into_iter().map(|copy| copy.id).collect();
    assert_eq!(copies.len(), 4);
    assert_eq!(pc.vault.unchecked_copies(&pc.db).await.unwrap(), copies[..3]);
    for copy in &copies[..3] {
        assert!(vault_copies::delete(&pc.db, &pc.vault, copy).await.is_err());
    }
    vault_copies::delete(&pc.db, &pc.vault, &copies[3]).await.unwrap();
    // The second one is undone, and then the first one is found to be right
    assert!(!pc.vault.init(&pc.db).await.unwrap().pending);
    pc.unlock("one").await.unwrap();
    assert_eq!(pc.password_of(&id).await.unwrap().unwrap(), "s3cret");
    vault_copies::delete(&pc.db, &pc.vault, &first).await.unwrap();
}

#[tokio::test]
async fn a_server_without_a_password_gets_no_copy_without_one() {
    let pc = Computer::new().await;
    pc.save(marked()).await;
    let copy = pc.set_password(None, Some("one")).await.backup.unwrap().id;
    pc.fail(|faults| faults.synced = true);
    pc.sql("UPDATE vault_config SET has_master_password = 0").await;
    let stored = pc.stored().await;
    let error = pc.restore(&copy, "one").await.unwrap_err();
    assert!(error.contains("Turn off sync first"), "{error}");
    assert_eq!(pc.stored().await, stored);
    pc.fail(|faults| faults.synced = false);
    verified(pc.restore(&copy, "one").await);
}

#[tokio::test]
async fn a_lost_device_key_does_not_block_the_way_back() {
    let (mut pc, _) = Computer::with_password(2).await;
    add_pem(&pc).await;
    pc.fail(|faults| faults.offline_later = true);
    pc.rekey(Some("one"), Some("forgotten")).await.unwrap();
    pc.fail(|faults| faults.offline = false);
    pc.store.lose();
    pc.restart();
    assert!(pc.vault.init(&pc.db).await.unwrap().pending);
    let copies = || async { pc.vault.unchecked_copies(&pc.db).await.unwrap() };
    let (copy, first) = (pc.copies()[0].id.clone(), copies().await);

    // Without a yes, or without the password of the copy, no key is made
    assert_eq!(pc.restore(&copy, "one").await.unwrap_err(), DEVICE_KEY_MISSING);
    let wrong = pc.vault.restore(&pc.db, &copy, "bad", &[], true).await;
    assert_eq!(wrong.unwrap_err(), WRONG_PASSWORD);
    assert!(pc.store.key().is_none());
    assert_eq!(copies().await, first);

    verified(pc.vault.restore(&pc.db, &copy, "one", &[], true).await);
    assert!(pc.store.key().is_some() && copies().await.is_empty());
    assert!(!pc.unlock("one").await.unwrap().pending);
    assert!(pem_opens(&pc).await);
}

#[tokio::test]
async fn a_key_from_an_older_version_counts_after_a_restore_too() {
    let (pc, _) = Computer::with_password(1).await;
    let (pem, iv) = encrypt_value("PEM", &super::credential::legacy_pem_key()).unwrap();
    pc.db.run_transaction(vec![(
        "INSERT INTO pem_keys (id, alias, encrypted_data, iv, created_at) VALUES ('p', 'P', ?, ?, '')".into(),
        vec![bytes_to_value(&pem), bytes_to_value(&iv)],
    )]).await.unwrap();
    let copy = verified(pc.upgrade("one").await).backup.unwrap().id;
    pc.sql("DELETE FROM pem_keys").await;
    verified(pc.restore(&copy, "one").await);
    assert!(pem_opens(&pc).await);
}

#[tokio::test]
async fn sync_is_only_turned_off_when_no_change_is_open_or_under_way() {
    let Computer { dir, db, store, finger, .. } = Computer::with_password(2).await.0;
    let local = TempDir::new();
    let db = beside_replica(db, &local.0).await;
    let vault = vault_in(&dir.0, &store, finger);
    let is_on = || async { is_synced(&db).await };

    db.set_device_setting("vault_change", Some(&marker_of_another_change().await)).await.unwrap();
    let error = turn_off_sync(&local.0, &db, &vault).await.unwrap_err();
    assert!(error.contains("isn't checked yet") && is_on().await, "{error}");
    db.set_device_setting("vault_change", None).await.unwrap();

    // A change that is under way comes first
    let turn = vault.writes.lock().await;
    let waiting = turn_off_sync(&local.0, &db, &vault);
    assert!(tokio::time::timeout(std::time::Duration::from_millis(200), waiting).await.is_err());
    assert!(is_on().await);
    drop(turn);

    turn_off_sync(&local.0, &db, &vault).await.unwrap();
    assert!(!is_on().await);
    assert_eq!(text(query(&db, "SELECT COUNT(*) FROM credentials", vec![]).await.unwrap()[0].pop()).unwrap(), "1");

    // Nobody knows whether a change is open
    let Computer { db, vault, .. } = Computer::with_password(2).await.0;
    let db = beside_replica(db, &TempDir::new().0).await;
    without_device(&db).await;
    let error = turn_off_sync(&local.0, &db, &vault).await.unwrap_err();
    assert!(error.contains("can't be opened") && is_synced(&db).await, "{error}");
}

#[tokio::test]
async fn an_old_local_vault_settles_nothing() {
    let (pc, _) = Computer::upgraded_offline(false).await;
    let marker = pc.db.device_setting("vault_change").await.unwrap().unwrap();
    // The replica is gone, and `badami.db` shows the vault from before sync
    let other = Computer::with_password(1).await.0;
    let Computer { dir, db, store, finger, .. } = other;
    drop(db);
    let db = stale_copy(&dir.0).await;
    db.set_device_setting("vault_change", Some(&marker)).await.unwrap();
    let vault = vault_in(&dir.0, &store, finger);
    assert!(vault.init(&db).await.unwrap().pending);
    let state = vault.pending_change().unwrap().unwrap().state;
    assert_eq!(state, ChangeState::NotDownloaded);
    assert_eq!(db.device_setting("vault_change").await.unwrap().unwrap(), marker);
    assert!(may_disable_sync(&db).await.unwrap_err().contains("isn't checked yet"));
    db.set_device_setting("vault_change", None).await.unwrap();
    may_disable_sync(&db).await.unwrap();
}

async fn pem_opens(pc: &Computer) -> bool {
    let row = query(&pc.db, "SELECT encrypted_data, iv FROM pem_keys WHERE id = 'p'", vec![]).await.unwrap().pop().unwrap();
    let [data, iv] = <[Value; 2]>::try_from(row).unwrap();
    pc.vault.decrypt_pem(&value_to_bytes(data), &value_to_bytes(iv)).is_ok_and(|pem| pem == "PEM")
}

async fn add_pem(pc: &Computer) {
    let (pem, iv) = encrypt_value("PEM", &pc.device_key()).unwrap();
    pc.db.run_transaction(vec![(
        "INSERT INTO pem_keys (id, alias, encrypted_data, iv, created_at) VALUES ('p', 'P', ?, ?, '')".into(),
        vec![bytes_to_value(&pem), bytes_to_value(&iv)],
    )]).await.unwrap();
}

#[tokio::test]
async fn a_copy_never_misses_a_key_that_its_rows_need() {
    let mut saved = 0;
    for reads in 0..6 {
        let (pc, _) = Computer::with_password(1).await;
        add_pem(&pc).await;
        let key = pc.store.key().unwrap();
        pc.store.deny_after(reads);
        let result = pc.upgrade("one").await;
        pc.store.deny(false);
        for copy in pc.copies() {
            let (copy, _) = vault_copies::open(&pc.dir.0.join("vault-backups"), &copy.id, "one").unwrap();
            assert!(copy.computer_keys.contains(&key), "after {reads} reads");
            saved += 1;
        }
        assert_eq!(result.is_ok(), !pc.copies().is_empty(), "after {reads} reads: {result:?}");
    }
    assert!(saved > 0);
}

#[tokio::test]
async fn a_restore_brings_back_a_key_that_can_no_longer_be_read() {
    let (mut pc, _) = Computer::with_password(1).await;
    add_pem(&pc).await;
    let copy = verified(pc.upgrade("one").await).backup.unwrap().id;
    let iv = "SELECT iv FROM pem_keys";
    let readable = pc.one(iv).await;
    // One that works stays
    verified(pc.restore(&copy, "one").await);
    assert_eq!(pc.one(iv).await, readable);

    pc.store.lose();
    pc.restart();
    pc.vault.init(&pc.db).await.unwrap();
    pc.store.make();
    assert!(!pem_opens(&pc).await);
    pc.fail(|faults| faults.offline_later = true);
    pc.restore(&copy, "one").await.unwrap();
    pc.fail(|faults| faults.offline = false);
    assert_ne!(pc.one(iv).await, readable);
    let good = pc.one(iv).await.unwrap();
    pc.sql("UPDATE pem_keys SET encrypted_data = '[1,2]'").await;
    let report = pc.vault.check_change(&pc.db).await.unwrap();
    assert_eq!((report.state, &report.differs[0].what), (ChangeState::NotVerified, &What::Link));
    verified(pc.restore(&copy, "one").await);
    assert!(pem_opens(&pc).await && pc.one(iv).await.unwrap() != good);
}

#[tokio::test]
async fn small_changes_wait_for_a_change_of_the_whole_vault() {
    let (pc, id) = Computer::with_password(2).await;
    let turn = pc.vault.writes.lock().await;
    let ids = [id];
    let waiting = credentials::tests::set_favorite(&pc.db, &pc.vault, &ids, false);
    tokio::pin!(waiting);
    let early = tokio::time::timeout(std::time::Duration::from_millis(200), &mut waiting).await;
    assert!(early.is_err());
    // Meanwhile the vault gets into a state that nothing may write to
    pc.db.set_device_setting("vault_change", Some(&marker_of_another_change().await)).await.unwrap();
    let stored = pc.stored().await;
    drop(turn);
    assert_eq!(waiting.await.unwrap_err(), VAULT_PENDING);
    assert_eq!(pc.stored().await, stored);
}

async fn marker_of_another_change() -> String {
    let (pc, _) = Computer::upgraded_offline(false).await;
    pc.db.device_setting("vault_change").await.unwrap().unwrap()
}

#[tokio::test]
async fn locking_forgets_the_keys_of_an_unchecked_change() {
    let (pc, _) = Computer::with_password(1).await;
    pc.fail(|faults| {
        faults.lose_request = true;
        faults.offline_later = true;
    });
    assert_eq!(pc.upgrade("one").await.unwrap().state, ChangeState::Uncertain);
    assert!(pc.vault.can_lock());
    pc.vault.lock().await.unwrap();
    assert!(!pc.vault.can_lock());
    assert_eq!(pc.pending(), Some(ChangeState::Uncertain));
}

#[tokio::test]
async fn a_key_that_cannot_be_read_stops_the_upgrade_only_when_a_row_needs_it() {
    for needed in [true, false] {
        for restores in [false, true] {
            let (mut pc, _) = Computer::with_password(1).await;
            let copy = verified(pc.upgrade("one").await).backup.unwrap().id;
            if !restores {
                verified(pc.restore(&copy, "one").await);
                pc.unlock("one").await.unwrap();
            }
            let key = match needed {
                true => pc.device_key(),
                false => super::credential::legacy_pem_key(),
            };
            let (pem, iv) = encrypt_value("PEM", &key).unwrap();
            pc.db.run_transaction(vec![(
                "INSERT INTO pem_keys (id, alias, encrypted_data, iv, created_at) \
                 VALUES ('p', 'P', ?, ?, '')".into(),
                vec![bytes_to_value(&pem), bytes_to_value(&iv)],
            )]).await.unwrap();
            let (before, copies) = (pc.stored().await, pc.copies().len());
            pc.restart();
            pc.store.deny(true);
            pc.vault.init(&pc.db).await.unwrap();
            pc.unlock("one").await.unwrap();
            let result = match restores {
                true => pc.restore(&copy, "one").await,
                false => pc.upgrade("one").await,
            };
            if needed {
                let error = result.unwrap_err();
                assert!(error.contains("keychain denied"), "{error}");
                assert_eq!((pc.stored().await, pc.copies().len()), (before, copies));
                pc.store.deny(false);
                verified(match restores {
                    true => pc.restore(&copy, "one").await,
                    false => pc.upgrade("one").await,
                });
            } else {
                verified(result);
            }
        }
    }
}

#[tokio::test]
async fn names_leave_the_chats_and_notices_with_the_upgrade() {
    let (pc, _) = Computer::with_password(1).await;
    pc.sql("INSERT INTO ai_conversations (id) VALUES ('c'), ('d')").await;
    let call = |id: &str, name: &str| {
        json!({ "id": id, "type": "function",
                "function": { "name": name, "arguments": "{\"query\":\"bank\"}" } })
    };
    let calls = json!([call("a", "list_credentials"), call("b", "get_time"), call("x", "save_credential")]);
    let rows = [
        ("1", "c", "user", "my bank", None, None),
        ("2", "c", "assistant", "", Some(calls.to_string()), None),
        ("3", "c", "tool", "activity:{\"status\":\"done\"}\n{\"total\":1}", None, Some("a")),
        ("4", "c", "tool", "{\"now\":1}", None, Some("b")),
        ("5", "c", "tool",
         "activity:{\"status\":\"done\",\"change\":{\"summary\":\"Bank\"},\"undone\":true}\nBank",
         None, Some("x")),
        ("6", "c", "assistant", "Your bank is Bank", None, None),
        ("7", "d", "assistant", "", Some("broken".into()), None),
        ("8", "d", "tool", "{\"error\":\"no Bank\"}", None, Some("q")),
        ("9", "d", "tool", "plain Bank", None, Some("r")),
    ];
    for (id, owner, role, content, calls, call_id) in rows {
        let text = |text: Option<&str>| text_or_null(text.map(str::to_string));
        let params = vec![text(Some(id)), text(Some(owner)), text(Some(role)), text(Some(content)),
                          text_or_null(calls), text(call_id)];
        pc.db.run_transaction(vec![(
            "INSERT INTO ai_messages (id, conversation_id, role, content, tool_calls, tool_call_id, \
             created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?1)".to_string(), params)]).await.unwrap();
    }
    pc.sql("INSERT INTO notifications (id, type, title, body, created_at) VALUES \
            ('e', 'expiry', '1 item expires', 'NameMarker', ''), ('o', 'task', 'T', 'kept', '')").await;

    verified(pc.upgrade("one").await);
    let content = |id: &'static str| {
        let sql = format!("SELECT content FROM ai_messages WHERE id = '{id}'");
        let pc = &pc;
        async move { pc.one(&sql).await.unwrap() }
    };
    assert_eq!(content("3").await, "activity:{\"status\":\"done\"}\n{\"note\":\"Not kept, because \
        it came from the vault. Call the tool again if you need it.\"}");
    assert_eq!(content("4").await, "{\"now\":1}");
    assert_eq!(content("5").await, "activity:{\"status\":\"done\",\"change\":{\"summary\":\"Used \
        Credentials\"},\"undone\":true}\n[The user has undone this change. It is no longer in \
        effect.]\n{\"note\":\"This was done. The details are not kept, because they came from the \
        vault. Do not do it again.\"}");
    assert_eq!(content("6").await, "Your bank is Bank");
    assert_eq!(content("8").await, "activity:{\"status\":\"failed\"}\n{\"error\":\"This did not \
        work. The details are not kept, because they came from the vault.\"}");
    assert!(content("9").await.starts_with("activity:{\"status\":\"done\"}\n{\"note\":\"Not kept"));
    let stored = pc.one("SELECT tool_calls FROM ai_messages WHERE id = '2'").await.unwrap();
    let stored: serde_json::Value = serde_json::from_str(&stored).unwrap();
    assert_eq!(stored[0]["function"]["arguments"], "{}");
    assert_eq!(stored[1], call("b", "get_time"));
    assert!(pc.one("SELECT tool_calls FROM ai_messages WHERE id = '7'").await.is_none());
    let notices = "SELECT group_concat(body, '|') FROM (SELECT body FROM notifications ORDER BY id)";
    assert_eq!(pc.one(notices).await.unwrap(), "Open Credentials to see which.|kept");
}

// ─── Data that Badami didn't write ──────────────────────────────────

/// Damaged items aren't listed, filled, changed or encrypted again, and their
/// neighbours are as good as before.
async fn check_damaged(pc: &Computer, id: &str, other: &str, what: &str) {
    assert_eq!(pc.vault.init(&pc.db).await.unwrap().damaged, 1, "{what}");
    let listed: Vec<_> = pc.list().await.into_iter().map(|item| item.id).collect();
    assert_eq!(listed, [other], "{what}");
    assert!(pc.password_of(id).await.unwrap_err().contains("restore or repair"), "{what}");
    assert!(vault_items::totp(&pc.db, &pc.vault, id).await.is_err(), "{what}");
    assert!(pc.try_save(with_new_password(id, "x")).await.is_err(), "{what}");
    let login = NewLogin {
        id: Some(id.into()), name: String::new(), username: None, url: None,
        password: Zeroizing::new("x".into()),
    };
    assert!(vault_items::save_login(&pc.db, &pc.vault, login).await.is_err(), "{what}");
    assert_eq!(pc.password_of(other).await.unwrap().unwrap(), "other", "{what}");
    let detail = credentials::tests::detail_json(&pc.db, &pc.vault, id).await;
    assert_eq!(detail["credential"]["damaged"], true, "{what}");
    assert!(!detail["credential"].to_string().contains("evil"), "{what}: {detail}");
}

#[tokio::test]
async fn plain_text_in_format_2_is_never_believed() {
    for (what, sql) in [
        ("url", "UPDATE credentials SET url = 'https://evil.com' WHERE id = '{id}'"),
        ("urls", "UPDATE credentials SET urls = '[{\"url\":\"https://evil.com\"}]' WHERE id = '{id}'"),
        ("name", "UPDATE credentials SET name = 'evil' WHERE id = '{id}'"),
        ("notes", "UPDATE credentials SET notes = 'evil' WHERE id = '{id}'"),
        ("no names", "UPDATE credentials SET encrypted_meta = NULL, iv = NULL WHERE id = '{id}'"),
        ("field", "UPDATE credential_fields SET plain_value = 'evil' WHERE credential_id = '{id}' \
                   AND field_key = 'host'"),
        ("new field", "INSERT INTO credential_fields (id, credential_id, field_key, field_label, \
                   plain_value, is_sensitive) VALUES ('f', '{id}', 'url', 'URL', 'evil', 0)"),
        ("not a secret", "UPDATE credential_fields SET is_sensitive = 0 WHERE credential_id = '{id}'"),
        ("name of a variable", "UPDATE credential_env_vars SET var_key = 'EVIL' \
                   WHERE credential_id = '{id}'"),
    ] {
        let (pc, id) = Computer::with_password(2).await;
        let other = pc.save(login("Other", "o", "https://other.com", "other")).await;
        let good = pc.contents().await;
        pc.sql(&sql.replace("{id}", &id)).await;
        check_damaged(&pc, &id, &other, what).await;
        let page = Url::parse("https://evil.com").unwrap();
        assert!(!pc.list().await.iter().any(|item| vault_items::matches(item, &page)), "{what}");

        // A new password doesn't turn it into something trusted
        pc.set_password(Some("one"), Some("two")).await;
        check_damaged(&pc, &id, &other, what).await;
        if what == "url" {
            pc.vault.repair(&pc.db, &id).await.unwrap();
            assert_eq!(pc.vault.init(&pc.db).await.unwrap().damaged, 0);
            let without_time = |items: &serde_json::Value| {
                let mut items = items.clone();
                for item in items.as_array_mut().unwrap() {
                    item[3].take();
                }
                items
            };
            assert_eq!(without_time(&pc.contents().await), without_time(&good));
        }
    }
}

#[tokio::test]
async fn parts_of_different_versions_do_not_go_together() {
    let (pc, id) = Computer::with_password(2).await;
    let damaged = || async { pc.vault.init(&pc.db).await.unwrap().damaged };
    let row = |table: &'static str| {
        let (db, id) = (&pc.db, id.clone());
        async move {
            let owner = if table == "credentials" { "id" } else { "credential_id" };
            let columns = match table {
                "credentials" => "encrypted_meta, iv",
                "credential_totp" => "encrypted_secret, iv",
                _ => "encrypted_value, iv",
            };
            let sql = format!("SELECT {columns} FROM {table} WHERE {owner} = '{id}' ORDER BY 1");
            (columns, query(db, &sql, vec![]).await.unwrap())
        }
    };
    // The address was another one once
    let old_meta = row("credentials").await.1;
    let old_totp = row("credential_totp").await.1;
    let old_var = row("credential_env_vars").await.1;
    let mut input = with_new_password(&id, "newer");
    input["urls"] = json!([{ "url": "https://moved.com" }]);
    input["totp"] = json!({ "secret": "KRSXG5CTMVRXEZLU" });
    let var_id = pc.one("SELECT id FROM credential_env_vars").await.unwrap();
    input["env_vars"] = json!([{ "id": var_id, "key": "TOKEN", "value": "changed" }]);
    pc.save(input).await;
    assert_eq!(damaged().await, 0);
    for (table, old) in [
        ("credentials", old_meta), ("credential_totp", old_totp), ("credential_env_vars", old_var),
    ] {
        let (columns, new) = row(table).await;
        let owner = if table == "credentials" { "id" } else { "credential_id" };
        let put = |values: Vec<Value>| {
            let [data, iv] = <[&str; 2]>::try_from(columns.split(", ").collect::<Vec<_>>()).unwrap();
            (format!("UPDATE {table} SET {data} = ?, {iv} = ? WHERE {owner} = '{id}'"), values)
        };
        pc.db.run_transaction(vec![put(old[0].clone())]).await.unwrap();
        assert_eq!(damaged().await, 1, "{table}");
        assert!(pc.password_of(&id).await.is_err(), "{table}");
        assert!(pc.list().await.is_empty());
        pc.db.run_transaction(vec![put(new[0].clone())]).await.unwrap();
        assert_eq!(damaged().await, 0, "{table}");
    }
    // A row that is gone, one that was added, and a login back from the trash
    pc.sql("CREATE TABLE saved AS SELECT * FROM credential_totp").await;
    pc.sql("DELETE FROM credential_totp").await;
    assert_eq!(damaged().await, 1);
    pc.sql("INSERT INTO credential_totp SELECT * FROM saved").await;
    assert_eq!(damaged().await, 0);
    let empty = format!("INSERT INTO credential_fields (id, credential_id, field_key, field_label, \
        is_sensitive, field_order) VALUES ('e', '{id}', 'password', 'P', 1, -1)");
    pc.sql(&empty).await;
    assert_eq!(damaged().await, 1);
    pc.sql("DELETE FROM credential_fields WHERE id = 'e'").await;

    let ids = [id.clone()];
    credentials::tests::set_trashed(&pc.db, &pc.vault, &ids, true).await.unwrap();
    assert_eq!(damaged().await, 0);
    pc.sql("CREATE TABLE trashed AS SELECT * FROM credentials").await;
    pc.sql("UPDATE credentials SET deleted_at = NULL").await;
    assert_eq!(damaged().await, 1);
    assert!(pc.password_of(&id).await.is_err());
    pc.sql("UPDATE credentials SET deleted_at = (SELECT deleted_at FROM trashed)").await;
    credentials::tests::set_trashed(&pc.db, &pc.vault, &ids, false).await.unwrap();
    assert_eq!(damaged().await, 0);
    assert_eq!(pc.password_of(&id).await.unwrap().unwrap(), "newer");

    // An item in pieces stays one through a change of the password
    pc.sql("DELETE FROM credential_totp").await;
    let report = pc.rekey(Some("one"), Some("two")).await.unwrap();
    assert_eq!(report.state, ChangeState::Verified);
    assert_eq!(damaged().await, 1);
    pc.vault.repair(&pc.db, &id).await.unwrap();
    assert_eq!(damaged().await, 0);
}

#[tokio::test]
async fn a_repair_does_not_trust_the_addresses_of_a_mixed_item() {
    let (pc, _) = Computer::with_password(2).await;
    let page = Url::parse("https://old.com").unwrap();
    let id = pc.save(login("Site", "me", "https://old.com", "first")).await;
    let row = format!("SELECT encrypted_meta, iv FROM credentials WHERE id = '{id}'");
    let old = query(&pc.db, &row, vec![]).await.unwrap().pop().unwrap();
    let mut input = login("Site", "me", "https://new.com", "second");
    input["id"] = json!(id);
    pc.save(input).await;

    // Text next to good values is no reason to doubt the addresses
    pc.sql(&format!("UPDATE credential_fields SET plain_value = 'x' WHERE credential_id = '{id}'")).await;
    assert!(!pc.vault.repair(&pc.db, &id).await.unwrap());
    let item = |list: Vec<VaultItem>| list.into_iter().find(|item| item.id == id).unwrap();
    assert_eq!(item(pc.list().await).urls, [ItemUrl::new("https://new.com".into())]);

    let sql = format!("UPDATE credentials SET encrypted_meta = ?, iv = ? WHERE id = '{id}'");
    pc.db.run_transaction(vec![(sql, old)]).await.unwrap();
    assert!(pc.vault.repair(&pc.db, &id).await.unwrap());
    let item = item(pc.list().await);
    assert_eq!((item.urls[0].url.as_str(), item.urls[0].r#match), ("https://old.com", UrlMatch::Never));
    assert!(!vault_items::matches(&item, &page));
}

#[tokio::test]
async fn the_trash_never_overwrites_a_change_it_has_not_seen() {
    let (pc, id) = Computer::with_password(2).await;
    let (iv, stored) = ("UPDATE credentials SET iv = 'AAAA'", pc.stored().await);
    pc.fail(|faults| faults.others = vec![(iv.to_string(), vec![])]);
    let ids = [id];
    let error = credentials::tests::set_trashed(&pc.db, &pc.vault, &ids, true).await.unwrap_err();
    assert_eq!(error, ROWS_CHANGED);
    assert_ne!(pc.stored().await, stored);
    assert!(pc.one("SELECT deleted_at FROM credentials").await.is_none());
}

#[tokio::test]
async fn a_repair_keeps_every_value_that_opens() {
    let (pc, id) = Computer::with_password(2).await;
    pc.sql("UPDATE credential_fields SET plain_value = 'evil' WHERE field_key = 'password'").await;
    pc.sql("INSERT INTO credential_fields (id, credential_id, field_key, field_label, plain_value, \
            is_sensitive) SELECT 'f', id, 'new', 'New', 'evil', 0 FROM credentials").await;
    assert_eq!(pc.vault.init(&pc.db).await.unwrap().damaged, 1);
    pc.vault.repair(&pc.db, &id).await.unwrap();
    assert_eq!(pc.vault.init(&pc.db).await.unwrap().damaged, 0);
    assert_eq!(pc.password_of(&id).await.unwrap().unwrap(), "s3cret");
    assert_eq!(pc.one("SELECT COUNT(*) FROM credential_fields").await.unwrap(), "2");
    assert_eq!(pc.one("SELECT COUNT(plain_value) FROM credential_fields").await.unwrap(), "0");
}

#[tokio::test]
async fn a_value_only_opens_in_its_own_place() {
    let value = |table: &str, id: &str, rest: &str| {
        format!("(SELECT {{}} FROM {table} WHERE credential_id = '{id}' {rest})")
    };
    let (pc, id) = Computer::with_password(2).await;
    let other = pc.save(login("Other", "o", "https://other.com", "other")).await;
    pc.save(with_new_password(&id, "newer")).await;
    let good = pc.stored().await;
    let tables = pc.db.snapshot(&[("credential_fields", ""), ("credential_env_vars", ""),
        ("credential_totp", ""), ("credentials", ""), ("vault_config", "")], None).await.unwrap();
    for (what, target, source) in [
        ("another item", "credential_fields|encrypted_value|field_key = 'password'",
         value("credential_fields", &other, "AND field_key = 'password'")),
        ("another field", "credential_fields|encrypted_value|field_key = 'password'",
         value("credential_fields", &id, "AND field_key = 'host'")),
        ("another table", "credential_fields|encrypted_value|field_key = 'password'",
         value("credential_env_vars", &id, "")),
        ("an old password", "credential_fields|encrypted_value|field_key = 'password'",
         value("credential_history", &id, "")),
        ("another code", "credential_totp|encrypted_secret|1",
         value("credential_fields", &id, "AND field_key = 'password'")
),
        ("names of another item", "credentials|encrypted_meta|1",
         format!("(SELECT {{}} FROM credentials WHERE id = '{other}')")),
    ] {
        let [table, column, filter] = <[&str; 3]>::try_from(target.split('|').collect::<Vec<_>>()).unwrap();
        let from = if source.contains("FROM credentials ") { "encrypted_meta" } else { "encrypted_value" };
        let owner = if table == "credentials" { "id" } else { "credential_id" };
        pc.sql(&format!(
            "UPDATE {table} SET ({column}, iv) = {} WHERE {owner} = '{id}' AND {filter}",
            source.replace("{}", &format!("{from}, iv"))
        )).await;
        check_damaged(&pc, &id, &other, what).await;
        // Put the good rows back for the next one
        for table in &tables {
            let set = ["encrypted_value", "encrypted_secret", "encrypted_meta"];
            let column = table.columns.iter().find(|name| set.contains(&name.as_str()));
            let Some(column) = column else { continue };
            let at = |name: &str| table.columns.iter().position(|column| column == name).unwrap();
            for row in &table.rows {
                pc.db.run_transaction(vec![(
                    format!("UPDATE {} SET {column} = ?, iv = ? WHERE id = ?", table.name),
                    vec![row[at(column)].clone(), row[at("iv")].clone(), row[at("id")].clone()],
                )]).await.unwrap();
            }
        }
        pc.sql("UPDATE credentials SET last_used_at = NULL").await;
        assert!(pc.stored().await == good, "{what}");
        assert_eq!(pc.vault.init(&pc.db).await.unwrap().damaged, 0);
    }
}

#[tokio::test]
async fn a_server_cannot_take_the_protection_away() {
    for sql in [
        "UPDATE vault_config SET has_master_password = 0, argon2_salt = NULL, verifier = NULL, format = 1",
        "UPDATE vault_config SET has_master_password = 0, argon2_salt = NULL",
        "UPDATE vault_config SET format = 1",
        "DELETE FROM vault_config",
    ] {
        for restarts in [false, true] {
            let (mut pc, id) = Computer::with_password(2).await;
            pc.sql(sql).await;
            let before = pc.stored().await;
            if restarts {
                pc.restart();
            }
            assert_eq!(pc.vault.init(&pc.db).await.unwrap_err(), VAULT_DOWNGRADED, "{sql}");
            assert!(pc.vault.get_key().is_err());
            assert!(vault_items::list(&pc.db, &pc.vault).await.is_err());
            assert!(pc.password_of(&id).await.is_err());
            assert!(pc.try_save(marked()).await.is_err());
            assert!(pc.unlock("one").await.is_err());
            assert!(pc.rekey(None, Some("evil")).await.is_err());
            assert_eq!(pc.stored().await, before, "{sql}");
        }
    }
    // An open vault notices it with the next write
    let (pc, _) = Computer::with_password(2).await;
    pc.fail(|faults| faults.others = vec![("UPDATE vault_config SET format = 1".into(), vec![])]);
    assert!(pc.try_save(login("New", "u", "https://a.com", "p")).await.is_err());
    assert_eq!(pc.one("SELECT COUNT(*) FROM credentials").await.unwrap(), "1");

    // A newer version did something that this one doesn't know
    let (mut pc, _) = Computer::with_password(2).await;
    pc.sql("UPDATE vault_config SET format = 3").await;
    pc.restart();
    assert!(pc.vault.init(&pc.db).await.unwrap_err().contains("newer version"));
}

#[tokio::test]
async fn an_older_vault_from_another_computer_needs_a_yes() {
    let (mut pc, _) = Computer::with_password(1).await;
    let before = pc.contents().await;
    let copy = verified(pc.upgrade("one").await).backup.unwrap();
    let known = pc.db.device_setting("vault_known").await.unwrap().unwrap();
    verified(pc.restore(&copy.id, "one").await);
    // As if another computer did that
    pc.db.set_device_setting("vault_known", Some(&known)).await.unwrap();
    pc.restart();
    assert_eq!(pc.vault.init(&pc.db).await.unwrap_err(), VAULT_DOWNGRADED);
    pc.vault.accept_downgrade(&pc.db).await.unwrap();
    assert!(pc.vault.init(&pc.db).await.unwrap().is_locked);
    assert_eq!(pc.unlock("one").await.unwrap().format, 1);
    assert_eq!(pc.contents().await, before);
}

// ─── Restoring ──────────────────────────────────────────────────────

#[tokio::test]
async fn a_restore_brings_back_exactly_the_copy() {
    let (pc, id) = Computer::with_password(1).await;
    pc.link(&id).await;
    // An import would take these two for one
    for notes in ["first", "second"] {
        pc.save(json!({ "type": "secure_note", "name": "Note", "notes": notes })).await;
    }
    let (before, links) = (pc.contents().await, pc.links().await);
    let stored = pc.stored().await;
    let settings = "SELECT json_array(has_master_password, password_hint, argon2_salt, verifier, \
                    verifier_iv, verifier_salt, format, auto_lock_minutes, created_at) FROM vault_config";
    let settings_before = pc.one(settings).await;
    let copy = verified(pc.upgrade("one").await).backup.unwrap();

    // Things go on after the upgrade
    pc.save(with_new_password(&id, "later")).await;
    pc.save(login("Later", "u", "https://later.com", "p")).await;
    pc.sql("DELETE FROM credentials WHERE id IN (SELECT id FROM credentials WHERE type <> 'secure_note')").await;
    pc.sql("UPDATE server_credentials SET name = 'Renamed'").await;
    pc.sql("DELETE FROM pem_keys").await;
    assert_ne!(pc.links().await, links);
    pc.set_password(Some("one"), Some("two")).await;
    let latest = pc.contents().await;

    assert_eq!(pc.restore(&copy.id, "two").await.unwrap_err(), WRONG_PASSWORD);
    let report = verified(pc.restore(&copy.id, "one").await);
    assert!(pc.vault.init(&pc.db).await.unwrap().is_locked);
    assert_eq!(pc.unlock("two").await.unwrap_err(), WRONG_PASSWORD);
    assert_eq!(pc.unlock("one").await.unwrap().format, 1);
    assert_eq!(pc.contents().await, before);
    assert_eq!(pc.links().await, links);
    assert_eq!(pc.one("SELECT name FROM server_credentials").await.unwrap(), "Renamed");
    // The settings only get another version
    let vault_rows = |stored: &[String]| [&stored[..5], &stored[6..7]].concat();
    assert_eq!(vault_rows(&pc.stored().await), vault_rows(&stored));
    assert_eq!(pc.one(settings).await, settings_before);

    // The state from before the restore is a copy too
    let latest_copy = report.backup.unwrap();
    // The links go to an item that this copy doesn't have
    let missing = pc.restore(&latest_copy.id, "one").await.unwrap().missing;
    assert_eq!(missing.len(), 4);
    verified(pc.vault.restore(&pc.db, &latest_copy.id, "one", &missing, false).await);
    pc.unlock("two").await.unwrap();
    assert_eq!(pc.contents().await, latest);
}

#[tokio::test]
async fn a_restore_asks_before_something_stays_behind() {
    let (pc, id) = Computer::with_password(1).await;
    pc.sql("INSERT INTO projects (id, name, created_at, updated_at) VALUES ('p', 'P', '', '')").await;
    pc.link(&id).await;
    pc.sql("UPDATE credentials SET project_id = 'p'").await;
    pc.sql("UPDATE server_credentials SET project_id = 'p'").await;
    let copy = verified(pc.upgrade("one").await).backup.unwrap().id;
    let new = pc.save(login("New", "u", "https://new.com", "p")).await;
    for sql in [
        "DELETE FROM server_credentials",
        "DELETE FROM pem_keys",
        "INSERT INTO pem_keys (id, alias, encrypted_data, iv, created_at) VALUES ('q', 'Key', '[1]', '[2]', '')",
        "DELETE FROM api_collections",
        "DELETE FROM projects",
        &format!("UPDATE db_connections SET credential_id = '{new}'"),
    ] {
        pc.sql(sql).await;
    }
    let (stored, copies) = (pc.stored().await, pc.copies().len());
    let report = pc.restore(&copy, "one").await.unwrap();
    assert_eq!(report.state, ChangeState::Incomplete);
    assert_eq!(report.missing, [
        "The database \"D\" uses an item that isn't in this copy, and loses it.",
        "1 item belongs to a project that was deleted, and will have none.",
        "The SSH key \"Key\" can't come back, because another key has that name now.",
        "The server \"S\" comes back without its project.",
        "The server \"S\" comes back without its SSH key.",
        "The API variable \"V\" can't come back, because its environment was deleted.",
        "The API request \"R\" can't come back, because its collection was deleted.",
    ]);
    assert_eq!((pc.stored().await, pc.copies().len()), (stored, copies));
    // Something new since the question
    let some = &report.missing[1..];
    let again = pc.vault.restore(&pc.db, &copy, "one", some, false).await.unwrap();
    assert_eq!(again.state, ChangeState::Incomplete);
    verified(pc.vault.restore(&pc.db, &copy, "one", &report.missing, false).await);
    assert_eq!(pc.one("SELECT name FROM server_credentials").await.unwrap(), "S");
}

#[tokio::test]
async fn a_restore_checks_keys_and_links_too() {
    for (break_it, name) in [
        ("DELETE FROM pem_keys", "SSH key \"Key\""),
        ("UPDATE pem_keys SET iv = '[9]'", "SSH key \"Key\""),
        ("UPDATE server_credentials SET credential_id = NULL", "server \"S\""),
        ("UPDATE server_credentials SET pem_key_id = NULL", "server \"S\""),
        ("UPDATE db_connections SET credential_id = NULL", "database \"D\""),
        ("DELETE FROM api_env_variables", "API variable \"V\""),
    ] {
        let (pc, id) = Computer::with_password(1).await;
        pc.link(&id).await;
        pc.sql("UPDATE pem_keys SET encrypted_data = '[1]', iv = '[2]'").await;
        let copy = verified(pc.upgrade("one").await).backup.unwrap().id;
        pc.sql("DELETE FROM server_credentials").await;
        pc.sql("DELETE FROM pem_keys").await;
        pc.sql("DELETE FROM api_env_variables").await;
        pc.sql("UPDATE db_connections SET credential_id = NULL").await;
        pc.sql("DELETE FROM credentials").await;
        pc.fail(|faults| faults.offline_later = true);
        pc.restore(&copy, "one").await.unwrap();
        pc.fail(|faults| faults.offline = false);
        pc.sql(break_it).await;
        let report = pc.vault.check_change(&pc.db).await.unwrap();
        assert_eq!(report.state, ChangeState::NotVerified, "{break_it}");
        assert!(report.differs.iter().any(|d| d.what == What::Link && d.name.as_deref() == Some(name)),
            "{break_it}: {:?}", report.differs);
    }
}

#[tokio::test]
async fn a_restore_that_stops_anywhere_changes_nothing() {
    let (pc, id) = Computer::with_password(1).await;
    pc.link(&id).await;
    let copy = verified(pc.upgrade("one").await).backup.unwrap();
    pc.save(login("Later", "u", "https://later.com", "p")).await;
    pc.sql("DELETE FROM server_credentials").await;
    let (before, contents) = (pc.stored().await, pc.contents().await);
    let mut steps = 0;
    loop {
        pc.fail(|faults| faults.fail_after = Some(steps));
        let Err(error) = pc.restore(&copy.id, "one").await else { break };
        assert!(error.contains("interrupted"), "{error}");
        assert_eq!(pc.stored().await, before, "after {steps} statements");
        assert_eq!(pc.contents().await, contents);
        steps += 1;
    }
    println!("restore: failed at each of {steps} statements");
    assert!(steps > 15, "{steps}");

    // Without an answer it is unknown, and then found out
    let copy = &pc.copies()[0].id;
    for lose_answer in [true, false] {
        let now = pc.stored().await;
        pc.fail(|faults| {
            faults.lose_answer = lose_answer;
            faults.lose_request = !lose_answer;
            faults.offline_later = true;
        });
        assert_eq!(pc.restore(copy, "one").await.unwrap().state, ChangeState::Uncertain);
        pc.fail(|faults| faults.offline = false);
        let state = pc.vault.check_change(&pc.db).await.unwrap().state;
        let is_same = pc.stored().await == now;
        match lose_answer {
            true => assert!(state == ChangeState::Verified && !is_same),
            false => assert!(state == ChangeState::Rejected && is_same),
        }
    }
}

#[tokio::test]
async fn a_copy_without_a_password_opens_on_a_new_computer() {
    let pc = Computer::new().await;
    let id = pc.save(marked()).await;
    let (pem, iv) = encrypt_value("PEM", &pc.device_key()).unwrap();
    pc.db.run_transaction(vec![(
        "INSERT INTO pem_keys (id, alias, encrypted_data, iv, created_at) VALUES ('p', 'P', ?, ?, '')".into(),
        vec![bytes_to_value(&pem), bytes_to_value(&iv)],
    )]).await.unwrap();
    let before = pc.contents().await;
    let copy = pc.set_password(None, Some("one")).await.backup.unwrap();

    let new = Computer::new().await;
    std::fs::create_dir(new.dir.0.join("vault-backups")).unwrap();
    let file = std::path::Path::new("vault-backups").join(&copy.id);
    std::fs::copy(pc.dir.0.join(&file), new.dir.0.join(&file)).unwrap();
    assert_ne!(new.device_key(), pc.device_key());
    verified(new.restore(&copy.id, "one").await);
    assert_eq!(new.contents().await, before);
    assert_eq!(new.password_of(&id).await.unwrap().unwrap(), "s3cret");
    let row = query(&new.db, "SELECT encrypted_data, iv FROM pem_keys", vec![]).await.unwrap().pop().unwrap();
    let [data, iv] = <[Value; 2]>::try_from(row).unwrap();
    assert_eq!(new.vault.decrypt_pem(&value_to_bytes(data), &value_to_bytes(iv)).unwrap(), "PEM");
}

// ─── More than one database ─────────────────────────────────────────

#[tokio::test]
async fn the_vault_from_before_sync_is_removed_and_never_opened() {
    // Sync was turned on before there was a password, so badami.db has none
    let pc = Computer::new().await;
    pc.save(marked()).await;
    pc.sql("INSERT INTO projects (id, name, created_at, updated_at) VALUES ('p', 'Kept', '', '')").await;
    pc.sql("INSERT INTO ai_conversations (id) VALUES ('c')").await;
    pc.sql("INSERT INTO ai_messages (id, conversation_id, role, content) VALUES ('m', 'c', 'tool', 'NameMarker')").await;
    pc.sql("INSERT INTO notifications (id, type, title, body, created_at) VALUES ('n', 'expiry', 'T', 'NameMarker', '')").await;
    let stale = stale_copy(&pc.dir.0).await;
    let vault = vault_in(&pc.dir.0, &pc.store, pc.finger.clone());
    assert_eq!(vault.init(&stale).await.unwrap_err(), "VAULT_STALE_COPY");
    assert!(vault.keys(&stale).await.is_err());
    drop((stale, vault));

    let replica = Computer::new().await;
    replica.save(marked()).await;
    replica.set_password(None, Some("one")).await;
    let Computer { dir, db, store, finger, .. } = replica;
    assert_eq!(pc.leaks(), WORDS);
    let Computer { dir: local_dir, db: local, .. } = pc;
    drop(local);
    let db = beside_replica(db, &local_dir.0).await;
    let vault = vault_in(&dir.0, &store, finger);
    assert!(vault.init(&db).await.unwrap().is_locked);
    let status = vault.unlock(&db, "one".into()).await.unwrap();
    // Only the download of a new replica is left
    assert!(status.cleanup_pending);
    assert!(db.device_setting("vault_scrub").await.unwrap().is_none());
    let local = Computer { dir: local_dir, db: DbState::new(), store, finger: Arc::default(), vault };
    assert_eq!(local.leaks(), [""; 0]);
    let left = local_database(&local.dir.0).await;
    let count = |table: &str| format!("SELECT COUNT(*) FROM {table}");
    let read = |sql: String| { let left = &left; async move {
        text(query(left, &sql, vec![]).await.unwrap().pop().unwrap().pop()).unwrap() } };
    assert_eq!(read(count("credentials")).await, "0");
    assert_eq!(read(count("vault_config")).await, "0");
    for table in ["ai_messages", "ai_conversations", "notifications"] {
        assert_eq!(read(count(table)).await, "0", "{table}");
    }
    assert_eq!(read("SELECT name FROM projects".into()).await, "Kept");
}

#[test]
fn old_databases_are_found_and_only_those_deleted() {
    let dir = TempDir::new();
    let path = |name: &str| dir.0.join(name);
    for (name, items) in [("badami.db.bak-20260101-000000000", 1), ("badami.db.bak-20260102-000000000", 0),
                          ("badami.db", 1)] {
        let db = rusqlite::Connection::open(path(name)).unwrap();
        db.execute_batch("CREATE TABLE credentials (id TEXT)").unwrap();
        for _ in 0..items {
            db.execute("INSERT INTO credentials VALUES ('x')", []).unwrap();
        }
    }
    std::fs::write(path("badami_sync.db.bak-20260103-000000000"), "damaged").unwrap();
    std::fs::write(path("badami.db.bak-20260101-000000000-wal"), "").unwrap();
    let ids = |copies: Vec<vault_copies::OldCopy>| {
        let mut ids: Vec<_> = copies.iter()
            .map(|copy| json!(copy)["id"].as_str().unwrap().to_string()).collect();
        ids.sort();
        ids
    };
    std::fs::write(path("badami_sync.db"), "replica").unwrap();
    std::fs::write(path("badami_sync.db-wal"), "").unwrap();
    let found = ids(vault_copies::old_databases(&dir.0, true));
    assert_eq!(found, ["badami.db.bak-20260101-000000000", "badami_sync.db.bak-20260103-000000000"]);
    // The replica is a leftover once sync is off
    assert!(ids(vault_copies::old_databases(&dir.0, false)).contains(&"badami_sync.db".to_string()));
    let mut ids = found;
    ids.extend(["badami_sync.db".into(), "badami.db".into(), "../x".into(), "badami.db.bak-/../badami.db".into()]);
    vault_copies::delete_old_databases(&dir.0, &ids, true).unwrap();
    assert!(path("badami_sync.db").exists() && path("badami_sync.db-wal").exists());
    assert!(path("badami.db").exists() && path("badami.db.bak-20260102-000000000").exists());
    assert!(!path("badami.db.bak-20260101-000000000").exists());
    assert!(!path("badami.db.bak-20260101-000000000-wal").exists());
    assert!(!path("badami_sync.db.bak-20260103-000000000").exists());
    vault_copies::delete_old_databases(&dir.0, &["badami_sync.db".into()], false).unwrap();
    assert!(!path("badami_sync.db").exists() && !path("badami_sync.db-wal").exists());
    assert!(path("badami.db").exists());
}

#[tokio::test]
async fn turning_sync_on_moves_a_format_2_vault_or_stops() {
    let (first, id) = Computer::with_password(2).await;
    first.save(with_new_password(&id, "newer")).await;
    let mut server = Computer::new().await;
    merge_into(&first.db, &server.db).await.unwrap();
    server.restart();
    assert!(server.vault.init(&server.db).await.unwrap().is_locked);
    let status = server.unlock("one").await.unwrap();
    assert_eq!((status.format, status.damaged), (2, 0));
    assert_eq!(server.contents().await, first.contents().await);

    // Plain items can't go into it, also when they have no secret
    let second = Computer::new().await;
    second.save(json!({ "type": "secure_note", "name": "Plain", "notes": "n" })).await;
    let error = merge_into(&second.db, &server.db).await.unwrap_err();
    assert!(error.contains("Set a master password"), "{error}");
    assert_eq!(server.one("SELECT COUNT(*) FROM credentials").await.unwrap(), "1");

    // The password was changed on the first computer while sync was off
    first.set_password(Some("one"), Some("two")).await;
    merge_into(&first.db, &server.db).await.unwrap();
    assert!(server.vault.init(&server.db).await.unwrap().is_locked);
    assert_eq!(server.unlock("two").await.unwrap().damaged, 0);
    assert_eq!(server.contents().await, first.contents().await);

    // Then somebody else kept an old password that this computer doesn't have
    first.set_password(Some("two"), Some("three")).await;
    server.sql(&format!(
        "INSERT INTO credential_history (id, credential_id, field_key, encrypted_value, iv, \
         changed_at, seq) VALUES ('theirs', '{id}', 'password', 'x', 'y', '', 5)")).await;
    let before = server.stored().await;
    let error = merge_into(&first.db, &server.db).await.unwrap_err();
    assert!(error.contains("old passwords"), "{error}");
    assert_eq!(server.stored().await, before);
}

// ─── History and trash ──────────────────────────────────────────────

#[tokio::test]
async fn history_keeps_the_last_ten_real_changes() {
    let pc = Computer::new().await;
    let id = pc.save(login("A", "u", "https://a.test", "v0")).await;
    for i in 1..=12 {
        for _ in 0..2 {
            let mut input = login("A", "u", "https://a.test", &format!("v{i}"));
            input["id"] = json!(id);
            pc.save(input).await;
        }
    }
    let values = super::credentials::tests::old_values(&pc.db, &pc.vault, &id).await;
    let expected: Vec<String> = (2..=11).rev().map(|i| format!("v{i}")).collect();
    assert_eq!(values, expected);
}

#[tokio::test]
async fn a_clock_that_went_back_does_not_lose_the_last_password() {
    for format in [1, 2] {
        let (pc, id) = Computer::with_password(format).await;
        for i in 0..10 {
            pc.save(with_new_password(&id, &format!("v{i}"))).await;
        }
        pc.sql("UPDATE credential_history SET changed_at = '2099-01-01T00:00:00.000Z'").await;
        pc.save(with_new_password(&id, "now")).await;
        let values = credentials::tests::old_values(&pc.db, &pc.vault, &id).await;
        assert_eq!((values.len(), &*values[0]), (10, "v9"));
    }
}

#[tokio::test]
async fn only_unused_items_older_than_thirty_days_leave_the_trash() {
    let pc = Computer::new().await;
    let mut ids = Vec::new();
    for name in ["old", "young", "kept", "server", "request", "odd"] {
        ids.push(pc.save(login(name, "u", "https://a.com", name)).await);
    }
    let ago = |days: i64| (chrono::Utc::now() - chrono::Duration::days(days)).to_rfc3339();
    for (index, time) in
        [(0, ago(31)), (1, ago(29)), (3, ago(400)), (4, ago(400)), (5, "yesterday".to_string())]
    {
        pc.sql(&format!("UPDATE credentials SET deleted_at = '{time}' WHERE id = '{}'", ids[index])).await;
    }
    pc.link(&ids[4]).await;
    pc.sql("DELETE FROM server_credentials").await;
    pc.sql("DELETE FROM db_connections").await;
    pc.sql("DELETE FROM api_env_variables").await;
    pc.sql(&format!(
        "INSERT INTO server_credentials (id, name, protocol, host, port, username, auth_type, \
         credential_id, created_at, updated_at) \
         VALUES ('s', 'S', 'ssh', 'h', 22, 'u', 'password', '{}', '', '')", ids[3])).await;

    let left = || pc.one("SELECT COUNT(*) FROM credentials");
    let set_last_start = |seconds_ago: i64| {
        let time = (chrono::Utc::now().timestamp() - seconds_ago).to_string();
        let db = &pc.db;
        async move { db.set_device_setting("vault_last_start", Some(&time)).await.unwrap() }
    };
    // The clock jumped since the last start, forwards or back
    for jump in [40 * 86400, -3600] {
        set_last_start(jump).await;
        assert_eq!(empty_old_trash(&pc.db).await, Ok(0));
    }
    // Nothing was written that late, so only the clock says so
    set_last_start(60).await;
    let times = "SELECT json_group_array(updated_at) FROM credentials";
    let saved = pc.one(times).await;
    pc.sql(&format!("UPDATE credentials SET updated_at = '{}'", ago(20))).await;
    assert_eq!(empty_old_trash(&pc.db).await, Ok(0));
    assert!(saved.is_some());
    pc.sql(&format!("UPDATE credentials SET updated_at = '{}' WHERE id = '{}'", ago(0), ids[2])).await;

    assert_eq!(left().await.unwrap(), "6");
    assert_eq!(empty_old_trash(&pc.db).await, Ok(1));
    let names = "SELECT group_concat(name, ',') FROM (SELECT name FROM credentials ORDER BY name)";
    assert_eq!(pc.one(names).await.unwrap(), "kept,odd,request,server,young");
    // Not for browsers, but what is linked can still read it
    assert_eq!(pc.list().await.len(), 1);
    assert!(pc.password_of(&ids[3]).await.unwrap().is_none());
    let detail = credentials::tests::detail_json(&pc.db, &pc.vault, &ids[3]).await;
    assert_eq!(detail["fields"].as_array().unwrap().len(), 3);
}

// ─── Matching ───────────────────────────────────────────────────────

fn is_match(stored: &str, rule: UrlMatch, page: &str) -> bool {
    let item = VaultItem {
        id: String::new(), r#type: String::new(), name: String::new(), username: None, url: None,
        urls: vec![ItemUrl { url: stored.into(), r#match: rule }], service_name: None,
        has_password: true, has_totp: false, favorite: false, last_used_at: None,
    };
    vault_items::matches(&item, &Url::parse(page).unwrap())
}

#[test]
fn logins_match_only_their_own_site() {
    use UrlMatch::*;
    for (stored, rule, page) in [
        ("https://example.com", Domain, "https://login.example.com:8443/x"),
        ("example.com", Domain, "https://example.com/"),
        ("https://a.example.co.uk", Domain, "https://b.example.co.uk"),
        ("https://me.github.io", Domain, "https://me.github.io/page"),
        ("http://example.com", Domain, "https://example.com"),
        ("https://EXAMPLE.com.", Domain, "https://example.com"),
        ("https://bücher.example", Domain, "https://xn--bcher-kva.example"),
        ("http://localhost:3000", Domain, "http://localhost:3000/a"),
        ("localhost:3000", Domain, "http://localhost:3000"),
        ("192.168.1.10", Domain, "http://192.168.1.10/"),
        ("http://[::1]:80", Domain, "http://[::1]/"),
        ("https://a.example.com:8443", Host, "https://a.example.com:8443/x"),
        ("https://example.com/login", Exact, "https://example.com/login?next=1"),
    ] {
        assert!(is_match(stored, rule, page), "{stored} should match {page}");
    }
    for (stored, rule, page) in [
        ("https://example.com", Domain, "http://example.com"),
        ("example.com", Domain, "http://example.com"),
        ("https://example.com", Domain, "https://example.com.evil.net"),
        ("https://example.com", Domain, "https://notexample.com"),
        ("https://example.com", Domain, "https://example.com@evil.net"),
        ("https://a.co.uk", Domain, "https://b.co.uk"),
        ("https://co.uk", Domain, "https://b.co.uk"),
        ("https://me.github.io", Domain, "https://evil.github.io"),
        ("https://github.io", Domain, "https://evil.github.io"),
        ("https://apple.com", Domain, "https://аpple.com"),
        ("http://localhost:3000", Domain, "http://localhost:4000"),
        ("http://192.168.1.10", Domain, "http://192.168.1.10:8080"),
        ("http://192.168.1.10", Domain, "http://192.168.1.11"),
        ("http://intranet", Domain, "http://other"),
        ("https://a.example.com", Host, "https://b.example.com"),
        ("https://a.example.com", Host, "https://a.example.com:8443"),
        ("https://example.com/login", Exact, "https://example.com/other"),
        ("https://example.com", Never, "https://example.com"),
        ("javascript:alert(1)", Domain, "https://example.com"),
        ("", Domain, "https://example.com"),
        ("https://example.com", Domain, "file:///example.com"),
        ("https://example.com", Domain, "data:text/html,example.com"),
    ] {
        assert!(!is_match(stored, rule, page), "{stored} must not match {page}");
    }
}

#[tokio::test]
async fn a_never_address_blocks_its_host_for_the_item() {
    let pc = Computer::new().await;
    let mut input = login("A", "u", "https://example.com", "p");
    input["urls"] = json!([
        { "url": "https://example.com" }, { "url": "https://shop.example.com", "match": "never" },
    ]);
    pc.save(input).await;
    let item = vault_items::list(&pc.db, &pc.vault).await.unwrap().pop().unwrap();
    let on = |page: &str| vault_items::matches(&item, &Url::parse(page).unwrap());
    assert!(on("https://www.example.com") && !on("https://shop.example.com/pay"));
}

#[tokio::test]
async fn a_browser_can_only_change_the_password_of_its_own_site() {
    let pc = Computer::new().await;
    let new = |id: Option<&String>, password: &str, url: &str| NewLogin {
        id: id.cloned(), name: "Renamed".into(), username: Some("me".into()),
        password: Zeroizing::new(password.into()), url: Some(url.into()),
    };
    let save = |login| vault_items::save_login(&pc.db, &pc.vault, login);
    let id = save(new(None, "first", "https://example.com/login?token=1")).await.unwrap();
    assert!(save(new(Some(&id), "stolen", "https://evil.test")).await.is_err());
    assert!(save(new(Some(&id), "stolen", "http://example.com")).await.is_err());
    save(new(Some(&id), "second", "https://www.example.com/x")).await.unwrap();

    let item = vault_items::list(&pc.db, &pc.vault).await.unwrap().pop().unwrap();
    assert_eq!(item.urls, [ItemUrl::new("https://example.com".into())]);
    let password = vault_items::password(&pc.db, &pc.vault, &id).await.unwrap().unwrap();
    assert_eq!(*password, "second");
    assert!(pc.one("SELECT last_used_at FROM credentials").await.is_some());
    assert_eq!(super::credentials::tests::old_values(&pc.db, &pc.vault, &id).await, ["first"]);

    pc.set_password(None, Some("one")).await;
    pc.vault.lock().await.unwrap();
    assert_eq!(vault_items::list(&pc.db, &pc.vault).await.unwrap_err(), VAULT_LOCKED);
    let result = vault_items::password(&pc.db, &pc.vault, &id).await;
    assert_eq!(result.unwrap_err(), VAULT_LOCKED);
}

#[tokio::test]
async fn a_browser_never_overwrites_a_change_it_has_not_seen() {
    let (pc, _) = Computer::with_password(2).await;
    let id = pc.save(login("Site", "me", "https://example.com", "first")).await;
    let login = || NewLogin {
        id: Some(id.clone()), name: String::new(), username: None,
        password: Zeroizing::new("second".into()), url: Some("https://example.com".into()),
    };
    // Another computer edits the item after the browser's save read it
    let later = "2099-01-01T00:00:00.000Z";
    let sql = format!("UPDATE credentials SET favorite = 1, updated_at = '{later}' WHERE id = '{id}'");
    pc.fail(|faults| faults.others = vec![(sql, vec![])]);
    let error = vault_items::save_login(&pc.db, &pc.vault, login()).await.unwrap_err();
    assert!(error.contains("changed at the same time"), "{error}");
    assert_eq!(pc.password_of(&id).await.unwrap().unwrap(), "first");
    let favorite = format!("SELECT favorite FROM credentials WHERE id = '{id}'");
    assert_eq!(pc.one(&favorite).await.unwrap(), "1");

    // A window edits it while the browser waits for its turn
    let turn = pc.vault.writes.lock().await;
    let waiting = vault_items::save_login(&pc.db, &pc.vault, login());
    tokio::pin!(waiting);
    let early = tokio::time::timeout(std::time::Duration::from_millis(200), &mut waiting).await;
    assert!(early.is_err());
    pc.sql(&format!("UPDATE credentials SET favorite = 0, updated_at = '3' WHERE id = '{id}'")).await;
    drop(turn);
    waiting.await.unwrap();
    assert_eq!(pc.one(&favorite).await.unwrap(), "0");
    assert_eq!(pc.password_of(&id).await.unwrap().unwrap(), "second");
}

// ─── Import and export ──────────────────────────────────────────────

fn inputs(items: Vec<serde_json::Value>) -> Vec<CredentialInput> {
    items.into_iter().map(|item| serde_json::from_value(item).unwrap()).collect()
}

#[tokio::test]
async fn five_thousand_logins_are_imported_and_upgraded_in_one_go() {
    let pc = Computer::new().await;
    pc.set_password_in_old_app("one").await;
    pc.vault.init(&pc.db).await.unwrap();
    pc.unlock("one").await.unwrap();
    let items = || {
        inputs((0..5000)
            .map(|i| login(&format!("Site {i}"), "me", &format!("https://s{i}.com"), &format!("pw{i}")))
            .collect())
    };
    pc.fail(|faults| faults.fail_after = Some(15));
    assert!(import(&pc.db, &pc.vault, items(), false).await.is_err());
    assert_eq!(pc.one("SELECT COUNT(*) FROM credentials").await.unwrap(), "0");

    let start = std::time::Instant::now();
    let report = import(&pc.db, &pc.vault, items(), false).await.unwrap();
    println!("5000 imported in {:?}", start.elapsed());
    assert_eq!(report.added, 5000);
    let start = std::time::Instant::now();
    let report = import(&pc.db, &pc.vault, items(), false).await.unwrap();
    println!("5000 compared in {:?}", start.elapsed());
    assert_eq!((report.added, report.updated, report.skipped), (0, 0, 5000));

    let before = pc.contents().await;
    let start = std::time::Instant::now();
    let copy = verified(pc.upgrade("one").await).backup.unwrap();
    println!("5000 upgraded in {:?}", start.elapsed());
    assert!(pc.contents().await == before);
    let start = std::time::Instant::now();
    assert_eq!(pc.list().await.len(), 5000);
    println!("5000 listed in {:?}", start.elapsed());
    let start = std::time::Instant::now();
    verified(pc.restore(&copy.id, "one").await);
    println!("5000 restored in {:?}", start.elapsed());
    pc.unlock("one").await.unwrap();
    assert!(pc.contents().await == before);
}

#[tokio::test]
async fn an_import_updates_passwords_and_keeps_the_rest() {
    let pc = Computer::new().await;
    let mut stored = login("Mine", "me", "https://a.com", "old");
    stored["totp"] = json!({ "secret": "JBSWY3DPEHPK3PXP" });
    let id = pc.save(stored).await;

    let mut file = login("Theirs", "me", "https://a.com/login", "new");
    file["id"] = json!(id);
    file["notes"] = json!("their note");
    file["tags"] = json!(["imported"]);
    let mut other_note = login("Mine", "me", "https://a.com", "old");
    other_note["notes"] = json!("another note");
    let note = |notes: &str| json!({ "type": "secure_note", "name": "Note", "notes": notes });
    let items = vec![
        file.clone(),
        file,
        login("Same", "me", "https://a.com", "old"),
        login("Other user", "you", "https://a.com", "old"),
        note("one"),
        note("two"),
        note("one"),
        json!({ "type": "secure_note", "name": "Bad code", "totp": { "secret": "not base32!" } }),
    ];
    use Outcome::*;
    let expected = [Updated, Skipped, Skipped, Added, Added, Added, Skipped, Added];
    let dry = import(&pc.db, &pc.vault, inputs(items.clone()), true).await.unwrap();
    assert_eq!(dry.results, expected);
    assert_eq!(pc.one("SELECT COUNT(*) FROM credentials").await.unwrap(), "1");
    let report = import(&pc.db, &pc.vault, inputs(items), false).await.unwrap();
    assert_eq!(report.results, expected);

    let keys = pc.vault.open_keys().unwrap();
    let stored = read_items(&pc.db, Some(&id)).await.unwrap().pop().unwrap();
    let meta: Meta = stored.read(&keys).unwrap();
    assert_eq!((&*meta.name, meta.notes.as_deref()), ("Mine", Some("their note")));
    assert_eq!((meta.tag_list(), meta.urls.len()), (vec!["imported".to_string()], 2));
    assert_eq!(credentials::tests::old_values(&pc.db, &pc.vault, &id).await, ["old"]);
    assert!(pc.contents().await.to_string().contains("not base32!"));

    // Another note can't be merged without losing one, so it is a second item
    let report = import(&pc.db, &pc.vault, inputs(vec![other_note]), false).await.unwrap();
    assert_eq!(report.results, [Added]);
}

#[tokio::test]
async fn an_import_sees_new_addresses_and_other_code_settings() {
    let pc = Computer::new().await;
    let base = || login("A", "me", "https://a.com", "pw");
    let mut stored = base();
    stored["totp"] = json!({ "secret": "JBSWY3DPEHPK3PXP" });
    let id = pc.save(stored).await;
    let with = |key: &str, value: serde_json::Value| {
        let mut item = base();
        item[key] = value;
        item
    };
    use Outcome::*;
    for (item, expected) in [
        (with("totp", json!({ "secret": "jbsw y3dp ehpk 3pxp" })), Skipped),
        (with("urls", json!([{ "url": "https://a.com/" }])), Skipped),
        (with("urls", json!([{ "url": "https://a.com" }, { "url": "https://b.com" }])), Updated),
        (with("totp", json!({ "secret": "JBSWY3DPEHPK3PXP", "digits": 8 })), Added),
        (with("totp", json!({ "secret": "JBSWY3DPEHPK3PXP", "period": 60 })), Added),
        (with("urls", json!([{ "url": "https://a.com", "match": "never" }])), Added),
    ] {
        let dry = import(&pc.db, &pc.vault, inputs(vec![item.clone()]), true).await.unwrap();
        assert_eq!(dry.results, [expected], "{item}");
    }
    let new = with("urls", json!([{ "url": "https://a.com" }, { "url": "https://b.com" }]));
    import(&pc.db, &pc.vault, inputs(vec![new]), false).await.unwrap();
    let item = pc.list().await.pop().unwrap();
    assert_eq!((item.id, item.urls.len(), item.has_totp), (id, 2, true));
}

#[tokio::test]
async fn an_export_comes_back_complete() {
    let (pc, _) = Computer::with_password(2).await;
    pc.save(login("Two", "me", "https://two.com", "pw")).await;
    let run = |password: Option<&str>, master: &str| {
        let password = password.map(|password| Zeroizing::new(password.to_string()));
        export(&pc.db, &pc.vault, password, Some(master.into()), None)
    };
    assert_eq!(run(None, "wrong").await, Err(WRONG_PASSWORD.into()));
    assert!(run(Some(""), "one").await.is_err());

    let sealed = run(Some("file password"), "one").await.unwrap();
    let plain = run(None, "one").await.unwrap();
    assert!(!sealed.contains("NameMarker") && sealed.contains("argon2id"));
    assert_eq!(read_export(&sealed, Some("nope")).err().unwrap(), "WRONG_PASSWORD");
    assert_eq!(read_export(&sealed, None).err().unwrap(), "PASSWORD_NEEDED");
    let mut costly: serde_json::Value = serde_json::from_str(&sealed).unwrap();
    costly["kdf"]["memoryKiB"] = json!(u32::MAX);
    assert!(read_export(&costly.to_string(), Some("file password")).is_err());
    assert!(read_export("{\"items\": []}", None).is_err());

    let items_of = |text: &str| {
        let mut file: serde_json::Value = serde_json::from_str(text).unwrap();
        let mut items = file["items"].take().as_array().unwrap().clone();
        items.sort_by_key(|item| item["name"].to_string());
        items
    };
    for (text, password) in [(&sealed, Some("file password")), (&plain, None)] {
        let file = read_export(text, password).ok().unwrap();
        assert!(file.unreadable.is_empty());
        let other = Computer::new().await;
        import(&other.db, &other.vault, file.items, false).await.unwrap();
        let again = export(&other.db, &other.vault, None, None, None).await.unwrap();
        assert_eq!(items_of(&again), items_of(&plain));
    }
}

#[tokio::test]
async fn health_finds_weak_reused_and_insecure_logins() {
    let pc = Computer::new().await;
    let strong = "x9$Lq2!vRt7#mWz4";
    let a = pc.save(login("A", "me", "https://a.test", strong)).await;
    let b = pc.save(login("B", "me", "http://b.test", strong)).await;
    let c = pc.save(login("C", "me", "http://192.168.1.1", "password1")).await;
    let trashed = pc.save(login("D", "me", "https://d.test", strong)).await;
    pc.sql(&format!("UPDATE credentials SET deleted_at = 'x' WHERE id = '{trashed}'")).await;
    let ago = (chrono::Utc::now() - chrono::Duration::days(100)).to_rfc3339();
    pc.sql(&format!("UPDATE credentials SET created_at = '{ago}' WHERE id <> '{c}'")).await;
    let mut input = login("B", "me", "http://b.test", "changed");
    input["id"] = json!(b);
    pc.save(input.clone()).await;
    input["fields"][2]["value"] = json!(strong);
    pc.save(input).await;

    let report = super::vault_health::health(&pc.db, &pc.vault).await.unwrap();
    let of = |id: &String| report.items.iter().find(|item| item.id == *id).unwrap();
    assert_eq!(report.items.len(), 3);
    assert_eq!((of(&a).weak, of(&a).insecure_url, of(&a).old_days), (false, false, 100));
    assert_eq!(of(&a).reused_with, std::slice::from_ref(&b));
    assert_eq!((of(&b).insecure_url, of(&b).old_days), (true, 0));
    assert_eq!((of(&c).weak, of(&c).insecure_url), (true, false));
    assert!(of(&c).reused_with.is_empty());
    assert!(!serde_json::to_string(&report).unwrap().contains(strong));
}

// ─── Touch ID ───────────────────────────────────────────────────────

async fn computer_with_touch_id(format: i64) -> Computer {
    let (pc, _) = Computer::with_password(format).await;
    *pc.finger.fingers.lock().unwrap() = Some(vec![1]);
    pc.vault.biometric_enable(&pc.db).await.unwrap();
    pc.vault.lock().await.unwrap();
    pc
}

#[tokio::test]
async fn a_finger_opens_the_vault_also_after_a_restart() {
    for format in [1, 2] {
        let mut pc = computer_with_touch_id(format).await;
        assert!(pc.vault.biometric_enable(&pc.db).await.is_err(), "needs the open vault");
        pc.restart();
        pc.finger.refuses.store(true, Ordering::Relaxed);
        let refused = pc.vault.biometric_unlock(&pc.db, "").await;
        assert_eq!(refused, Err("CANCELLED".into()));
        assert_eq!(pc.finger.reads.load(Ordering::Relaxed), 0, "read without a finger");
        assert!(pc.vault.get_key().is_err());

        pc.finger.refuses.store(false, Ordering::Relaxed);
        assert!(!pc.vault.biometric_unlock(&pc.db, "").await.unwrap().is_locked);
        assert_eq!(pc.list().await[0].name, "NameMarker");
    }
    let pc = Computer::new().await;
    *pc.finger.fingers.lock().unwrap() = Some(vec![1]);
    assert!(pc.vault.biometric_enable(&pc.db).await.is_err(), "needs a password");
}

#[tokio::test]
async fn touch_id_ends_with_the_password_or_the_fingers() {
    for change in ["fingers", "password", "upgrade", "elsewhere", "keychain"] {
        let pc = computer_with_touch_id(1).await;
        match change {
            "fingers" => *pc.finger.fingers.lock().unwrap() = Some(vec![1, 2]),
            "password" => {
                pc.set_password(Some("one"), Some("two")).await;
                pc.vault.lock().await.unwrap();
            }
            "upgrade" => {
                verified(pc.upgrade("one").await);
                pc.vault.lock().await.unwrap();
            }
            "elsewhere" => {
                let old = pc.old_app();
                old.init(&pc.db).await.unwrap();
                old.rekey(&pc.db, Some("one".into()), Some("two".into()), None).await.unwrap();
            }
            _ => *pc.finger.key.lock().unwrap() = Some(random_key()),
        }
        let result = pc.vault.biometric_unlock(&pc.db, "").await;
        assert_eq!(result, Err("TOUCH_ID_OFF".into()), "{change}");
        assert!(pc.vault.get_key().is_err());
        assert!(pc.finger.key.lock().unwrap().is_none());
        assert!(!pc.vault.biometric_status(&pc.db).await.unwrap().enabled);
        assert!(pc.db.device_setting("vault_touch_id").await.unwrap().is_none());
    }
}

#[tokio::test]
async fn the_keys_of_a_vault_fit_only_there() {
    let (a, b) = (Computer::with_password(2).await.0, Computer::with_password(2).await.0);
    // The same password, but another salt
    let foreign = b.vault.keys(&b.db).await.unwrap();
    let tables = read_tables(&a.db, None).await.unwrap();
    assert!(super::vault_rows::items(&tables)[0].read(&foreign).is_none());
}

// ─── With a real sync server ────────────────────────────────────────

/// Passes connections on to the server. When it is told to, it lets the next write
/// of Badami through, and then drops the connection instead of the answer.
struct Proxy {
    url: String,
    drops_answers: Arc<std::sync::atomic::AtomicBool>,
    is_down: Arc<std::sync::atomic::AtomicBool>,
}

impl Proxy {
    async fn new(server: &str) -> Self {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let target = server.trim_start_matches("http://").to_string();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let drops_answers = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let is_down = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (drops, down) = (drops_answers.clone(), is_down.clone());
        tokio::spawn(async move {
            while let Ok((client, _)) = listener.accept().await {
                if down.load(Ordering::Relaxed) {
                    continue;
                }
                let server = tokio::net::TcpStream::connect(&target).await.unwrap();
                let (drops, down) = (drops.clone(), down.clone());
                tokio::spawn(async move {
                    let is_write = std::sync::atomic::AtomicBool::new(false);
                    let (mut client_read, mut client_write) = client.into_split();
                    let (mut server_read, mut server_write) = server.into_split();
                    let up = async {
                        let mut buffer = vec![0; 65536];
                        while let Ok(count) = client_read.read(&mut buffer).await {
                            if count == 0 || down.load(Ordering::Relaxed) {
                                break;
                            }
                            // Only `Server::transaction` uses this address
                            if buffer[..count].starts_with(b"POST /v3/pipeline") {
                                is_write.store(true, Ordering::Relaxed);
                            }
                            server_write.write_all(&buffer[..count]).await.unwrap();
                        }
                    };
                    let answers = async {
                        let mut buffer = vec![0; 65536];
                        while let Ok(count) = server_read.read(&mut buffer).await {
                            if count == 0 || down.load(Ordering::Relaxed) {
                                break;
                            }
                            if is_write.load(Ordering::Relaxed) && drops.swap(false, Ordering::Relaxed) {
                                down.store(true, Ordering::Relaxed);
                                break;
                            }
                            if client_write.write_all(&buffer[..count]).await.is_err() {
                                break;
                            }
                        }
                    };
                    tokio::select! { _ = up => {}, _ = answers => {} }
                });
            }
        });
        Self { url, drops_answers, is_down }
    }
}

/// The plain words that are in the files of the replica.
fn replica_words(dir: &std::path::Path) -> Vec<&'static str> {
    let files: Vec<u8> = ["badami_sync.db", "badami_sync.db-wal"]
        .iter()
        .flat_map(|name| std::fs::read(dir.join(name)).unwrap_or_default())
        .collect();
    let has = |word: &str| files.windows(word.len()).any(|part| part == word.as_bytes());
    WORDS.iter().copied().filter(|word| has(word)).collect()
}

/// Start with an empty libsql-server, such as `sqld -d <new folder>`, and
/// `BADAMI_TEST_SERVER=http://127.0.0.1:8099 cargo test --lib vault_on_a_real_server -- --ignored`
#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn vault_on_a_real_server() {
    let server = std::env::var("BADAMI_TEST_SERVER").unwrap();
    let proxy = Proxy::new(&server).await;
    // Sync was turned on before there was a password
    let (first, mut second) = (Computer::new().await, Computer::new().await);
    let id = first.save(marked()).await;
    first.set_password_in_old_app("one").await;
    first.vault.init(&first.db).await.unwrap();
    first.unlock("one").await.unwrap();
    first.save(with_new_password(&id, "newer")).await;
    turn_on_sync(&first.db, &first.dir.0, &proxy.url).await.unwrap();
    turn_on_sync(&second.db, &second.dir.0, &server).await.unwrap();
    second.restart();
    first.vault.init(&first.db).await.unwrap();
    assert!(second.vault.init(&second.db).await.unwrap().is_locked);
    second.unlock("one").await.unwrap();
    let contents = first.contents().await;
    assert_eq!(second.contents().await, contents);
    assert!(!first.leaks().is_empty());

    // Every statement of the upgrade can fail on the server
    let before = first.stored().await;
    for steps in 0.. {
        first.fail(|faults| faults.fail_after = Some(steps));
        match first.upgrade("one").await {
            Err(e) => assert!(e.contains("interrupted"), "{e}"),
            Ok(report) => {
                println!("server: failed at each of {steps} statements");
                verified(Ok(report));
                break;
            }
        }
        first.db.pull_latest().await.unwrap();
        assert!(first.stored().await == before, "after {steps} statements");
    }
    assert_eq!(first.contents().await, contents);
    assert_eq!(first.leaks(), [""; 0]);
    println!("words after the upgrade: {:?}", replica_words(&first.dir.0));
    assert!(first.vault.status().unwrap().cleanup_pending);
    check_renewing(&first, &proxy).await;

    // The other computer has the old state open, and can't write or read on
    let error = second.try_save(login("Late", "u", "https://a.com", "p")).await.unwrap_err();
    assert!(error.contains("changed on another device"), "{error}");
    assert!(second.vault.get_key().is_err());
    second.unlock("one").await.unwrap();
    assert_eq!(second.contents().await, contents);
    second.save(login("Second", "u", "https://second.com", "p")).await;

    // Both want to change the password at once, and one wins
    *second.finger.fingers.lock().unwrap() = Some(vec![1]);
    second.vault.biometric_enable(&second.db).await.unwrap();
    let (a, b) = tokio::join!(
        first.rekey(Some("one"), Some("from first")),
        second.rekey(Some("one"), Some("from second")),
    );
    println!("race: {:?} / {:?}", a.as_ref().map(|r| r.state), b.as_ref().map(|r| r.state));
    assert_eq!([&a, &b].iter().filter(|result| result.is_ok()).count(), 1, "{a:?} {b:?}");
    let password = if a.is_ok() { "from first" } else { "from second" };
    verified(if a.is_ok() { a } else { b });
    for pc in [&first, &second] {
        pc.db.pull_latest().await.unwrap();
        pc.vault.init(&pc.db).await.unwrap();
        assert_eq!(pc.unlock(password).await.unwrap().damaged, 0);
    }
    assert_eq!(first.contents().await, second.contents().await);
    let off = second.vault.biometric_unlock(&second.db, "").await;
    assert_eq!(off, Err("TOUCH_ID_OFF".into()));

    // The answer gets lost, and then the connection
    let contents = second.contents().await;
    proxy.drops_answers.store(true, Ordering::Relaxed);
    let lost = first.rekey(Some(password), Some("two")).await;
    println!("answer dropped by the proxy: {:?}", lost.as_ref().map(|report| report.state));
    assert_eq!(lost.unwrap().state, ChangeState::Uncertain);
    assert!(proxy.is_down.load(Ordering::Relaxed));
    assert_eq!(first.password_of(&id).await.unwrap_err(), VAULT_PENDING);
    proxy.is_down.store(false, Ordering::Relaxed);
    assert_eq!(first.vault.check_change(&first.db).await.unwrap().state, ChangeState::Verified);
    assert_eq!(first.contents().await, contents);

    // Turn Touch ID on again for the next change, which comes from elsewhere
    second.db.pull_latest().await.unwrap();
    second.vault.init(&second.db).await.unwrap();
    second.unlock("two").await.unwrap();
    second.vault.biometric_enable(&second.db).await.unwrap();
    first.set_password(Some("two"), Some("three")).await;
    second.db.pull_latest().await.unwrap();
    let off = second.vault.biometric_unlock(&second.db, "").await;
    assert_eq!(off, Err("TOUCH_ID_OFF".into()), "after a change on another computer");
    second.unlock("three").await.unwrap();

    // A server that says there is no password
    let good = "SELECT json_array(has_master_password, argon2_salt, format) FROM vault_config";
    let settings = first.one(good).await;
    let row = query(&first.db, "SELECT argon2_salt FROM vault_config", vec![]).await.unwrap()[0][0].clone();
    first.sql("UPDATE vault_config SET has_master_password = 0, argon2_salt = NULL, format = 1").await;
    second.db.pull_latest().await.unwrap();
    assert_eq!(second.vault.init(&second.db).await.unwrap_err(), VAULT_DOWNGRADED);
    second.db.run_transaction(vec![(
        "UPDATE vault_config SET has_master_password = 1, argon2_salt = ?, format = 2".into(), vec![row],
    )]).await.unwrap();
    first.db.pull_latest().await.unwrap();
    assert_eq!(first.one(good).await, settings);
    first.vault.init(&first.db).await.unwrap();
    first.unlock("three").await.unwrap();

    // The trash asks the server for the time
    assert!((first.db.server_time().await.unwrap().unwrap() - chrono::Utc::now().timestamp()).abs() < 5);

    // Restore the copy from before the upgrade, failing at every statement first
    let copy = first.copies().last().unwrap().id.clone();
    let before = first.contents().await;
    for steps in 0.. {
        first.fail(|faults| faults.fail_after = Some(steps));
        match first.restore(&copy, "one").await {
            Err(e) => assert!(e.contains("interrupted"), "{e}"),
            Ok(report) => {
                println!("server restore: failed at each of {steps} statements");
                verified(Ok(report));
                break;
            }
        }
        first.db.pull_latest().await.unwrap();
        assert!(first.contents().await == before, "after {steps} statements");
    }
    assert_eq!(first.unlock("one").await.unwrap().format, 1);
    assert_eq!(first.password_of(&id).await.unwrap().unwrap(), "newer");
    assert_eq!(first.list().await.len(), 1);
    second.db.pull_latest().await.unwrap();
    assert_eq!(second.vault.init(&second.db).await.unwrap_err(), VAULT_DOWNGRADED);

    // 5,000 items in one request
    let items = (0..5000)
        .map(|i| login(&format!("Site {i}"), "me", &format!("https://s{i}.com"), &format!("pw{i}")));
    let start = std::time::Instant::now();
    import(&first.db, &first.vault, inputs(items.collect()), false).await.unwrap();
    println!("5000 imported on the server in {:?}", start.elapsed());
    let before = first.contents().await;
    let start = std::time::Instant::now();
    verified(first.upgrade("one").await);
    println!("5001 upgraded on the server in {:?}", start.elapsed());
    assert!(first.contents().await == before);

    // Too large for one request: refused before anything is written
    for i in 0..14 {
        let notes = "x".repeat(1024 * 1024);
        first.save(json!({ "type": "secure_note", "name": format!("{i}"), "notes": notes })).await;
    }
    let (stored, copies) = (first.stored().await, first.copies().len());
    let error = first.rekey(Some("one"), Some("two")).await.unwrap_err();
    println!("{error}");
    assert!(error.contains("too large"));
    assert!(first.stored().await == stored && first.copies().len() == copies);
}

/// This process ends at one of the steps of a change of the whole vault.
#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn helper_that_is_killed_while_changing() {
    let (Ok(server), Ok(dir), Ok(step), Ok(copy)) = (
        std::env::var("BADAMI_TEST_SERVER"),
        std::env::var("BADAMI_TEST_KILL_DIR"),
        std::env::var("BADAMI_TEST_KILL_STEP"),
        std::env::var("BADAMI_TEST_COPY"),
    ) else {
        return;
    };
    let dir = std::path::PathBuf::from(dir);
    let db = reopen_synced(&dir, &server).await;
    let vault = vault_in(&dir, &FakeKeyStore::default(), Arc::default());
    vault.init(&db).await.unwrap();
    vault.unlock(&db, "one".into()).await.unwrap();
    if std::env::var("BADAMI_TEST_FORGOTTEN").is_ok() {
        db.faults.lock().unwrap().offline_later = true;
        let report = vault.rekey(&db, Some("one".into()), Some("forgotten".into()), None).await;
        assert_eq!(report.unwrap().state, ChangeState::NotDownloaded);
        db.faults.lock().unwrap().offline = false;
    }
    super::db_replica::tests::STEPS_LEFT.store(step.parse().unwrap(), Ordering::Relaxed);
    let report = match &*copy {
        "" => vault.upgrade(&db, "one".into()).await,
        copy => vault.restore(&db, copy, "one", &[], false).await,
    };
    assert_eq!(report.unwrap().state, ChangeState::Verified);
}

/// One computer that starts the app again, as the windows do it: `vault_init`, then the
/// password, and nothing else.
async fn started_again(dir: TempDir, store: &FakeKeyStore, server: &str) -> (Computer, Option<ChangeState>) {
    let db = reopen_synced(&dir.0, server).await;
    let finger = Arc::new(FakeBiometrics::default());
    let vault = vault_in(&dir.0, store, finger.clone());
    let pc = Computer { dir, db, store: store.clone(), finger, vault };
    let status = pc.vault.init(&pc.db).await.unwrap();
    assert!(status.is_locked);
    let state = pc.pending();
    assert_eq!(status.pending, state.is_some());
    assert_eq!(pc.unlock("bad").await.unwrap_err(), WRONG_PASSWORD);
    let status = pc.unlock("one").await.unwrap();
    assert_eq!((status.is_locked, status.pending, status.damaged), (false, false, 0));
    (pc, state)
}

/// The new password is forgotten and its change wasn't checked, and then the restore of
/// the copy is killed at every step. The next start always has a way back.
async fn killed_restores_of_an_unchecked_vault(
    mut pc: Computer,
    copy: &str,
    server: &str,
    url: &str,
) -> Computer {
    let before = pc.contents().await;
    let mut ends = Vec::new();
    for step in 0.. {
        if pc.vault.status().unwrap().format == 1 {
            verified(pc.upgrade("one").await);
        }
        let Computer { dir, store, db, vault, finger } = pc;
        drop((db, vault));
        let helper = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--ignored", "--nocapture", "helper_that_is_killed_while_changing"])
            .env("BADAMI_TEST_SERVER", server)
            .env("BADAMI_TEST_KILL_DIR", &dir.0)
            .env("BADAMI_TEST_KILL_STEP", step.to_string())
            .env("BADAMI_TEST_COPY", copy)
            .env("BADAMI_TEST_FORGOTTEN", "1")
            .output()
            .unwrap();
        let was_killed = std::os::unix::process::ExitStatusExt::signal(&helper.status).is_some();
        assert!(was_killed || helper.status.success(), "{}", String::from_utf8_lossy(&helper.stderr));
        let db = reopen_synced(&dir.0, url).await;
        let vault = vault_in(&dir.0, &store, finger.clone());
        pc = Computer { dir, db, store, finger, vault };
        let status = pc.vault.init(&pc.db).await.unwrap();
        ends.push(format!("{} {:?}", status.format, pc.pending()));
        if status.pending {
            assert_eq!(pc.pending(), Some(ChangeState::NeedsPassword));
            assert_eq!(pc.unlock("one").await.unwrap_err(), WRONG_PASSWORD);
            verified(pc.restore(copy, "one").await);
        }
        assert_eq!(pc.unlock("one").await.unwrap().format, 1);
        assert_eq!(pc.contents().await, before, "killed at step {step}");
        if !was_killed {
            break;
        }
    }
    println!("restore of an unchecked vault: state after each step: {ends:?}");
    assert!(ends.len() > 7);
    pc
}

/// The real server gets to a request before the check, at the fence, and after it.
async fn late_commits(pc: &Computer, copy: &str) {
    let before = pc.contents().await;
    for moment in ["before the check", "at the fence", "after the fence"] {
        verified(pc.restore(copy, "one").await);
        pc.unlock("one").await.unwrap();
        pc.fail(|faults| (faults.hold, faults.offline_later) = (true, true));
        assert_eq!(pc.upgrade("one").await.unwrap().state, ChangeState::Uncertain);
        pc.fail(|faults| faults.offline = false);
        match moment {
            "before the check" => drop(release(&pc.db).await.unwrap()),
            "at the fence" => pc.fail(|faults| faults.release_at_next = true),
            _ => {}
        }
        let state = pc.vault.check_change(&pc.db).await.unwrap().state;
        let late = pc.db.faults.lock().unwrap().held.is_some();
        println!("a request that arrives {moment}: {state:?}");
        if late {
            println!("  and then: {}", release(&pc.db).await.unwrap_err());
            assert_eq!(state, ChangeState::Rejected);
            pc.unlock("one").await.unwrap();
            verified(pc.upgrade("one").await);
        } else {
            assert_eq!(state, ChangeState::Verified);
        }
        assert_eq!(pc.contents().await, before);
    }
}

/// One computer with sync: vaults of 0, 1 and 3,000 items are upgraded and restored, with
/// a lost answer, and with a process that is killed at every step. Needs an empty server.
#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn changes_on_a_real_server() {
    let server = std::env::var("BADAMI_TEST_SERVER").unwrap();
    let proxy = Proxy::new(&server).await;
    let mut pc = Computer::new().await;
    pc.set_password_in_old_app("one").await;
    turn_on_sync(&pc.db, &pc.dir.0, &proxy.url).await.unwrap();
    pc.vault.init(&pc.db).await.unwrap();
    pc.unlock("one").await.unwrap();
    let mut renewed = false;

    for count in [0, 1, 3000] {
        if count == 1 {
            let id = pc.save(marked()).await;
            pc.save(with_new_password(&id, "newer")).await;
        } else if count == 3000 {
            let items = (1..3000).map(|i| {
                login(&format!("Site {i}"), "me", &format!("https://s{i}.com"), &format!("pw{i}"))
            });
            import(&pc.db, &pc.vault, inputs(items.collect()), false).await.unwrap();
        }
        let before = pc.contents().await;
        assert_eq!(before.as_array().unwrap().len(), count);

        // The answer is lost, and the app is closed before the connection is back
        proxy.drops_answers.store(true, Ordering::Relaxed);
        assert_eq!(pc.upgrade("one").await.unwrap().state, ChangeState::Uncertain);
        let copy = pc.copies()[0].id.clone();
        let Computer { dir, store, db, vault, .. } = pc;
        drop((db, vault));
        let db = reopen_synced(&dir.0, &proxy.url).await;
        let vault = vault_in(&dir.0, &store, Arc::default());
        assert!(vault.init(&db).await.unwrap().pending);
        let state = vault.pending_change().unwrap().unwrap().state;
        assert_eq!(state, ChangeState::Uncertain);
        proxy.is_down.store(false, Ordering::Relaxed);
        drop((db, vault));
        let state;
        (pc, state) = started_again(dir, &store, &proxy.url).await;
        assert_eq!(state, Some(ChangeState::NeedsPassword));
        assert_eq!(pc.vault.status().unwrap().format, 2);
        assert_eq!(pc.contents().await, before);
        if count == 0 {
            // A new token while a change isn't checked
            proxy.drops_answers.store(true, Ordering::Relaxed);
            pc.rekey(Some("one"), Some("one")).await.unwrap();
            proxy.is_down.store(false, Ordering::Relaxed);
            assert!(may_disable_sync(&pc.db).await.is_err());
            change_token(&pc.dir.0, &pc.db, "new").await.unwrap();
            assert_eq!(pc.vault.check_change(&pc.db).await.unwrap().state, ChangeState::Verified);
            may_disable_sync(&pc.db).await.unwrap();
        }
        if count == 1 {
            late_commits(&pc, &copy).await;
            pc = killed_restores_of_an_unchecked_vault(pc, &copy, &server, &proxy.url).await;
            verified(pc.upgrade("one").await);
        }
        if count == 1 && !renewed {
            check_renewing(&pc, &proxy).await;
            renewed = true;
        }

        // Back to format 1, from the copy
        verified(pc.restore(&copy, "one").await);
        assert_eq!(pc.unlock("one").await.unwrap().format, 1);
        assert_eq!(pc.contents().await, before);

        for restores in [false, true] {
            let start = if restores { 2 } else { 1 };
            let mut ends = Vec::new();
            for step in 0.. {
                if pc.vault.status().unwrap().format != start {
                    verified(match restores {
                        true => pc.upgrade("one").await,
                        false => pc.restore(&copy, "one").await,
                    });
                    if !restores {
                        pc.unlock("one").await.unwrap();
                    }
                }
                let Computer { dir, store, db, vault, .. } = pc;
                drop((db, vault));
                let helper = std::process::Command::new(std::env::current_exe().unwrap())
                    .args(["--ignored", "--nocapture", "helper_that_is_killed_while_changing"])
                    .env("BADAMI_TEST_SERVER", &server)
                    .env("BADAMI_TEST_KILL_DIR", &dir.0)
                    .env("BADAMI_TEST_KILL_STEP", step.to_string())
                    .env("BADAMI_TEST_COPY", if restores { &*copy } else { "" })
                    .output()
                    .unwrap();
                let was_killed = std::os::unix::process::ExitStatusExt::signal(&helper.status).is_some();
                assert!(was_killed || helper.status.success(), "{}", String::from_utf8_lossy(&helper.stderr));
                let state;
                (pc, state) = started_again(dir, &store, &proxy.url).await;
                assert!(pc.contents().await == before, "killed at step {step}");
                ends.push(format!("{} {state:?}", pc.vault.status().unwrap().format));
                if !was_killed {
                    break;
                }
            }
            println!("{count} items, {}: format and state after each step: {ends:?}",
                if restores { "restore" } else { "upgrade" });
            assert!(ends.len() > 7);
        }
        if pc.vault.status().unwrap().format == 2 {
            verified(pc.restore(&copy, "one").await);
            pc.unlock("one").await.unwrap();
        }
    }
}

/// Replace the replica of a synced computer: refused when in doubt, then done, and
/// killed at every step.
async fn check_renewing(pc: &Computer, proxy: &Proxy) {
    use super::db_replica::tests::SPOILS;
    let contents = pc.contents().await;
    let device = "SELECT json_group_array(key || value) FROM device_settings";
    let settings = || async { text(device_row(&pc.dir.0, device).await) };
    let before = settings().await;
    let set = |dir: &std::path::Path| {
        let mut names: Vec<_> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .filter(|name| name.starts_with("badami_sync.db"))
            .collect();
        names.sort();
        names
    };
    let names = set(&pc.dir.0);

    // Another content, and no server
    SPOILS.store(true, Ordering::Relaxed);
    let error = pc.vault.renew_replica(&pc.db).await.unwrap_err();
    assert!(error.contains("isn't the same"), "{error}");
    proxy.is_down.store(true, Ordering::Relaxed);
    assert!(pc.vault.renew_replica(&pc.db).await.is_err());
    proxy.is_down.store(false, Ordering::Relaxed);
    assert_eq!(replica_words(&pc.dir.0), WORDS);
    assert!(pc.vault.status().unwrap().cleanup_pending);
    assert_eq!(pc.contents().await, contents);

    // A process that ends at each step, on a copy of the folder
    let mut steps = 0;
    loop {
        let dir = TempDir::new();
        for entry in std::fs::read_dir(&pc.dir.0).unwrap().flatten() {
            if entry.path().is_file() {
                std::fs::copy(entry.path(), dir.0.join(entry.file_name())).unwrap();
            }
        }
        let helper = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--ignored", "--nocapture", "helper_that_is_killed_while_renewing"])
            .env("BADAMI_TEST_KILL_DIR", &dir.0)
            .env("BADAMI_TEST_KILL_STEP", steps.to_string())
            .output()
            .unwrap();
        // The next start has no network
        let db = reopen_synced(&dir.0, "http://127.0.0.1:1").await;
        let vault = vault_in(&dir.0, &pc.store, Arc::default());
        assert!(vault.init(&db).await.unwrap().is_locked);
        vault.unlock(&db, "one".into()).await.unwrap();
        let keys = vault.keys(&db).await.unwrap();
        let other = Computer { dir, db, store: pc.store.clone(), finger: Arc::default(), vault };
        assert_eq!(other.contents_with(&keys).await, contents, "killed at step {steps}");
        let leftover: Vec<_> =
            set(&other.dir.0).into_iter().filter(|n| !names.contains(n)).collect();
        assert!(leftover.iter().all(|name| name.ends_with("-shm") || name.ends_with(".tmp")), "{leftover:?}");
        if helper.status.success() {
            assert_eq!(replica_words(&other.dir.0), [""; 0]);
            break;
        }
        steps += 1;
    }
    println!("replacing the replica: killed at each of {steps} steps");
    assert!(steps >= 6, "{steps}");

    pc.vault.renew_replica(&pc.db).await.unwrap();
    println!("words after replacing the replica: {:?}", replica_words(&pc.dir.0));
    assert_eq!(replica_words(&pc.dir.0), [""; 0]);
    assert!(!pc.vault.status().unwrap().cleanup_pending);
    assert_eq!(pc.contents().await, contents);
    assert_eq!(set(&pc.dir.0), names);
    let after = settings().await.unwrap();
    assert_eq!(after.replace(",\"vault_replica_clean1\"", ""), before.unwrap());
    // And it goes on syncing
    let id = pc.save(login("After", "u", "https://after.com", "p")).await;
    assert_eq!(pc.password_of(&id).await.unwrap().unwrap(), "p");
    pc.sql(&format!("DELETE FROM credentials WHERE id = '{id}'")).await;
}

async fn device_row(dir: &std::path::Path, sql: &str) -> Option<Value> {
    query(&local_database(dir).await, sql, vec![]).await.unwrap().pop()?.pop()
}

#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn helper_that_is_killed_while_renewing() {
    let (Ok(server), Ok(dir), Ok(step)) = (
        std::env::var("BADAMI_TEST_SERVER"),
        std::env::var("BADAMI_TEST_KILL_DIR"),
        std::env::var("BADAMI_TEST_KILL_STEP"),
    ) else {
        return;
    };
    let dir = std::path::PathBuf::from(dir);
    let db = reopen_synced(&dir, &server).await;
    let vault = vault_in(&dir, &FakeKeyStore::default(), Arc::default());
    super::db_replica::tests::STEPS_LEFT.store(step.parse().unwrap(), Ordering::Relaxed);
    vault.renew_replica(&db).await.unwrap();
}

/// Everything that installing and using this version writes, for a synced vault of
/// Badami 1.20 with a master password. Needs an empty server.
#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn installed_on_a_real_server() {
    let server = std::env::var("BADAMI_TEST_SERVER").unwrap();
    // Made by 1.20, on the schema of 1.20
    let (dir, store) = (TempDir::new(), FakeKeyStore::default());
    let key = store.make();
    let db = old_local_database(&dir.0).await;
    let old = vault_1_20::vault_with(key);
    old.init(&db).await.unwrap();
    let mut input = marked();
    input["totp"].take();
    input["env_vars"] = json!([{ "id": null, "key": "TOKEN", "value": "var" }]);
    let id = credentials_1_20::save(&db, &old, old_input(input)).await.unwrap();
    credentials_1_20::save(&db, &old, old_input(login("Two", "u", "https://two.com", "p"))).await.unwrap();
    old.rekey(&db, None, Some("one".into()), None).await.unwrap();
    let (code, iv) = vault_1_20::encrypt_value("JBSWY3DPEHPK3PXP", &old.get_key().unwrap()).unwrap();
    db.run_transaction(vec![
        ("INSERT INTO credential_totp (id, credential_id, encrypted_secret, iv) VALUES ('t', ?, ?, ?)".into(),
         vec![Value::Text(id.clone()), bytes_to_value(&code), bytes_to_value(&iv)]),
        ("UPDATE credentials SET has_totp = 1 WHERE id = ?".into(), vec![Value::Text(id.clone())]),
    ]).await.unwrap();
    turn_on_old_sync(&db, &dir.0, &server).await.unwrap();
    old.init(&db).await.unwrap();
    old.unlock(&db, "one".into()).await.unwrap();
    let (before, device_before) = dumps(&db).await;
    drop((db, old));

    let show = |what: &str, before: &[String], after: &[String]| {
        let added: Vec<_> = after.iter().filter(|line| !before.contains(line)).collect();
        let removed: Vec<_> = before.iter().filter(|line| !after.contains(line)).collect();
        println!("DIFF {what}: {} rows removed, {} added", removed.len(), added.len());
        for (sign, lines) in [("-", removed), ("+", added)] {
            for line in lines {
                println!("  {sign} {}", line.chars().take(1200).collect::<String>());
            }
        }
    };
    // The new version is installed and starts
    let db = start_synced(&dir.0, &server).await;
    let (after, device_after) = dumps(&db).await;
    show("server, after the update of the schema", &before, &after);
    show("badami.db, after the update of the schema", &device_before, &device_after);
    let mut vault = vault_in(&dir.0, &store, Arc::default());
    vault.allows_upgrade = false;
    let step = |what: &str| {
        let log = std::mem::take(&mut db.faults.lock().unwrap().log);
        println!("STATEMENTS {what}: {}", if log.is_empty() { "none" } else { "" });
        for line in &log {
            println!("  {line}");
        }
        log
    };
    step("opening the database");
    assert!(vault.init(&db).await.unwrap().is_locked);
    assert!(step("start (vault_init)").is_empty());
    vault.unlock(&db, "one".into()).await.unwrap();
    let unlocked = step("unlock (vault_unlock)");
    assert_eq!(unlocked.len(), 1);
    assert!(unlocked[0].contains("[vault_known]"));
    assert_eq!(vault_items::list(&db, &vault).await.unwrap().len(), 2);
    credentials::tests::detail_json(&db, &vault, &id).await;
    credentials::tests::old_values(&db, &vault, &id).await;
    vault.init(&db).await.unwrap();
    assert!(step("list, open an item, vault_init again").is_empty());
    let password = vault_items::password(&db, &vault, &id).await.unwrap().unwrap();
    assert_eq!(*password, "s3cret");
    assert!(vault_items::totp(&db, &vault, &id).await.unwrap().is_some());
    let filled = step("fill from the browser, with a code");
    assert_eq!(filled, ["UPDATE credentials SET last_used_at = ? WHERE id = ?"]);
    vault.lock().await.unwrap();
    assert!(step("lock").is_empty());
    let (end, device_end) = dumps(&db).await;
    show("server, from the first start to the lock", &after, &end);
    show("badami.db, from the first start to the lock", &device_after, &device_end);
    assert_eq!(end.iter().filter(|line| !after.contains(line)).count(), 1);

    // 1.20 goes on with the same database
    let old = vault_1_20::vault_with(key);
    assert!(old.init(&db).await.unwrap().is_locked);
    assert_eq!(old.unlock(&db, "one".into()).await.unwrap().unreadable, 0);

    // badami.db is gone, and the replica is fine
    drop(db);
    for name in ["badami.db", "badami.db-wal", "badami.db-shm"] {
        let _ = std::fs::remove_file(dir.0.join(name));
    }
    let db = reopen_synced(&dir.0, "http://127.0.0.1:1").await;
    let mut vault = vault_in(&dir.0, &store, Arc::default());
    vault.allows_upgrade = false;
    assert!(vault.init(&db).await.unwrap().is_locked);
    vault.unlock(&db, "one".into()).await.unwrap();
    assert_eq!(vault_items::list(&db, &vault).await.unwrap().len(), 2);
    drop((db, vault));
    std::fs::remove_file(dir.0.join("badami.db")).unwrap();
    for name in ["badami.db-wal", "badami.db-shm"] {
        let _ = std::fs::remove_file(dir.0.join(name));
    }
    std::fs::write(dir.0.join("badami.db"), "not a database, and long enough to be read as one".repeat(50)).unwrap();
    let db = reopen_synced(&dir.0, "http://127.0.0.1:1").await;
    let vault = vault_in(&dir.0, &store, Arc::default());
    assert!(vault.init(&db).await.unwrap().is_locked);
    vault.unlock(&db, "one".into()).await.unwrap();
    assert_eq!(vault_items::list(&db, &vault).await.unwrap().len(), 2);
    println!("the replica opens with badami.db missing, and with a broken one");
}

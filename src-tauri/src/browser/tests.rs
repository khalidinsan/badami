//! Browsers against a running link: real host processes, a real socket, and a
//! vault with a fake keychain in memory.

use super::server::{Desktop, Hub, Pairing, Soon, Unlock};
use super::transport::{read_frame, write_frame, Listener};
use super::{host, store};
use crate::commands::db::DbState;
use crate::commands::vault::{tests as vault_tests, VaultState};
use crate::commands::vault_items::{save_login, NewLogin};
use libsql::Value as SqlValue;
use serde_json::{json, Value};
use std::io::{BufRead, Read, Write};
use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::task::JoinHandle;
use zeroize::Zeroizing;

/// A folder for one test. Its path is short, because sockets need that.
pub struct Folder(PathBuf);

impl Folder {
    pub fn new() -> Self {
        let folder = std::env::temp_dir().join(format!("bb{:016x}", rand::random::<u64>()));
        std::fs::create_dir_all(&folder).unwrap();
        Self(folder)
    }
}

impl Deref for Folder {
    type Target = Path;
    fn deref(&self) -> &Path {
        &self.0
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

// ─── Badami without windows ─────────────────────────────────────────

#[derive(Default)]
struct Seen {
    pairing: Option<Pairing>,
    unlock: Option<Unlock>,
    copied: Option<String>,
    opened: Vec<Option<String>>,
}

struct TestDesktop {
    db: Arc<DbState>,
    vault: Arc<VaultState>,
    seen: Arc<Mutex<Seen>>,
    /// Print what the user would see, for a script
    is_loud: bool,
}

impl TestDesktop {
    fn say(&self, event: &str, value: Value) {
        if self.is_loud {
            println!("\n@{}", json!({ "event": event, "value": value }));
        }
    }
}

impl Desktop for TestDesktop {
    fn db(&self) -> &DbState {
        &self.db
    }
    fn vault(&self) -> &VaultState {
        &self.vault
    }
    fn show_pairing(&self, question: Option<&Pairing>) {
        self.seen.lock().unwrap().pairing = question.cloned();
        self.say("pairing", json!(question));
    }
    fn show_unlock(&self, question: Option<&Unlock>) {
        self.seen.lock().unwrap().unlock = question.cloned();
        self.say("unlock", json!(question));
    }
    fn open(&self, item: Option<&str>) {
        self.seen.lock().unwrap().opened.push(item.map(str::to_string));
        self.say("open", json!(item));
    }
    fn copy(&self, value: Zeroizing<String>) -> Result<(), String> {
        self.seen.lock().unwrap().copied = Some(value.to_string());
        self.say("copy", json!(value.len()));
        Ok(())
    }
    fn touch_id_on(&self) -> Soon<'_, bool> {
        Box::pin(async { false })
    }
    fn touch_id_unlock<'a>(&'a self, _reason: &'a str) -> Soon<'a, Result<(), String>> {
        Box::pin(async { Err("off".to_string()) })
    }
    fn status_changed(&self) {}
}

struct Badami {
    folder: PathBuf,
    db: Arc<DbState>,
    vault: Arc<VaultState>,
    seen: Arc<Mutex<Seen>>,
    hub: Arc<Hub>,
    server: Option<JoinHandle<()>>,
}

const MASTER: &str = "master password";

impl Badami {
    async fn start(folder: &Path) -> Self {
        Self::configured(folder, Duration::from_secs(20), false).await
    }

    async fn configured(folder: &Path, question_timeout: Duration, is_loud: bool) -> Self {
        let db = Arc::new(vault_tests::database().await);
        let vault = Arc::new(vault_tests::vault().0);
        vault.init(&db).await.unwrap();
        let seen = Arc::<Mutex<Seen>>::default();
        let desktop = TestDesktop { db: db.clone(), vault: vault.clone(), seen: seen.clone(), is_loud };
        let folder = super::folder(folder);
        let hub = Hub::new(Box::new(desktop), folder.clone());
        let hub = Arc::new(hub.with_question_timeout(question_timeout));
        hub.store().set_enabled(true).unwrap();
        let mut badami = Self { folder, db, vault, seen, hub, server: None };
        badami.serve().await;
        badami
    }

    async fn serve(&mut self) {
        self.server = Some(tokio::spawn(self.hub.clone().serve(self.folder.clone())));
        self.until(|badami| badami.folder.join("browser.sock").exists()).await;
    }

    async fn quit(&mut self) {
        let server = self.server.take().unwrap();
        server.abort();
        let _ = server.await;
        assert!(!self.folder.join("browser.sock").exists());
    }

    async fn until(&self, ready: impl Fn(&Self) -> bool) {
        let start = Instant::now();
        while !ready(self) {
            assert!(start.elapsed() < Duration::from_secs(10), "it never happened");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    async fn add(&self, name: &str, username: &str, password: &str, url: &str) -> String {
        let login = NewLogin {
            id: None,
            name: name.into(),
            username: Some(username.into()),
            password: password.to_string().into(),
            url: Some(url.into()),
        };
        save_login(&self.db, &self.vault, login).await.unwrap()
    }

    /// The code of this secret is known to be right by the TOTP crate's own tests.
    async fn add_totp(&self, id: &str) {
        let (secret, iv) = crate::commands::vault::encrypt_value(
            "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP",
            &self.vault.get_key().unwrap(),
        )
        .unwrap();
        let store = crate::commands::vault::bytes_to_value;
        vault_tests::run(
            &self.db,
            "INSERT INTO credential_totp (id, credential_id, encrypted_secret, iv) \
             VALUES ('t', ?, ?, ?)",
            vec![SqlValue::Text(id.into()), store(&secret), store(&iv)],
        )
        .await;
    }

    async fn set_password_and_lock(&self) {
        self.vault.rekey(&self.db, None, Some(MASTER.into()), None).await.unwrap();
        self.vault.lock().await.unwrap();
    }

    async fn unlock(&self) {
        self.vault.unlock(&self.db, MASTER.into()).await.unwrap();
    }

    fn pairing(&self) -> Option<Pairing> {
        self.seen.lock().unwrap().pairing.clone()
    }

    async fn answer_pairing(&self, accept: bool) -> Pairing {
        self.until(|badami| badami.pairing().is_some()).await;
        let question = self.pairing().unwrap();
        self.hub.answer_pairing(question.id, accept);
        question
    }

    /// A browser that is connected and paired
    async fn paired_browser(&self) -> Browser {
        let mut browser = Browser::start(&self.folder);
        let id = browser.send(json!({ "type": "pair", "browser": "Chrome", "code": "123456" }));
        self.answer_pairing(true).await;
        let answer = browser.answer_to(&id).await;
        browser.token = Some(answer["token"].as_str().expect("a token").to_string());
        browser
    }
}

// ─── A browser ──────────────────────────────────────────────────────

const HOST_READY: &[u8] = b"\0host starts here\0";

/// Not a test: `Browser::start` runs it as a process of its own. The harness
/// prints a line first, so the marker tells where the host's output begins.
#[test]
#[ignore = "started by the other tests"]
fn host_process() {
    if std::env::var_os("BADAMI_BROWSER_FOLDER").is_some() {
        std::io::stdout().write_all(HOST_READY).unwrap();
        host::run();
        std::process::exit(0);
    }
}

struct Browser {
    process: Child,
    input: Option<ChildStdin>,
    messages: mpsc::Receiver<Value>,
    /// Messages that arrived while waiting for another one
    waiting: Vec<Value>,
    next_id: u64,
    token: Option<String>,
}

impl Browser {
    fn start(folder: &Path) -> Self {
        let mut process = Command::new(std::env::current_exe().unwrap())
            .args(["--ignored", "--exact", "--nocapture", "browser::tests::host_process"])
            .env("BADAMI_BROWSER_FOLDER", folder)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut output = std::io::BufReader::new(process.stdout.take().unwrap());
        let (sender, messages) = mpsc::channel();
        std::thread::spawn(move || {
            let mut before = Vec::new();
            while !before.ends_with(HOST_READY) {
                let mut byte = [0];
                output.read_exact(&mut byte).expect("the host started");
                before.push(byte[0]);
            }
            while let Ok(Some(message)) = read_frame(&mut output) {
                let message = serde_json::from_slice(&message).expect("only JSON on stdout");
                if sender.send(message).is_err() {
                    break;
                }
            }
        });
        let input = process.stdin.take();
        Self { process, input, messages, waiting: Vec::new(), next_id: 0, token: None }
    }

    fn input(&mut self) -> &mut ChildStdin {
        self.input.as_mut().unwrap()
    }

    fn send(&mut self, mut message: Value) -> Value {
        self.next_id += 1;
        let id = json!(format!("r{}", self.next_id));
        message["id"] = id.clone();
        if let (Some(token), None) = (&self.token, message.get("token")) {
            message["token"] = json!(token);
        }
        write_frame(self.input(), message.to_string().as_bytes()).unwrap();
        id
    }

    async fn message(&mut self, wanted: impl Fn(&Value) -> bool) -> Value {
        let start = Instant::now();
        loop {
            while let Ok(message) = self.messages.try_recv() {
                self.waiting.push(message);
            }
            if let Some(index) = self.waiting.iter().position(&wanted) {
                return self.waiting.remove(index);
            }
            assert!(start.elapsed() < Duration::from_secs(15), "no answer, only {:?}", self.waiting);
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    async fn answer_to(&mut self, id: &Value) -> Value {
        self.message(|message| message.get("id") == Some(id)).await
    }

    async fn event(&mut self, name: &str) {
        self.message(|message| message["event"] == name).await;
    }

    async fn ask(&mut self, message: Value) -> Value {
        let id = self.send(message);
        self.answer_to(&id).await
    }

    /// The code of the error, or "ok"
    async fn result(&mut self, message: Value) -> String {
        let answer = self.ask(message).await;
        match answer["ok"].as_bool() {
            Some(true) => "ok".to_string(),
            _ => answer["error"]["code"].as_str().unwrap().to_string(),
        }
    }

    async fn ended(&mut self) -> bool {
        for _ in 0..500 {
            if self.process.try_wait().unwrap().is_some() {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        false
    }
}

impl Drop for Browser {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

fn hello() -> Value {
    json!({ "type": "hello", "version": "1", "browser": "Chrome" })
}

// ─── Tests ──────────────────────────────────────────────────────────

#[test]
fn only_a_call_from_a_browser_starts_the_host() {
    assert!(host::is_host_call(Some("chrome-extension://abc/")));
    assert!(host::is_host_call(Some("/a/com.khalid.badami.browser.json")));
    assert!(!host::is_host_call(Some("--hidden")));
    assert!(!host::is_host_call(Some("/a/notes.json")));
    assert!(!host::is_host_call(None));
}

#[tokio::test(flavor = "multi_thread")]
async fn messages_arrive_whole_however_the_pipe_cuts_them() {
    let folder = Folder::new();
    let _badami = Badami::start(&folder).await;
    let mut browser = Browser::start(&super::folder(&folder));

    let mut bytes = Vec::new();
    for id in ["a", "b"] {
        let mut message = hello();
        message["id"] = json!(id);
        // Line breaks between the parts are allowed in JSON
        write_frame(&mut bytes, serde_json::to_string_pretty(&message).unwrap().as_bytes()).unwrap();
    }
    let (joined, last) = bytes.split_at(bytes.len() - 7);
    browser.input().write_all(joined).unwrap();
    assert_eq!(browser.answer_to(&json!("a")).await["paired"], false);
    for byte in last {
        browser.input().write_all(&[*byte]).unwrap();
        browser.input().flush().unwrap();
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert_eq!(browser.answer_to(&json!("b")).await["ok"], true);
}

#[tokio::test(flavor = "multi_thread")]
async fn garbage_is_refused_and_a_huge_length_ends_only_that_host() {
    let folder = Folder::new();
    let badami = Badami::start(&folder).await;
    let mut browser = badami.paired_browser().await;
    for garbage in ["", "{", "[]", "\u{0}\u{1}", "null", "{\"id\":{\"a\":1},\"type\":\"hello\"}"] {
        write_frame(browser.input(), garbage.as_bytes()).unwrap();
        let answer = browser.message(|message| message.get("id") == Some(&Value::Null)).await;
        assert_eq!(answer["error"]["code"], "bad_request", "{garbage:?}");
    }
    write_frame(browser.input(), &[0xff, 0xfe, 0x00]).unwrap();
    browser.message(|message| message.get("id") == Some(&Value::Null)).await;

    let many = "x".repeat(20_000);
    let page = "https://a.com";
    for request in [
        json!({ "type": "shutdown" }),
        json!({ "type": 5 }),
        json!({ "type": "fill", "itemId": "x' OR 1=1", "url": page }),
        json!({ "type": "fill", "itemId": 7, "url": page }),
        json!({ "type": "fill", "itemId": "x" }),
        json!({ "type": "logins", "url": "file:///etc/passwd" }),
        json!({ "type": "logins", "url": "javascript:alert(1)" }),
        json!({ "type": "logins", "url": format!("https://a.com/{many}") }),
        json!({ "type": "search", "query": many }),
        json!({ "type": "save", "url": page, "password": many }),
        json!({ "type": "save", "url": page, "password": "p", "name": "a\nb" }),
        json!({ "type": "save", "url": page }),
        json!({ "type": "copy", "itemId": "x", "field": "notes" }),
        json!({ "type": "generate", "options": { "length": 100000 } }),
        json!({ "type": "pair", "browser": "Chrome", "code": "12345" }),
        json!({ "type": "pair", "browser": "Chrome\u{202e}\n", "code": "123456" }),
    ] {
        assert_eq!(browser.result(request.clone()).await, "bad_request", "{request:.80}");
    }

    let mut other = Browser::start(&badami.folder);
    browser.input().write_all(&u32::MAX.to_ne_bytes()).unwrap();
    assert!(browser.ended().await);
    assert_eq!(other.result(hello()).await, "ok");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_host_ends_with_its_browser_and_leaves_no_question_behind() {
    let folder = Folder::new();
    let badami = Badami::start(&folder).await;
    let mut browser = Browser::start(&badami.folder);
    browser.send(json!({ "type": "pair", "browser": "Chrome", "code": "123456" }));
    badami.until(|badami| badami.pairing().is_some()).await;
    drop(browser.input.take());
    assert!(browser.ended().await);
    badami.until(|badami| badami.pairing().is_none()).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_browser_survives_a_restart_of_badami() {
    let folder = Folder::new();
    let mut early = Browser::start(&super::folder(&folder));
    // Nothing was ever set up here, so the switch counts as off
    assert_eq!(early.result(hello()).await, "denied");

    let mut badami = Badami::start(&folder).await;
    early.event("unlocked").await;
    assert_eq!(early.result(hello()).await, "ok");
    let mut browser = badami.paired_browser().await;
    browser.event("unlocked").await;

    let open = browser.send(json!({ "type": "pair", "browser": "Chrome", "code": "123456" }));
    badami.until(|badami| badami.pairing().is_some()).await;
    badami.quit().await;
    // The open request gets an answer, and so do new ones
    assert_eq!(browser.answer_to(&open).await["error"]["code"], "not_running");
    assert_eq!(browser.result(json!({ "type": "status" })).await, "not_running");

    // What a crash leaves behind
    drop(std::os::unix::net::UnixListener::bind(badami.folder.join("browser.sock")).unwrap());
    badami.serve().await;
    browser.event("unlocked").await;
    assert_eq!(browser.result(json!({ "type": "status" })).await, "ok");

    badami.hub.store().set_enabled(false).unwrap();
    badami.quit().await;
    let answer = browser.ask(json!({ "type": "status" })).await;
    assert_eq!(answer["error"], json!({ "code": "denied", "message": "Turned off in Badami." }));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_second_badami_waits_until_the_first_is_gone() {
    let folder = Folder::new();
    let mut first = Badami::start(&folder).await;
    assert!(Listener::bind(&first.folder).unwrap().is_none());
    let second = Badami::start(&folder).await;
    second.until(|second| second.hub.problem().is_some()).await;
    // It must not have taken the socket of the first one
    let mut browser = first.paired_browser().await;
    assert_eq!(browser.result(json!({ "type": "status" })).await, "ok");

    first.server.take().unwrap().abort();
    second.until(|second| second.hub.problem().is_none()).await;
    assert_eq!(browser.result(hello()).await, "ok");
}

#[tokio::test(flavor = "multi_thread")]
async fn three_browsers_at_once_get_their_own_answers() {
    let folder = Folder::new();
    let badami = Badami::start(&folder).await;
    let mut browsers = Vec::new();
    for _ in 0..3 {
        browsers.push(badami.paired_browser().await);
    }
    let ids: Vec<Vec<Value>> = browsers
        .iter_mut()
        .map(|browser| (0..10).map(|_| browser.send(json!({ "type": "generate" }))).collect())
        .collect();
    for (browser, ids) in browsers.iter_mut().zip(&ids) {
        for id in ids {
            assert_eq!(browser.answer_to(id).await["ok"], true);
        }
        assert!(browser.waiting.iter().all(|message| message.get("id").is_none()));
    }
    assert_eq!(badami.hub.store().paired().len(), 3);

    let first = badami.hub.store().paired()[0].id.clone();
    badami.hub.forget(&first).unwrap();
    browsers[0].event("unpaired").await;
    assert_eq!(browsers[0].result(json!({ "type": "status" })).await, "not_paired");
    assert_eq!(browsers[1].result(json!({ "type": "status" })).await, "ok");
    assert!(browsers[1].waiting.iter().all(|message| message["event"] != "unpaired"));
}

#[tokio::test(flavor = "multi_thread")]
async fn only_a_token_of_a_paired_browser_is_accepted() {
    let folder = Folder::new();
    let badami = Badami::start(&folder).await;
    let mut browser = Browser::start(&badami.folder);
    assert_eq!(browser.result(json!({ "type": "status" })).await, "not_paired");
    assert_eq!(browser.result(json!({ "type": "logins", "url": "https://a.com" })).await, "not_paired");

    let paired = badami.paired_browser().await;
    let token = paired.token.clone().unwrap();
    let file = std::fs::read_to_string(badami.folder.join("browser.json")).unwrap();
    assert!(!file.contains(&token) && file.contains(&store::token_hash(&token)));

    // Another profile with a copied token is that browser, until it is removed
    browser.token = Some(token.clone());
    assert_eq!(browser.result(json!({ "type": "status" })).await, "ok");
    let id = badami.hub.store().paired()[0].id.clone();
    badami.hub.forget(&id).unwrap();
    for _ in 0..10 {
        assert_eq!(browser.result(json!({ "type": "status" })).await, "not_paired");
    }
    assert_eq!(browser.ask(hello()).await["paired"], false);

    // The removed token counted once, so there are four more guesses
    let mut guesser = Browser::start(&badami.folder);
    for guess in 0..4 {
        guesser.token = Some(format!("guess {guess}"));
        assert_eq!(guesser.result(json!({ "type": "status" })).await, "not_paired");
    }
    guesser.token = Some("guess 5".into());
    assert_eq!(guesser.result(json!({ "type": "status" })).await, "denied");
}

#[tokio::test(flavor = "multi_thread")]
async fn guesses_do_not_shut_out_a_paired_browser() {
    let folder = Folder::new();
    let badami = Badami::start(&folder).await;
    let mut paired = badami.paired_browser().await;
    assert_eq!(paired.result(json!({ "type": "status" })).await, "ok");
    let mut guesser = Browser::start(&badami.folder);
    for guess in 0..8 {
        guesser.token = Some(format!("guess {guess}"));
        guesser.result(json!({ "type": "status" })).await;
    }
    assert_eq!(paired.result(json!({ "type": "status" })).await, "ok");
}

#[tokio::test(flavor = "multi_thread")]
async fn pairing_needs_the_user_and_asks_one_at_a_time() {
    let folder = Folder::new();
    let badami = Badami::start(&folder).await;
    let pair = || json!({ "type": "pair", "browser": "Chrome", "code": "042042" });
    let (mut one, mut two) = (Browser::start(&badami.folder), Browser::start(&badami.folder));
    let asked = one.send(pair());
    badami.until(|badami| badami.pairing().is_some()).await;
    assert_eq!(two.result(pair()).await, "denied");

    // An answer to another question does nothing
    let shown = badami.pairing().unwrap();
    badami.hub.answer_pairing(shown.id + 1, true);
    assert!(badami.pairing().is_some());
    assert_eq!((shown.browser.as_str(), shown.code.as_str()), ("Chrome", "042042"));
    badami.answer_pairing(false).await;
    assert_eq!(one.answer_to(&asked).await["error"]["code"], "denied");
    assert!(badami.hub.store().paired().is_empty());
    badami.until(|badami| badami.pairing().is_none()).await;

    // The next question works again
    let asked = two.send(pair());
    badami.answer_pairing(true).await;
    assert_eq!(two.answer_to(&asked).await["ok"], true);
}

#[tokio::test(flavor = "multi_thread")]
async fn questions_time_out() {
    let folder = Folder::new();
    let badami = Badami::configured(&folder, Duration::from_millis(300), false).await;
    let mut browser = Browser::start(&badami.folder);
    let pair = json!({ "type": "pair", "browser": "Chrome", "code": "123456" });
    assert_eq!(browser.result(pair).await, "denied");
    badami.until(|badami| badami.pairing().is_none()).await;
    assert!(badami.hub.store().paired().is_empty());

    let mut browser = badami.paired_browser().await;
    badami.set_password_and_lock().await;
    assert_eq!(browser.result(json!({ "type": "unlock" })).await, "locked");
    badami.until(|badami| badami.seen.lock().unwrap().unlock.is_none()).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_locked_vault_gives_nothing_until_the_user_unlocks_it() {
    let folder = Folder::new();
    let badami = Badami::start(&folder).await;
    let id = badami.add("GitHub", "me", "secret", "https://github.com").await;
    let mut browser = badami.paired_browser().await;
    let page = "https://github.com/login";
    badami.set_password_and_lock().await;
    browser.event("locked").await;

    for request in [
        json!({ "type": "logins", "url": page }),
        json!({ "type": "search", "query": "git" }),
        json!({ "type": "fill", "itemId": id, "url": page }),
        json!({ "type": "totp", "itemId": id, "url": page }),
        json!({ "type": "copy", "itemId": id, "field": "password" }),
        json!({ "type": "checkLogin", "url": page, "username": "me", "password": "secret" }),
        json!({ "type": "save", "url": page, "username": "me", "password": "new" }),
    ] {
        let answer = browser.ask(request.clone()).await;
        assert_eq!(answer["error"]["code"], "locked", "{request}");
        assert!(!answer.to_string().contains("secret"));
    }
    let status = browser.ask(json!({ "type": "status" })).await;
    assert_eq!((&status["ok"], &status["locked"]), (&json!(true), &json!(true)));

    // Closing the lock screen ends the request
    let asked = browser.send(json!({ "type": "unlock", "url": page }));
    let shows = |badami: &Badami| badami.seen.lock().unwrap().unlock.is_some();
    badami.until(shows).await;
    let site = badami.seen.lock().unwrap().unlock.clone().unwrap().site;
    assert_eq!(site.as_deref(), Some("github.com"));
    badami.hub.refuse_unlock();
    assert_eq!(browser.answer_to(&asked).await["error"]["code"], "locked");
    badami.until(|badami| !shows(badami)).await;

    let asked = browser.send(json!({ "type": "unlock" }));
    badami.until(shows).await;
    badami.unlock().await;
    assert_eq!(browser.answer_to(&asked).await["ok"], true);
    browser.event("unlocked").await;
    let filled = browser.ask(json!({ "type": "fill", "itemId": id, "url": page })).await;
    assert_eq!(filled["password"], "secret");
}

#[tokio::test(flavor = "multi_thread")]
async fn secrets_only_go_to_the_site_of_the_item() {
    let folder = Folder::new();
    let badami = Badami::start(&folder).await;
    let mine = badami.add("Page", "me", "secret", "https://me.github.io").await;
    let bank = badami.add("Bank", "me", "secret", "https://mybank.com").await;
    badami.add_totp(&bank).await;
    let mut browser = badami.paired_browser().await;

    for (item, url) in [
        (&mine, "https://evil.github.io/"),
        (&mine, "http://me.github.io/"),
        (&bank, "http://mybank.com/"),
        (&bank, "https://mybank.com.evil.com/"),
        (&bank, "https://mybank.com@evil.com/"),
        (&bank, "https://mybаnk.com/"), // Cyrillic а
        (&bank, "https://evil.com/?https://mybank.com/"),
    ] {
        for kind in ["fill", "totp"] {
            let answer = browser.ask(json!({ "type": kind, "itemId": item, "url": url })).await;
            assert_eq!(answer["error"]["code"], "no_match", "{kind} {url}");
            assert!(!answer.to_string().contains("secret"));
        }
        let logins = browser.ask(json!({ "type": "logins", "url": url })).await;
        assert_eq!(logins["items"], json!([]), "{url}");
        // Nor can another site replace the password
        let save = json!({ "type": "save", "itemId": item, "url": url, "password": "stolen" });
        assert_eq!(browser.result(save).await, "no_match");
    }
    assert_eq!(
        browser.result(json!({ "type": "fill", "itemId": "gone", "url": "https://a.com" })).await,
        "not_found"
    );

    let page = "https://login.mybank.com/a?b#c";
    let logins = browser.ask(json!({ "type": "logins", "url": page })).await;
    assert_eq!(logins["items"].as_array().unwrap().len(), 1);
    assert_eq!(logins["items"][0]["hasTotp"], true);
    assert!(!logins.to_string().contains("secret"));
    let filled = browser.ask(json!({ "type": "fill", "itemId": bank, "url": page })).await;
    assert_eq!((&filled["username"], &filled["password"]), (&json!("me"), &json!("secret")));
    assert_eq!(filled["totp"].as_str().unwrap().len(), 6);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_31st_secret_in_a_minute_is_refused() {
    let folder = Folder::new();
    let badami = Badami::start(&folder).await;
    let id = badami.add("A", "me", "secret", "https://a.com").await;
    let mut browser = badami.paired_browser().await;
    let mut other = badami.paired_browser().await;
    let fill = || json!({ "type": "fill", "itemId": id, "url": "https://a.com" });
    for _ in 0..29 {
        assert_eq!(browser.result(fill()).await, "ok");
    }
    let copy = json!({ "type": "copy", "itemId": id, "field": "password" });
    let answer = other.ask(copy).await;
    assert_eq!(answer["clearsInSeconds"], 30);
    assert!(!answer.to_string().contains("secret"));
    assert_eq!(badami.seen.lock().unwrap().copied.as_deref(), Some("secret"));
    // The limit is for all browsers together
    assert_eq!(browser.result(fill()).await, "denied");
    assert_eq!(other.result(fill()).await, "denied");
    assert_eq!(other.result(json!({ "type": "logins", "url": "https://a.com" })).await, "ok");
}

#[tokio::test(flavor = "multi_thread")]
async fn logins_are_recognized_and_saved() {
    let folder = Folder::new();
    let badami = Badami::start(&folder).await;
    let mut browser = badami.paired_browser().await;
    let page = "https://shop.com/reset?token=abc";
    let check = |username: &str, password: &str| {
        json!({ "type": "checkLogin", "url": page, "username": username, "password": password })
    };
    assert_eq!(browser.ask(check("me@a.com", "one")).await["result"], "new");
    let save = json!({ "type": "save", "name": "", "username": "me@a.com", "password": "one", "url": page });
    let id = browser.ask(save).await["itemId"].clone();
    assert_eq!(browser.ask(check("ME@a.com", "one")).await["result"], "same");
    assert_eq!(browser.ask(check("you@a.com", "one")).await["result"], "new");
    let changed = browser.ask(check("", "two")).await;
    assert_eq!((&changed["result"], &changed["itemId"]), (&json!("changed"), &id));

    let save = json!({
        "type": "save", "itemId": id, "name": "Evil", "username": "", "password": "two", "url": page,
    });
    assert_eq!(browser.ask(save).await["itemId"], id);
    assert_eq!(browser.ask(check("me@a.com", "two")).await["result"], "same");
    let items = browser.ask(json!({ "type": "search", "query": "SHOP" })).await["items"].clone();
    assert_eq!(items.as_array().unwrap().len(), 1);
    assert_eq!(items[0]["name"], "shop.com");
    assert_eq!(items[0]["url"], "https://shop.com");
}

#[tokio::test(flavor = "multi_thread")]
async fn turning_off_the_offer_to_save_stops_the_check_but_not_saving() {
    let folder = Folder::new();
    let badami = Badami::start(&folder).await;
    let mut browser = badami.paired_browser().await;
    let mut stranger = Browser::start(&badami.folder);
    assert_eq!(stranger.ask(hello()).await["offerToSave"], true);
    let login = |kind: &str| {
        json!({ "type": kind, "url": "https://a.com", "username": "me", "password": "secret" })
    };
    assert_eq!(browser.result(login("checkLogin")).await, "ok");

    badami.hub.set_offer_to_save(false).unwrap();
    let pushed = browser.message(|message| message["event"] == "settings").await;
    assert_eq!(pushed["offerToSave"], false);
    assert_eq!(browser.result(login("checkLogin")).await, "denied");
    assert_eq!(browser.ask(json!({ "type": "status" })).await["offerToSave"], false);
    assert_eq!(browser.result(login("save")).await, "ok");
    assert_eq!(stranger.ask(hello()).await["offerToSave"], false);
    assert!(stranger.waiting.iter().all(|message| message["event"] != "settings"));

    badami.set_password_and_lock().await;
    assert_eq!(browser.result(login("checkLogin")).await, "denied");
    badami.hub.set_offer_to_save(true).unwrap();
    let pushed = browser.message(|message| message["event"] == "settings").await;
    assert_eq!(pushed["offerToSave"], true);
    assert_eq!(browser.result(login("checkLogin")).await, "locked");
}

/// Badami for a browser that a script controls. It has no windows: questions are
/// printed as lines that start with `@`, and answers are lines on stdin:
/// `accept`, `refuse`, `lock`, `unlock`, `cancel-unlock`, `forget`, `stop`,
/// `start`, `disable`, `enable`, `offer`, `no-offer`, `password <item id>`, `quit`.
///
/// `BADAMI_TEST_APP=<folder> cargo test --lib browser::tests::app_for_a_script -- --ignored --nocapture`
#[tokio::test(flavor = "multi_thread")]
#[ignore = "runs until it is told to quit"]
async fn app_for_a_script() {
    let Some(folder) = std::env::var_os("BADAMI_TEST_APP") else { return };
    let mut badami = Badami::configured(Path::new(&folder), Duration::from_secs(120), true).await;
    // One item per argument: name, username, password, address, and "totp"
    let items = std::env::var("BADAMI_TEST_ITEMS").unwrap_or_else(|_| "[]".into());
    let items: Vec<Vec<String>> = serde_json::from_str(&items).unwrap();
    for item in &items {
        let id = badami.add(&item[0], &item[1], &item[2], &item[3]).await;
        if item.get(4).is_some() {
            badami.add_totp(&id).await;
        }
        println!("\n@{}", json!({ "event": "item", "value": { "name": item[0], "id": id } }));
    }
    badami.vault.rekey(&badami.db, None, Some(MASTER.into()), None).await.unwrap();
    println!("\n@{}", json!({ "event": "ready", "value": badami.folder }));

    let (sender, mut lines) = tokio::sync::mpsc::channel(8);
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            if sender.blocking_send(line).is_err() {
                break;
            }
        }
    });
    while let Some(line) = lines.recv().await {
        let mut done = json!(null);
        match line.trim() {
            answer @ ("accept" | "refuse") => {
                if let Some(question) = badami.pairing() {
                    badami.hub.answer_pairing(question.id, answer == "accept");
                }
            }
            "lock" => badami.vault.lock().await.unwrap(),
            "unlock" => badami.unlock().await,
            "cancel-unlock" => badami.hub.refuse_unlock(),
            "forget" => {
                // Apart from the loop, which would hold the lock
                let paired = badami.hub.store().paired();
                for browser in paired {
                    badami.hub.forget(&browser.id).unwrap();
                }
            }
            answer @ ("offer" | "no-offer") => {
                badami.hub.set_offer_to_save(answer == "offer").unwrap();
            }
            "stop" => badami.quit().await,
            "start" => badami.serve().await,
            "disable" => {
                badami.hub.store().set_enabled(false).unwrap();
                badami.quit().await;
            }
            "enable" => {
                badami.hub.store().set_enabled(true).unwrap();
                badami.serve().await;
            }
            "status" => {
                done = json!({
                    "connected": badami.hub.connected(), "paired": badami.hub.store().paired(),
                });
            }
            "quit" => break,
            other => {
                if let Some(id) = other.strip_prefix("password ") {
                    let password =
                        crate::commands::vault_items::password(&badami.db, &badami.vault, id).await;
                    done = json!(password.unwrap().map(|password| password.to_string()));
                }
            }
        }
        println!("\n@{}", json!({ "event": "done", "value": done }));
    }
    badami.quit().await;
}

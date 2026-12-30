//! Badami's side of the browser link: connections, pairing, unlocking, limits.

use super::browsers::Browser;
use super::protocol::{self, Fault};
use super::store::{token_hash, PairedBrowser, Store};
use super::transport::{Lines, Listener, Message};
use crate::commands::db::DbState;
use crate::commands::vault::VaultState;
use serde::Serialize;
use std::collections::VecDeque;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt};
use tokio::sync::{broadcast, mpsc, oneshot, Notify};
use tokio::task::JoinSet;
use zeroize::Zeroizing;

const MINUTE: Duration = Duration::from_secs(60);
const WRONG_TOKENS: usize = 5;
const SECRETS: usize = 30;
const CHECKS: usize = 30;
const OPEN_REQUESTS: usize = 16;
/// How long a question waits for the user
const QUESTION_TIMEOUT: Duration = Duration::from_secs(120);
/// How often a second Badami looks if the first one is gone
const RETRY_BIND: Duration = Duration::from_secs(3);
const LOCK_CHECK: Duration = Duration::from_secs(1);

pub type Soon<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// What the link needs from the app around it.
pub trait Desktop: Send + Sync + 'static {
    fn db(&self) -> &DbState;
    fn vault(&self) -> &VaultState;
    /// Show the question, bring it to the front, or take it away
    fn show_pairing(&self, question: Option<&Pairing>);
    fn show_unlock(&self, question: Option<&Unlock>);
    fn open(&self, item: Option<&str>);
    fn copy(&self, value: Zeroizing<String>) -> Result<(), String>;
    fn touch_id_on(&self) -> Soon<'_, bool>;
    fn touch_id_unlock<'a>(&'a self, reason: &'a str) -> Soon<'a, Result<(), String>>;
    /// Something in the Settings section is different
    fn status_changed(&self);
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Pairing {
    pub id: u64,
    pub browser: String,
    pub code: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Unlock {
    pub browser: String,
    /// The site to fill
    pub site: Option<String>,
}

#[derive(Clone)]
enum Event {
    Locked,
    Unlocked,
    Changed,
    /// "Offer to save logins" was switched
    OffersToSave(bool),
    Unpaired(String),
}

/// How often something happened in the last minute
#[derive(Default)]
struct Recent(VecDeque<Instant>);

impl Recent {
    fn count(&mut self) -> usize {
        while self.0.front().is_some_and(|at| at.elapsed() >= MINUTE) {
            self.0.pop_front();
        }
        self.0.len()
    }

    fn allow(&mut self, limit: usize) -> bool {
        let allowed = self.count() < limit;
        if allowed {
            self.0.push_back(Instant::now());
        }
        allowed
    }
}

#[derive(Default)]
struct Limits {
    secrets: Recent,
    checks: Recent,
    /// Hashes of wrong tokens. The same one again is an old browser, not a guess.
    wrong_tokens: VecDeque<(Instant, String)>,
}

pub struct Hub {
    pub desktop: Box<dyn Desktop>,
    store: Mutex<Store>,
    limits: Mutex<Limits>,
    pairing: Mutex<Option<(Pairing, oneshot::Sender<bool>)>>,
    unlocks: Mutex<Vec<(u64, Unlock)>>,
    unlock_refused: Notify,
    touch_id: tokio::sync::Mutex<()>,
    events: broadcast::Sender<Event>,
    was_locked: AtomicBool,
    clients: Mutex<Vec<Arc<Client>>>,
    next_id: AtomicU64,
    /// Why browsers can't connect although the switch is on
    problem: Mutex<Option<String>>,
    question_timeout: Duration,
}

/// Nothing here is left half changed by a panic.
fn hold<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Runs when a question ends in any way: answered, timed out, or the browser is gone.
struct Finally<F: FnMut()>(F);

impl<F: FnMut()> Drop for Finally<F> {
    fn drop(&mut self) {
        (self.0)();
    }
}

impl Hub {
    pub fn new(desktop: Box<dyn Desktop>, folder: PathBuf) -> Self {
        Self {
            desktop,
            store: Mutex::new(Store::open(folder)),
            limits: Mutex::default(),
            pairing: Mutex::default(),
            unlocks: Mutex::default(),
            unlock_refused: Notify::new(),
            touch_id: tokio::sync::Mutex::new(()),
            events: broadcast::channel(16).0,
            was_locked: AtomicBool::new(true),
            clients: Mutex::default(),
            next_id: AtomicU64::new(1),
            problem: Mutex::default(),
            question_timeout: QUESTION_TIMEOUT,
        }
    }

    #[cfg(test)]
    pub fn with_question_timeout(mut self, timeout: Duration) -> Self {
        self.question_timeout = timeout;
        self
    }

    pub fn store(&self) -> MutexGuard<'_, Store> {
        hold(&self.store)
    }

    pub fn offers_to_save(&self) -> bool {
        self.store().offers_to_save()
    }

    /// The extensions stop or start watching for logins at once.
    pub fn set_offer_to_save(&self, on: bool) -> Result<(), String> {
        self.store().set_offer_to_save(on)?;
        let _ = self.events.send(Event::OffersToSave(on));
        Ok(())
    }

    /// The user did something in a browser, which is not the same as a page that
    /// loads. The vault doesn't lock while it is in use.
    pub fn user_acted(&self) {
        self.desktop.vault().note_activity();
    }

    pub fn problem(&self) -> Option<String> {
        hold(&self.problem).clone()
    }

    fn set_problem(&self, problem: Option<String>) {
        let mut present = hold(&self.problem);
        if *present != problem {
            *present = problem;
            drop(present);
            self.desktop.status_changed();
        }
    }

    /// Ids of the browsers with an open connection to their extension
    pub fn connected(&self) -> Vec<&'static str> {
        hold(&self.clients).iter().filter_map(|client| client.browser_id()).collect()
    }

    // ── Lock state ──────────────────────────────────────────────────

    pub async fn is_locked(&self) -> bool {
        let vault = self.desktop.vault();
        // Opens a vault without a master password, if the UI hasn't yet
        vault.get_key().is_err()
            && vault.init(self.desktop.db()).await.map_or(true, |status| status.is_locked)
    }

    /// Tell the browsers when the vault was locked or unlocked.
    pub fn check_lock(&self) -> bool {
        let locked = self.desktop.vault().get_key().is_err();
        let changed = self.was_locked.swap(locked, Ordering::SeqCst) != locked;
        if changed {
            let _ = self.events.send(if locked { Event::Locked } else { Event::Unlocked });
        }
        changed
    }

    pub fn vault_changed(&self) {
        if !self.check_lock() {
            let _ = self.events.send(Event::Changed);
        }
    }

    /// Resolves when the vault is open.
    pub async fn unlock(&self, browser: String, site: Option<String>) -> Result<(), Fault> {
        if !self.is_locked().await {
            return Ok(());
        }
        let still_locked = || Fault::new("locked", "Badami is still locked.");
        let refused = self.unlock_refused.notified();
        tokio::pin!(refused);
        refused.as_mut().enable();
        let question = Unlock { browser, site };

        if self.desktop.touch_id_on().await {
            let _one_at_a_time = self.touch_id.lock().await;
            if !self.is_locked().await {
                return Ok(());
            }
            let reason = match &question.site {
                Some(site) => format!("fill {site} in {}", question.browser),
                None => format!("unlock your vault for {}", question.browser),
            };
            if self.desktop.touch_id_unlock(&reason).await.is_ok() && !self.is_locked().await {
                self.check_lock();
                return Ok(());
            }
        }

        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        hold(&self.unlocks).push((id, question));
        self.show_unlock();
        let _done = Finally(|| {
            hold(&self.unlocks).retain(|(other, _)| *other != id);
            self.show_unlock();
        });
        let opened = async {
            while self.desktop.vault().get_key().is_err() {
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        };
        tokio::select! {
            () = opened => {
                self.check_lock();
                Ok(())
            }
            () = refused => Err(still_locked()),
            () = tokio::time::sleep(self.question_timeout) => Err(still_locked()),
        }
    }

    fn show_unlock(&self) {
        self.desktop.show_unlock(self.unlock_question().as_ref());
    }

    pub fn unlock_question(&self) -> Option<Unlock> {
        hold(&self.unlocks).first().map(|(_, question)| question.clone())
    }

    /// The user closed the lock screen.
    pub fn refuse_unlock(&self) {
        self.unlock_refused.notify_waiters();
    }

    // ── Pairing ─────────────────────────────────────────────────────

    pub async fn pair(
        &self,
        client: &Client,
        name: String,
        code: String,
    ) -> Result<Zeroizing<String>, Fault> {
        let (sender, answer) = oneshot::channel();
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let question = Pairing { id, browser: client.shown_name(&name), code };
        {
            let mut pairing = hold(&self.pairing);
            if pairing.is_some() {
                return Err(Fault::new(
                    "denied",
                    "Badami is already asking about a browser. Answer that first.",
                ));
            }
            *pairing = Some((question.clone(), sender));
        }
        self.desktop.show_pairing(Some(&question));
        let _done = Finally(|| {
            // After an answer, the next browser may already be asking
            hold(&self.pairing).take_if(|(question, _)| question.id == id);
            self.desktop.show_pairing(self.pairing_question().as_ref());
        });
        match tokio::time::timeout(self.question_timeout, answer).await {
            Ok(Ok(true)) => {}
            Ok(_) => return Err(Fault::new("denied", "This was refused in Badami.")),
            Err(_) => {
                return Err(Fault::new("denied", "Nobody answered in Badami. Try again."));
            }
        }
        let browser = client.host().map(|browser| browser.id.to_string());
        let token = self
            .store()
            .pair(question.browser, browser)
            .map_err(|error| Fault::new("failed", error))?;
        self.desktop.status_changed();
        Ok(token)
    }

    pub fn pairing_question(&self) -> Option<Pairing> {
        hold(&self.pairing).as_ref().map(|(question, _)| question.clone())
    }

    /// An answer to an older question does nothing.
    pub fn answer_pairing(&self, id: u64, accept: bool) {
        if let Some((_, sender)) = hold(&self.pairing).take_if(|(question, _)| question.id == id) {
            let _ = sender.send(accept);
        }
    }

    pub fn forget(&self, id: &str) -> Result<(), String> {
        self.store().forget(id)?;
        let _ = self.events.send(Event::Unpaired(id.to_string()));
        Ok(())
    }

    // ── Limits ──────────────────────────────────────────────────────

    fn too_many() -> Fault {
        Fault::new("denied", "Too many requests. Try again in a minute.")
    }

    /// Before every secret that leaves the vault
    pub fn count_secret(&self) -> Result<(), Fault> {
        hold(&self.limits).secrets.allow(SECRETS).then_some(()).ok_or_else(Self::too_many)
    }

    /// `checkLogin` tells whether a password is right.
    pub fn count_check(&self) -> Result<(), Fault> {
        hold(&self.limits).checks.allow(CHECKS).then_some(()).ok_or_else(Self::too_many)
    }

    // ── Connections ─────────────────────────────────────────────────

    /// Answer browsers until this is dropped.
    pub async fn serve(self: Arc<Self>, folder: PathBuf) {
        let _stopped = Finally(|| {
            hold(&self.clients).clear();
            self.set_problem(None);
        });
        loop {
            let problem = match Listener::bind(&folder) {
                Ok(Some(listener)) => {
                    self.set_problem(None);
                    self.accept(listener).await
                }
                Ok(None) => "Another Badami is open and answers your browsers.".to_string(),
                Err(e) => format!("Browsers can't reach Badami: {e}"),
            };
            self.set_problem(Some(problem));
            tokio::time::sleep(RETRY_BIND).await;
        }
    }

    /// Returns why it had to stop.
    async fn accept(self: &Arc<Self>, mut listener: Listener) -> String {
        // Dropping the set ends every connection
        let mut connections = JoinSet::new();
        let mut lock_check = tokio::time::interval(LOCK_CHECK);
        loop {
            tokio::select! {
                stream = listener.accept() => match stream {
                    Ok(stream) => {
                        connections.spawn(connection(self.clone(), stream));
                    }
                    Err(e) => return format!("Browsers can't reach Badami: {e}"),
                },
                // Not every way to lock the vault goes through the UI
                _ = lock_check.tick() => {
                    self.check_lock();
                }
                Some(_) = connections.join_next() => {}
            }
        }
    }
}

/// One browser profile, as far as it is known
#[derive(Default)]
pub struct Client(Mutex<ClientInfo>);

#[derive(Default)]
struct ClientInfo {
    host: Option<&'static Browser>,
    /// From the extension, which can only guess
    name: Option<String>,
    paired: Option<String>,
}

impl Client {
    fn host(&self) -> Option<&'static Browser> {
        hold(&self.0).host
    }

    pub fn set_host(&self, browser: Option<&'static Browser>) {
        hold(&self.0).host = browser;
    }

    pub fn set_name(&self, name: String) {
        hold(&self.0).name = Some(name);
    }

    /// Only after the extension has spoken
    fn browser_id(&self) -> Option<&'static str> {
        let info = hold(&self.0);
        info.name.as_ref()?;
        info.host.map(|browser| browser.id)
    }

    fn shown_name(&self, claimed: &str) -> String {
        self.host().map_or(claimed, |browser| browser.name).to_string()
    }

    fn is_paired_as(&self, id: &str) -> bool {
        hold(&self.0).paired.as_deref() == Some(id)
    }

    /// The paired browser, or `None` for a wrong token. After too many wrong
    /// ones, connections that never had a right one have to wait.
    pub fn authenticate(&self, hub: &Hub, token: &str) -> Result<Option<PairedBrowser>, Fault> {
        let mut limits = hold(&hub.limits);
        limits.wrong_tokens.retain(|(at, _)| at.elapsed() < MINUTE);
        let is_known = hold(&self.0).paired.is_some();
        if !is_known && limits.wrong_tokens.len() >= WRONG_TOKENS {
            return Err(Hub::too_many());
        }
        let browser = hub.store().authenticate(token);
        match &browser {
            Some(browser) => hold(&self.0).paired = Some(browser.id.clone()),
            None => {
                let hash = token_hash(token);
                if !limits.wrong_tokens.iter().any(|(_, known)| *known == hash) {
                    limits.wrong_tokens.push_back((Instant::now(), hash));
                }
            }
        }
        Ok(browser)
    }
}

async fn connection<S>(hub: Arc<Hub>, stream: S)
where
    S: AsyncRead + AsyncWrite + Send + 'static,
{
    let (input, mut output) = tokio::io::split(stream);
    let mut lines = Lines::new(input);
    let (answers, mut outbox) = mpsc::channel::<Message>(OPEN_REQUESTS);
    let mut events = hub.events.subscribe();
    let client = Arc::new(Client::default());
    hold(&hub.clients).push(client.clone());
    let _gone = Finally(|| {
        hold(&hub.clients).retain(|other| !Arc::ptr_eq(other, &client));
        hub.desktop.status_changed();
    });

    let writer = async move {
        while let Some(message) = outbox.recv().await {
            output.write_all(&message).await?;
            output.write_all(b"\n").await?;
            output.flush().await?;
        }
        std::io::Result::Ok(())
    };
    let lock_event = || {
        let locked = hub.desktop.vault().get_key().is_err();
        push(if locked { "locked" } else { "unlocked" })
    };
    let reader = async {
        // Dropping the set gives up on open questions
        let mut requests = JoinSet::new();
        if answers.send(lock_event()).await.is_err() {
            return;
        }
        loop {
            tokio::select! {
                line = lines.next() => {
                    let Ok(Some(line)) = line else { return };
                    if line.is_empty() {
                        continue;
                    }
                    while requests.try_join_next().is_some() {}
                    if requests.len() >= OPEN_REQUESTS {
                        if answers.send(protocol::busy(&line)).await.is_err() {
                            return;
                        }
                        continue;
                    }
                    let (hub, client, answers) = (hub.clone(), client.clone(), answers.clone());
                    let had_name = client.browser_id();
                    requests.spawn(async move {
                        let answer = protocol::answer(&hub, &client, line).await;
                        if client.browser_id() != had_name {
                            hub.desktop.status_changed();
                        }
                        if let Some(answer) = answer {
                            let _ = answers.send(answer).await;
                        }
                    });
                }
                event = events.recv() => {
                    let message = match event {
                        Ok(Event::Locked) => push("locked"),
                        Ok(Event::Unlocked) => push("unlocked"),
                        Ok(Event::Changed) if hold(&client.0).paired.is_some() => push("changed"),
                        Ok(Event::OffersToSave(on)) if hold(&client.0).paired.is_some() => {
                            let event = serde_json::json!({ "event": "settings", "offerToSave": on });
                            event.to_string().into_bytes().into()
                        }
                        Ok(Event::Unpaired(id)) if client.is_paired_as(&id) => {
                            hold(&client.0).paired = None;
                            push("unpaired")
                        }
                        Ok(_) => continue,
                        // Some were missed, and the lock state matters most
                        Err(broadcast::error::RecvError::Lagged(_)) => lock_event(),
                        Err(broadcast::error::RecvError::Closed) => return,
                    };
                    if answers.send(message).await.is_err() {
                        return;
                    }
                }
            }
        }
    };
    tokio::select! {
        _ = writer => {}
        () = reader => {}
    }
}

fn push(event: &str) -> Message {
    serde_json::json!({ "event": event }).to_string().into_bytes().into()
}

//! The link between Badami and its browser extension.
//!
//! The browser starts Badami as a small host without a window (`host`), which
//! passes messages to the running Badami over a socket (`server`). Only paired
//! browsers get answers, and Badami itself decides what a page may have.

mod browsers;
mod host;
mod protocol;
mod server;
mod store;
#[cfg(all(test, unix))]
mod tests;
mod transport;

use crate::app_shell;
use crate::commands::db::DbState;
use crate::commands::vault::VaultState;
use crate::commands::vault_items;
use browsers::{Registration, BROWSERS};
use serde::Serialize;
use server::{Desktop, Hub, Pairing, Soon, Unlock};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use store::PairedBrowser;
use tauri::async_runtime::JoinHandle;
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Emitter, Listener, Manager, State};
use zeroize::Zeroizing;

const HOST_NAME: &str = "com.khalid.badami.browser";

/// The socket, the settings and the extension are here. Apart from the other
/// data, because nobody else may open this folder.
fn folder(app_data: &Path) -> PathBuf {
    app_data.join("browser")
}

/// When a browser started this process: do its work, and return true at the end.
pub fn run_as_host() -> bool {
    let first = std::env::args_os().nth(1);
    let is_host = host::is_host_call(first.as_ref().and_then(|argument| argument.to_str()));
    if is_host {
        host::run();
    }
    is_host
}

struct App(AppHandle);

impl App {
    fn emit(&self, event: &str, payload: impl Serialize + Clone) {
        if let Err(e) = self.0.emit_to("main", event, payload) {
            eprintln!("[browser] couldn't tell the window: {e}");
        }
    }

    fn ask(&self, event: &str, question: Option<impl Serialize + Clone>) {
        if question.is_some() {
            app_shell::show_main_window(&self.0);
        }
        self.emit(event, question);
    }
}

impl Desktop for App {
    fn db(&self) -> &DbState {
        self.0.state::<DbState>().inner()
    }

    fn vault(&self) -> &VaultState {
        self.0.state::<VaultState>().inner()
    }

    fn show_pairing(&self, question: Option<&Pairing>) {
        self.ask("browser-pairing", question);
    }

    fn show_unlock(&self, question: Option<&Unlock>) {
        self.ask("browser-unlock", question);
    }

    fn open(&self, item: Option<&str>) {
        app_shell::show_main_window(&self.0);
        if let Some(id) = item {
            self.emit("navigate", format!("/credentials?selected={id}"));
        }
    }

    fn copy(&self, value: Zeroizing<String>) -> Result<(), String> {
        crate::quick_access::copy_secret(&self.0, value)
    }

    fn touch_id_on(&self) -> Soon<'_, bool> {
        Box::pin(vault_items::touch_id_on(&self.0))
    }

    fn touch_id_unlock<'a>(&'a self, reason: &'a str) -> Soon<'a, Result<(), String>> {
        Box::pin(vault_items::touch_id_unlock(&self.0, reason))
    }

    fn status_changed(&self) {
        self.emit("browser-status-changed", ());
    }
}

pub struct BrowserState {
    hub: Arc<Hub>,
    folder: PathBuf,
    registration: Registration,
    server: Mutex<Option<JoinHandle<()>>>,
}

impl BrowserState {
    fn server(&self) -> MutexGuard<'_, Option<JoinHandle<()>>> {
        self.server.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn run(&self) {
        self.server().get_or_insert_with(|| {
            tauri::async_runtime::spawn(self.hub.clone().serve(self.folder.clone()))
        });
    }

    /// The socket is gone when this returns.
    async fn halt(&self) {
        let running = self.server().take();
        if let Some(running) = running {
            running.abort();
            let _ = running.await;
        }
    }

    fn register(&self, on: bool) -> Result<(), String> {
        if !on {
            return self.registration.update(None);
        }
        let program =
            browsers::host_program().map_err(|e| format!("Badami can't find its own file: {e}"))?;
        self.registration.update(Some(&program))
    }

    fn extension_folder(&self) -> PathBuf {
        self.folder.join("extension")
    }
}

fn bundled_extension(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .resolve("resources/browser-extension", BaseDirectory::Resource)
        .map_err(|e| format!("Badami can't find its extension: {e}"))
}

/// Call once, when the app starts.
pub fn start(app: &AppHandle) -> Result<(), String> {
    let app_data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    let folder = folder(&app_data);
    let hub = Arc::new(Hub::new(Box::new(App(app.clone())), folder.clone()));
    app.manage(BrowserState {
        hub: hub.clone(),
        registration: Registration {
            home,
            #[cfg(windows)]
            folder: folder.clone(),
        },
        folder,
        server: Mutex::new(None),
    });
    app.listen("vault-changed", move |_| hub.vault_changed());

    let state = app.state::<BrowserState>();
    if !state.hub.store().is_enabled() {
        return Ok(());
    }
    state.run();
    // The app can have moved, or was updated
    if let Err(e) = state.register(true) {
        eprintln!("[browser] {e}");
    }
    if state.extension_folder().exists() {
        let copied = bundled_extension(app)
            .and_then(|from| browsers::copy_extension(&from, &state.extension_folder()));
        if let Err(e) = copied {
            eprintln!("[browser] {e}");
        }
    }
    Ok(())
}

pub fn stop(app: &AppHandle) {
    if let Some(state) = app.try_state::<BrowserState>() {
        tauri::async_runtime::block_on(state.halt());
    }
}

#[derive(Serialize)]
pub struct BrowserInfo {
    id: &'static str,
    name: &'static str,
    installed: bool,
    connected: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserStatus {
    enabled: bool,
    offer_to_save: bool,
    /// Why browsers can't connect although it is on
    problem: Option<String>,
    browsers: Vec<BrowserInfo>,
    paired: Vec<PairedBrowser>,
    /// Open questions, for a window that was loaded after they were asked
    pairing: Option<Pairing>,
    unlock: Option<Unlock>,
}

#[tauri::command]
pub fn browser_status(state: State<'_, BrowserState>) -> BrowserStatus {
    let hub = &state.hub;
    let connected = hub.connected();
    let store = hub.store();
    let (enabled, offer_to_save, paired) =
        (store.is_enabled(), store.offers_to_save(), store.paired());
    drop(store);
    let mut problem = hub.problem();
    if enabled {
        // A browser can be installed after the switch was turned on
        problem = problem.or(state.register(true).err());
    }
    BrowserStatus {
        enabled,
        offer_to_save,
        problem,
        browsers: BROWSERS
            .iter()
            .map(|browser| BrowserInfo {
                id: browser.id,
                name: browser.name,
                installed: state.registration.is_installed(browser),
                connected: connected.contains(&browser.id),
            })
            .collect(),
        paired,
        pairing: hub.pairing_question(),
        unlock: hub.unlock_question(),
    }
}

#[tauri::command]
pub async fn browser_set_enabled(on: bool, state: State<'_, BrowserState>) -> Result<(), String> {
    // Saved first: a host that loses its connection looks there for the reason
    state.hub.store().set_enabled(on)?;
    if on {
        state.run();
    } else {
        state.halt().await;
    }
    state.register(on)
}

#[tauri::command]
pub fn browser_set_offer_to_save(on: bool, state: State<'_, BrowserState>) -> Result<(), String> {
    state.hub.set_offer_to_save(on)
}

#[tauri::command]
pub fn browser_forget(id: String, state: State<'_, BrowserState>) -> Result<(), String> {
    state.hub.forget(&id)
}

#[tauri::command]
pub fn browser_answer_pairing(id: u64, accept: bool, state: State<'_, BrowserState>) {
    state.hub.answer_pairing(id, accept);
}

/// The user doesn't want to unlock for a browser now.
#[tauri::command]
pub fn browser_refuse_unlock(state: State<'_, BrowserState>) {
    state.hub.refuse_unlock();
}

/// Copy the extension to a folder that stays, and return it.
#[tauri::command(async)]
pub fn browser_extension_folder(
    app: AppHandle,
    state: State<'_, BrowserState>,
) -> Result<String, String> {
    let folder = state.extension_folder();
    browsers::copy_extension(&bundled_extension(&app)?, &folder)?;
    Ok(folder.to_string_lossy().into_owned())
}

#[tauri::command(async)]
pub fn browser_show_extension_folder(
    app: AppHandle,
    state: State<'_, BrowserState>,
) -> Result<(), String> {
    crate::commands::db::open_folder(Path::new(&browser_extension_folder(app, state)?))
}

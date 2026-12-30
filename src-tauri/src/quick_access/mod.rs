//! Quick Access: a small window over any app that finds a login and types or
//! copies it. The page in it only gets names; secrets stay in Rust.

mod clipboard;
mod rank;
mod shortcut;
mod typing;

#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod platform;
#[cfg(windows)]
#[path = "windows.rs"]
mod platform;
#[cfg(not(any(target_os = "macos", windows)))]
#[path = "linux.rs"]
mod platform;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Listener, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_notification::NotificationExt;
use zeroize::Zeroizing;

use crate::app_shell;
use crate::commands::db::DbState;
use crate::commands::vault::{query, VaultState};
use crate::commands::vault_items::{self, VaultItem};

pub use clipboard::{clear_on_exit, copy_secret};
use platform::FrontApp;
use rank::{Group, Index};
use typing::{Plan, Stop};

pub const WINDOW: &str = "quick-access";
const SIZE: (f64, f64) = (640.0, 440.0);
const RESULTS: usize = 50;
const NO_PERMISSION: &str = "NO_PERMISSION";
/// Letters, signs, and a key that no layout has, for the test in Settings
const SAMPLE: &str = "Aa1 {}@~ ßé 日本 🔑";

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum EnterAction {
    /// Type username, Tab, password
    Fill,
    /// Type the password
    Password,
    CopyPassword,
}

/// In a file of this computer: shortcuts differ per system and must not sync,
/// and the shortcut has to work before any page has opened the database.
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", default)]
struct Settings {
    enabled: bool,
    shortcut: String,
    enter: EnterAction,
}

impl Default for Settings {
    fn default() -> Self {
        Self { enabled: true, shortcut: shortcut::DEFAULTS[0].into(), enter: EnterAction::Fill }
    }
}

#[derive(Default)]
pub struct QuickAccess {
    settings: Mutex<Settings>,
    /// Why the shortcut doesn't work now
    problem: Mutex<Option<String>>,
    /// The app that was in front when the window opened
    target: Mutex<Option<FrontApp>>,
    /// Only while the window is open and the vault is unlocked
    index: Mutex<Option<Index>>,
    /// Why the last typing stopped, for the next time the window opens
    notice: Mutex<Option<String>>,
    visible: AtomicBool,
    typing: AtomicBool,
    /// A question of the system may take the keyboard without closing the window
    held: AtomicBool,
}

fn state(app: &AppHandle) -> State<'_, QuickAccess> {
    app.state()
}

// ─── Settings and shortcut ──────────────────────────────────────────

fn settings_file(app: &AppHandle) -> Result<PathBuf, String> {
    let folder = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(folder.join("quick-access.json"))
}

fn save(app: &AppHandle, settings: Settings) -> Result<(), String> {
    let file = settings_file(app)?;
    let text = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    let written = std::fs::create_dir_all(file.parent().unwrap_or(&file))
        .and_then(|()| std::fs::write(&file, text));
    written.map_err(|e| format!("Couldn't save the setting: {e}"))?;
    *state(app).settings.lock().unwrap() = settings;
    Ok(())
}

/// Called once at startup.
pub fn setup(app: &AppHandle) {
    let stored = settings_file(app)
        .ok()
        .and_then(|file| std::fs::read(file).ok())
        .and_then(|text| serde_json::from_slice::<Settings>(&text).ok())
        .unwrap_or_else(|| {
            let free = shortcut::DEFAULTS.iter().find(|text| !is_system_shortcut(app, text));
            let shortcut = free.unwrap_or(&shortcut::DEFAULTS[0]).to_string();
            Settings { shortcut, ..Settings::default() }
        });
    let enabled = stored.enabled;
    *state(app).settings.lock().unwrap() = stored;
    // Items may have changed, or the vault may be locked now
    let handle = app.clone();
    app.listen_any("vault-changed", move |_| {
        *state(&handle).index.lock().unwrap() = None;
    });
    if enabled {
        turn_on(app);
    }
}

/// Make the window ahead of time, so it opens at once, and listen to the shortcut.
fn turn_on(app: &AppHandle) {
    if let Err(e) = make_window(app) {
        eprintln!("[quick access] couldn't make the window: {e}");
    }
    listen_to_shortcut(app);
}

fn listen_to_shortcut(app: &AppHandle) {
    let wanted = state(app).settings.lock().unwrap().shortcut.clone();
    let result = register(app, &wanted);
    // An update of macOS can bring a new one
    let taken = is_system_shortcut(app, &wanted).then(|| SYSTEM_SHORTCUT.to_string());
    *state(app).problem.lock().unwrap() = result.err().or(taken);
}

const SYSTEM_SHORTCUT: &str = "macOS already uses this shortcut. Choose a different one, or turn \
                               it off in System Settings, Keyboard, Keyboard Shortcuts.";

#[cfg(target_os = "macos")]
fn is_system_shortcut(app: &AppHandle, text: &str) -> bool {
    let Ok(shortcut) = shortcut::parse(text) else { return false };
    let (sender, receiver) = std::sync::mpsc::channel();
    let asked = app.run_on_main_thread(move || {
        let _ = sender.send(platform::is_system_shortcut(&shortcut));
    });
    asked.is_ok() && receiver.recv().unwrap_or(false)
}

/// Windows refuses to register those.
#[cfg(not(target_os = "macos"))]
fn is_system_shortcut(_app: &AppHandle, _text: &str) -> bool {
    false
}

fn register(app: &AppHandle, text: &str) -> Result<(), String> {
    let shortcut = shortcut::parse(text)?;
    if app.global_shortcut().is_registered(shortcut) {
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    if std::env::var_os("WAYLAND_DISPLAY").is_some() {
        return Err("Wayland doesn't let apps listen for shortcuts. Open Quick Access from the \
                    tray icon."
            .to_string());
    }
    app.global_shortcut()
        .on_shortcut(shortcut, |app, _, event| {
            if event.state != ShortcutState::Pressed {
                return;
            }
            if state(app).visible.load(Ordering::SeqCst) {
                hide(app);
            } else {
                show(app);
            }
        })
        .map_err(|_| "Another app already uses this shortcut. Choose a different one.".to_string())
}

fn unregister(app: &AppHandle, text: &str) {
    if let Ok(shortcut) = shortcut::parse(text) {
        if app.global_shortcut().is_registered(shortcut) {
            let _ = app.global_shortcut().unregister(shortcut);
        }
    }
}

// ─── Window ─────────────────────────────────────────────────────────

fn make_window(app: &AppHandle) -> Result<(), String> {
    if app.get_webview_window(WINDOW).is_some() {
        return Ok(());
    }
    let window = WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::App("quick-access.html".into()))
        .title("Quick Access")
        .inner_size(SIZE.0, SIZE.1)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        // It is hidden nearly always, and has to answer at once
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .build()
        .map_err(|e| e.to_string())?;

    let handle = app.clone();
    #[cfg(target_os = "macos")]
    app.run_on_main_thread(move || {
        let on_blur = {
            let handle = handle.clone();
            move || close_on_blur(&handle)
        };
        let prepared = window
            .ns_window()
            .map_err(|e| e.to_string())
            .and_then(|ns_window| platform::prepare(ns_window, on_blur));
        if let Err(e) = prepared {
            eprintln!("[quick access] couldn't make the panel: {e}");
        }
    })
    .map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "macos"))]
    window.on_window_event(move |event| match event {
        tauri::WindowEvent::Focused(false) => close_on_blur(&handle),
        tauri::WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            hide(&handle);
        }
        _ => {}
    });
    Ok(())
}

fn close_on_blur(app: &AppHandle) {
    if !state(app).held.load(Ordering::SeqCst) {
        hide(app);
    }
}

fn show(app: &AppHandle) {
    let handle = app.clone();
    let shown = app.run_on_main_thread(move || {
        let app = &handle;
        let quick = state(app);
        if quick.typing.load(Ordering::SeqCst) || quick.visible.swap(true, Ordering::SeqCst) {
            return;
        }
        quick.held.store(false, Ordering::SeqCst);
        *quick.target.lock().unwrap() = platform::front_app();
        if !show_window(app) {
            quick.visible.store(false, Ordering::SeqCst);
            return;
        }
        let _ = app.emit_to(WINDOW, "quick-access-shown", ());
    });
    if let Err(e) = shown {
        eprintln!("[quick access] couldn't open: {e}");
    }
}

#[cfg(target_os = "macos")]
fn show_window(_app: &AppHandle) -> bool {
    platform::show()
}

#[cfg(not(target_os = "macos"))]
fn show_window(app: &AppHandle) -> bool {
    let Some(window) = app.get_webview_window(WINDOW) else { return false };
    let screen = app
        .cursor_position()
        .ok()
        .and_then(|mouse| app.monitor_from_point(mouse.x, mouse.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    if let Some(screen) = screen {
        let scale = screen.scale_factor();
        let (width, height) = (SIZE.0 * scale, SIZE.1 * scale);
        let area = (screen.position(), screen.size());
        let _ = window.set_position(tauri::PhysicalPosition::new(
            f64::from(area.0.x) + (f64::from(area.1.width) - width) / 2.0,
            f64::from(area.0.y) + ((f64::from(area.1.height) - height) * 0.4).max(0.0),
        ));
    }
    window.show().and_then(|()| window.set_focus()).is_ok()
}

/// Close the window and forget what was in it.
fn hide(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let app = &handle;
        let quick = state(app);
        if !quick.visible.swap(false, Ordering::SeqCst) {
            return;
        }
        quick.held.store(false, Ordering::SeqCst);
        *quick.index.lock().unwrap() = None;
        *quick.target.lock().unwrap() = None;
        let _ = app.emit_to(WINDOW, "quick-access-hidden", ());
        #[cfg(target_os = "macos")]
        platform::hide();
        #[cfg(not(target_os = "macos"))]
        if let Some(window) = app.get_webview_window(WINDOW) {
            let _ = window.hide();
        }
    });
}

/// Open it from the tray menu. When it is off, show where to turn it on.
pub fn open_from_tray(app: &AppHandle) {
    if state(app).settings.lock().unwrap().enabled {
        show(app);
    } else {
        let _ = app_shell::navigate_main_window(app.clone(), "/quick-access".to_string());
    }
}

// ─── Commands of the window ─────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    visible: bool,
    /// The app that was in front
    app: Option<String>,
    typing: &'static str,
    enter: EnterAction,
    password_hint: Option<String>,
    /// Why the last typing stopped
    notice: Option<String>,
}

fn typing_status() -> &'static str {
    if !platform::CAN_TYPE {
        "unsupported"
    } else if platform::has_permission() {
        "ready"
    } else {
        "permission"
    }
}

/// What the page needs each time it opens.
#[tauri::command]
pub async fn quick_access_view(app: AppHandle) -> View {
    let hint = query(
        &app.state::<DbState>(),
        "SELECT password_hint FROM vault_config WHERE id = 'singleton'",
        vec![],
    )
    .await;
    let password_hint = hint.ok().and_then(|mut rows| match rows.pop()?.pop()? {
        libsql::Value::Text(hint) if !hint.is_empty() => Some(hint),
        _ => None,
    });
    let quick = state(&app);
    let target = quick.target.lock().unwrap().as_ref().map(|target| target.name.clone());
    let enter = quick.settings.lock().unwrap().enter;
    let notice = quick.notice.lock().unwrap().take();
    View {
        visible: quick.visible.load(Ordering::SeqCst),
        app: target.filter(|name| !name.is_empty()),
        typing: typing_status(),
        enter,
        password_hint,
        notice,
    }
}

#[derive(Serialize)]
pub struct Hit {
    #[serde(flatten)]
    item: VaultItem,
    group: Group,
}

#[derive(Serialize)]
pub struct Hits {
    items: Vec<Hit>,
    total: usize,
}

/// Rejects with `VAULT_LOCKED` while the vault is locked.
#[tauri::command]
pub async fn quick_access_search(app: AppHandle, query: String) -> Result<Hits, String> {
    let quick = state(&app);
    let unlocked = app.state::<VaultState>().get_key().is_ok();
    if !unlocked || quick.index.lock().unwrap().is_none() {
        *quick.index.lock().unwrap() = None;
        let items = vault_items::list(&app.state::<DbState>(), &app.state::<VaultState>()).await?;
        let index = Index::new(items, quick.target.lock().unwrap().as_ref());
        // Closed in the meantime: nothing may stay behind. `hide` clears it after
        // it has changed `visible`, so this has to look while it holds the lock.
        let mut stored = quick.index.lock().unwrap();
        if !quick.visible.load(Ordering::SeqCst) {
            return Ok(Hits { items: vec![], total: 0 });
        }
        *stored = Some(index);
    }
    let guard = quick.index.lock().unwrap();
    let (found, total) =
        guard.as_ref().map(|index| index.search(&query, RESULTS)).unwrap_or_default();
    let items =
        found.into_iter().map(|(item, group)| Hit { item: item.clone(), group }).collect();
    Ok(Hits { items, total })
}

#[tauri::command]
pub fn quick_access_hide(app: AppHandle) {
    hide(&app);
}

/// Keep the window open while Touch ID asks its question over it.
#[tauri::command]
pub fn quick_access_hold(app: AppHandle, on: bool) -> Result<(), String> {
    let quick = state(&app);
    quick.held.store(on, Ordering::SeqCst);
    if on || !quick.visible.load(Ordering::SeqCst) {
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    return app.run_on_main_thread(platform::take_keyboard).map_err(|e| e.to_string());
    #[cfg(not(target_os = "macos"))]
    return match app.get_webview_window(WINDOW) {
        Some(window) => window.set_focus().map_err(|e| e.to_string()),
        None => Ok(()),
    };
}

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Fill,
    TypePassword,
    CopyUsername,
    CopyPassword,
    CopyCode,
    OpenWebsite,
    OpenItem,
}

/// Do something with an item. An error that comes before the window closes is
/// returned. Later ones are shown as a notification.
#[tauri::command]
pub async fn quick_access_run(app: AppHandle, id: String, action: Action) -> Result<(), String> {
    let quick = state(&app);
    if !quick.visible.load(Ordering::SeqCst) {
        return Err("Quick Access is closed.".to_string());
    }
    let db = app.state::<DbState>();
    let vault = app.state::<VaultState>();
    if matches!(action, Action::Fill | Action::TypePassword) && !platform::has_permission() {
        return Err(NO_PERMISSION.to_string());
    }
    // From the vault, not from the list: it may have been locked or changed
    let items = vault_items::list(&db, &vault).await?;
    let item = items
        .into_iter()
        .find(|item| item.id == id)
        .ok_or("This item was deleted in the meantime.")?;

    let password = || async {
        vault_items::password(&db, &vault, &item.id)
            .await?
            .filter(|password| !password.is_empty())
            .ok_or_else(|| "This item has no password.".to_string())
    };
    match action {
        Action::Fill | Action::TypePassword => {
            let target = quick
                .target
                .lock()
                .unwrap()
                .clone()
                .ok_or("There is no app in front to type into.")?;
            let username = (action == Action::Fill)
                .then(|| item.username.clone().map(Zeroizing::new))
                .flatten();
            let password = match action {
                Action::Fill if !item.has_password => None,
                _ => Some(password().await?),
            };
            let plan = Plan::new(username, password)?;
            type_into(&app, target, plan, true).await
        }
        Action::CopyUsername => {
            let username = item.username.ok_or("This item has no username.")?;
            copy_secret(&app, Zeroizing::new(username))
        }
        Action::CopyPassword => copy_secret(&app, password().await?),
        Action::CopyCode => {
            let code = vault_items::totp(&db, &vault, &item.id)
                .await?
                .ok_or("This item has no one-time code.")?;
            copy_secret(&app, Zeroizing::new(code.code))
        }
        Action::OpenWebsite => {
            let address = item.url.or_else(|| Some(item.urls.first()?.url.clone()));
            let page = web_page(address.as_deref().unwrap_or_default())
                .ok_or("This item has no web address.")?;
            hide(&app);
            open_page(&app, page.as_str())
        }
        Action::OpenItem => {
            hide(&app);
            app_shell::navigate_main_window(app.clone(), format!("/credentials?selected={id}"))
        }
    }
}

/// Only web pages: an item could name a program or a file.
fn web_page(address: &str) -> Option<url::Url> {
    let address = address.trim();
    let page = if address.contains("://") {
        url::Url::parse(address)
    } else {
        url::Url::parse(&format!("https://{address}"))
    };
    page.ok().filter(|page| matches!(page.scheme(), "http" | "https") && page.has_host())
}

fn open_page(app: &AppHandle, page: &str) -> Result<(), String> {
    use tauri_plugin_shell::ShellExt;
    #[allow(deprecated)] // As in the rest of Badami
    app.shell().open(page, None).map_err(|_| "Couldn't open the browser.".to_string())
}

/// Only one text is typed at a time.
struct Busy(AppHandle);

impl Busy {
    fn new(app: &AppHandle) -> Option<Self> {
        (!state(app).typing.swap(true, Ordering::SeqCst)).then(|| Self(app.clone()))
    }
}

impl Drop for Busy {
    fn drop(&mut self) {
        state(&self.0).typing.store(false, Ordering::SeqCst);
    }
}

async fn type_into(
    app: &AppHandle,
    target: FrontApp,
    plan: Plan,
    from_window: bool,
) -> Result<(), String> {
    let busy = Busy::new(app).ok_or("Badami is still typing.")?;
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _busy = busy;
        // Before the window closes: a held Enter must not reach the other app
        platform::wait_for_released_keys().map_err(|stop| stop.text().to_string())?;
        if from_window {
            hide(&app);
        }
        let result =
            platform::Typist::new(&target).and_then(|mut keyboard| plan.run(&mut keyboard));
        match result {
            Err(stop) if from_window => {
                report(&app, stop);
                Ok(())
            }
            result => result.map_err(|stop| stop.text().to_string()),
        }
    })
    .await
    .map_err(|_| "Typing failed.".to_string())?
}

/// The window is closed, and opening it again would take the keyboard away.
fn report(app: &AppHandle, stop: Stop) {
    *state(app).notice.lock().unwrap() = Some(stop.text().to_string());
    let _ = app.notification().builder().title("Quick Access").body(stop.text()).show();
}

// ─── Commands of the main window ────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    enabled: bool,
    shortcut: String,
    enter: EnterAction,
    /// Why the shortcut doesn't work now
    problem: Option<String>,
    typing: &'static str,
    sample: &'static str,
}

#[tauri::command]
pub fn quick_access_status(app: AppHandle) -> Status {
    let quick = state(&app);
    let Settings { enabled, shortcut, enter } = quick.settings.lock().unwrap().clone();
    let problem = quick.problem.lock().unwrap().clone().filter(|_| enabled);
    Status {
        enabled,
        shortcut,
        enter,
        problem,
        typing: typing_status(),
        sample: SAMPLE,
    }
}

/// False when it is turned off.
#[tauri::command]
pub fn quick_access_open(app: AppHandle) -> bool {
    let enabled = state(&app).settings.lock().unwrap().enabled;
    if enabled {
        show(&app);
    }
    enabled
}

#[tauri::command]
pub async fn quick_access_set_enabled(app: AppHandle, on: bool) -> Result<Status, String> {
    let settings = Settings { enabled: on, ..state(&app).settings.lock().unwrap().clone() };
    let shortcut = settings.shortcut.clone();
    save(&app, settings)?;
    if on {
        turn_on(&app);
    } else {
        unregister(&app, &shortcut);
        hide(&app);
    }
    Ok(quick_access_status(app))
}

#[tauri::command]
pub async fn quick_access_set_enter(app: AppHandle, action: EnterAction) -> Result<Status, String> {
    let settings = Settings { enter: action, ..state(&app).settings.lock().unwrap().clone() };
    save(&app, settings)?;
    Ok(quick_access_status(app))
}

/// Rejects with the reason when the shortcut can't be used. The old one stays then.
#[tauri::command]
pub async fn quick_access_set_shortcut(app: AppHandle, shortcut: String) -> Result<Status, String> {
    shortcut::parse(&shortcut)?;
    if is_system_shortcut(&app, &shortcut) {
        return Err(SYSTEM_SHORTCUT.to_string());
    }
    let old = state(&app).settings.lock().unwrap().clone();
    if old.enabled {
        unregister(&app, &old.shortcut);
        if let Err(e) = register(&app, &shortcut) {
            *state(&app).problem.lock().unwrap() = register(&app, &old.shortcut).err();
            return Err(e);
        }
    }
    if let Err(e) = save(&app, Settings { shortcut: shortcut.clone(), ..old.clone() }) {
        if old.enabled {
            unregister(&app, &shortcut);
            let _ = register(&app, &old.shortcut);
        }
        return Err(e);
    }
    *state(&app).problem.lock().unwrap() = None;
    Ok(quick_access_status(app))
}

/// While a new shortcut is recorded, the present one must not open the window.
#[tauri::command]
pub async fn quick_access_pause_shortcut(app: AppHandle, paused: bool) {
    let settings = state(&app).settings.lock().unwrap().clone();
    if paused {
        unregister(&app, &settings.shortcut);
    } else if settings.enabled {
        listen_to_shortcut(&app);
    }
}

/// "ready", "permission", or "unsupported". Asked again while the user is in
/// System Settings: macOS doesn't tell when the permission was given.
#[tauri::command]
pub fn quick_access_typing_status() -> &'static str {
    typing_status()
}

#[tauri::command]
pub async fn quick_access_request_permission() -> Result<(), String> {
    platform::request_permission()
}

/// Type a harmless text into the test field, the same way as a password.
#[tauri::command]
pub async fn quick_access_test(app: AppHandle) -> Result<(), String> {
    if !platform::has_permission() {
        return Err(NO_PERMISSION.to_string());
    }
    let target = platform::front_app()
        .filter(|target| target.is_self)
        .ok_or("Badami has to be in front for the test.")?;
    let plan = Plan::new(None, Some(Zeroizing::new(SAMPLE.to_string())))?;
    type_into(&app, target, plan, false).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_web_pages_are_opened() {
        assert_eq!(web_page("github.com/login").unwrap().as_str(), "https://github.com/login");
        assert_eq!(web_page(" http://nas:8080 ").unwrap().as_str(), "http://nas:8080/");
        for bad in ["", "file:///etc/passwd", "ssh://host", "javascript://x%0aalert(1)"] {
            assert!(web_page(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn settings_of_an_older_version_keep_what_they_have() {
        let settings: Settings = serde_json::from_str(r#"{"enabled":false}"#).unwrap();
        assert!(!settings.enabled);
        assert!(settings.shortcut == shortcut::DEFAULTS[0] && settings.enter == EnterAction::Fill);
    }
}

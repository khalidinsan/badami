//! Main window, tray, and quit behaviour.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use tauri::menu::{Menu, MenuEvent, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

use crate::commands::db::DbState;

const MENU_SHOW: &str = "show";
const MENU_QUICK_ACCESS: &str = "quick-access";
const MENU_QUIT: &str = "quit";

/// How long the webview gets to react to a quit request before it counts as hung.
const QUIT_ACK_TIMEOUT: Duration = Duration::from_secs(3);
/// A sync without a working connection must not keep the app from closing.
const EXIT_SYNC_TIMEOUT: Duration = Duration::from_secs(5);

pub struct ShellState {
    /// Mirrors the `close_to_tray` setting
    close_to_tray: AtomicBool,
    quit: Mutex<QuitRequest>,
}

impl ShellState {
    pub fn new() -> Self {
        Self {
            close_to_tray: AtomicBool::new(true),
            quit: Mutex::new(QuitRequest::default()),
        }
    }
}

#[derive(Default)]
struct QuitRequest {
    attempt: u64,
    acknowledged: bool,
}

impl QuitRequest {
    fn begin(&mut self) -> u64 {
        self.attempt += 1;
        self.acknowledged = false;
        self.attempt
    }

    /// True when `attempt` is still the current request and nobody reacted to it.
    fn is_unanswered(&self, attempt: u64) -> bool {
        self.attempt == attempt && !self.acknowledged
    }
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

/// Show the main window and open a path in it, such as `/tasks?selected=<id>`.
#[tauri::command]
pub fn navigate_main_window(app: AppHandle, path: String) -> Result<(), String> {
    show_main_window(&app);
    app.emit_to("main", "navigate", path)
        .map_err(|e| e.to_string())
}

/// Apply the window settings that Rust acts on. Called at startup and on change.
#[tauri::command]
pub fn set_window_settings(
    app: AppHandle,
    state: tauri::State<'_, ShellState>,
    close_to_tray: bool,
    show_dock_icon: bool,
) -> Result<(), String> {
    state.close_to_tray.store(close_to_tray, Ordering::Relaxed);
    #[cfg(target_os = "macos")]
    {
        let policy = if show_dock_icon {
            tauri::ActivationPolicy::Regular
        } else {
            tauri::ActivationPolicy::Accessory
        };
        app.set_activation_policy(policy)
            .map_err(|e| e.to_string())?;
        // macOS deactivates the app when it leaves the Dock.
        if let Some(win) = app.get_webview_window("main") {
            if win.is_visible().unwrap_or(false) {
                let _ = win.set_focus();
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, show_dock_icon);
    Ok(())
}

/// Ask the main window to save its work and then call `confirm_quit`.
/// Quits without it when the webview does not react.
pub fn request_quit(app: &AppHandle) {
    let attempt = app.state::<ShellState>().quit.lock().unwrap().begin();

    if app.emit_to("main", "app-quit-requested", ()).is_err() {
        app.exit(0);
        return;
    }

    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(QUIT_ACK_TIMEOUT);
        let unanswered = app
            .state::<ShellState>()
            .quit
            .lock()
            .unwrap()
            .is_unanswered(attempt);
        if unanswered {
            app.exit(0);
        }
    });
}

/// The webview is alive and handles the quit request, so the timeout is off.
#[tauri::command]
pub fn acknowledge_quit(state: tauri::State<'_, ShellState>) {
    state.quit.lock().unwrap().acknowledged = true;
}

/// Quit, or restart into an installed update. The webview has saved its work.
#[tauri::command]
pub fn confirm_quit(app: AppHandle, restart: bool) {
    if restart {
        app.request_restart();
    } else {
        app.exit(0);
    }
}

pub fn handle_menu_event(app: &AppHandle, event: MenuEvent) {
    match event.id().as_ref() {
        MENU_SHOW => show_main_window(app),
        MENU_QUICK_ACCESS => crate::quick_access::open_from_tray(app),
        MENU_QUIT => request_quit(app),
        _ => {}
    }
}

/// The default macOS menu, except that Quit goes through `request_quit`. The
/// predefined item ends the process before the webview can save anything.
#[cfg(target_os = "macos")]
pub fn app_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    if let Some(app_submenu) = menu.items()?.first().and_then(|item| item.as_submenu()) {
        if let Some(last) = app_submenu.items()?.len().checked_sub(1) {
            app_submenu.remove_at(last)?;
        }
        app_submenu.append(&MenuItem::with_id(
            app,
            MENU_QUIT,
            "Quit Badami",
            true,
            Some("CmdOrCtrl+Q"),
        )?)?;
    }
    Ok(menu)
}

pub fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, MENU_SHOW, "Show Badami", true, None::<&str>)?;
    let quick_access =
        MenuItem::with_id(app, MENU_QUICK_ACCESS, "Quick Access", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, MENU_QUIT, "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quick_access, &quit])?;

    TrayIconBuilder::new()
        .icon(app.default_window_icon().unwrap().clone())
        .icon_as_template(true)
        .tooltip("Badami")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

/// The main window hides or quits, depending on the setting. Others just close.
pub fn handle_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    let tauri::WindowEvent::CloseRequested { api, .. } = event else {
        return;
    };
    if window.label() != "main" {
        return;
    }
    api.prevent_close();
    let app = window.app_handle();
    if app
        .state::<ShellState>()
        .close_to_tray
        .load(Ordering::Relaxed)
    {
        let _ = window.hide();
    } else {
        request_quit(app);
    }
}

/// Push the last changes before the process ends, unless the user turned it off.
pub fn sync_on_exit(app: &AppHandle) {
    let inner = app.state::<DbState>().inner.clone();
    tauri::async_runtime::block_on(async {
        let sync = async {
            let guard = inner.lock().await;
            let Some(db_inner) = guard.as_ref().filter(|i| i.sync_enabled) else {
                return;
            };
            if sync_on_close_enabled(&db_inner.conn).await {
                if let Err(e) = db_inner.db.sync().await {
                    eprintln!("[exit] sync failed: {e}");
                }
            }
        };
        if tokio::time::timeout(EXIT_SYNC_TIMEOUT, sync).await.is_err() {
            eprintln!("[exit] sync timed out; changes stay in the local replica");
        }
    });
}

async fn sync_on_close_enabled(conn: &libsql::Connection) -> bool {
    let Ok(mut rows) = conn
        .query("SELECT value FROM settings WHERE key = 'sync_on_close'", ())
        .await
    else {
        return true;
    };
    match rows.next().await {
        Ok(Some(row)) => row.get::<String>(0).map_or(true, |v| v != "false"),
        _ => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timeout_only_fires_for_the_unanswered_current_request() {
        let mut quit = QuitRequest::default();
        let first = quit.begin();
        assert!(quit.is_unanswered(first));

        quit.acknowledged = true;
        assert!(!quit.is_unanswered(first));

        // Asking again while the question is open needs a new reaction.
        let second = quit.begin();
        assert!(!quit.is_unanswered(first));
        assert!(quit.is_unanswered(second));
    }
}

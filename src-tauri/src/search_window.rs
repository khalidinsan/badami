//! Quick Search: the search of Badami in a small window over any app.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use crate::panel;

pub const WINDOW: &str = "search";
/// As wide and round as the search inside Badami
const SPEC: panel::Spec = panel::Spec {
    label: WINDOW,
    title: "Quick Search",
    page: "search",
    size: (620.0, 534.0),
    corner_radius: 24.0,
};
const SHORTCUT: &str =
    if cfg!(target_os = "macos") { "Command+Shift+K" } else { "Control+Shift+K" };

#[derive(Default)]
pub struct SearchWindow {
    visible: AtomicBool,
    /// Stays open while it asks for the vault password or Touch ID
    held: AtomicBool,
}

fn state(app: &AppHandle) -> State<'_, SearchWindow> {
    app.state()
}

/// Make the window ahead of time and listen to the shortcut. The main window asks
/// for it once the database is open, and again when its page is loaded again.
#[tauri::command]
pub async fn search_window_start(app: AppHandle) -> Result<(), String> {
    panel::make(&app, &SPEC, close_on_blur)?;
    if app.global_shortcut().is_registered(SHORTCUT) {
        return Ok(());
    }
    app.global_shortcut()
        .on_shortcut(SHORTCUT, |app, _, event| {
            if event.state != ShortcutState::Pressed {
                return;
            }
            if state(app).visible.load(Ordering::SeqCst) {
                hide(app);
            } else {
                show(app);
            }
        })
        .map_err(|e| e.to_string())
}

fn close_on_blur(app: &AppHandle) {
    if !state(app).held.load(Ordering::SeqCst) {
        hide(app);
    }
}

fn show(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let search = state(&handle);
        if search.visible.swap(true, Ordering::SeqCst) {
            return;
        }
        if !panel::show(&handle, WINDOW) {
            search.visible.store(false, Ordering::SeqCst);
            return;
        }
        let _ = handle.emit_to(WINDOW, "search-shown", ());
    });
}

fn hide(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let search = state(&handle);
        if !search.visible.swap(false, Ordering::SeqCst) {
            return;
        }
        search.held.store(false, Ordering::SeqCst);
        panel::hide(&handle, WINDOW);
        let _ = handle.emit_to(WINDOW, "search-hidden", ());
    });
}

#[tauri::command]
pub fn search_window_hide(app: AppHandle) {
    hide(&app);
}

#[tauri::command]
pub fn search_window_hold(app: AppHandle, on: bool) -> Result<(), String> {
    let search = state(&app);
    search.held.store(on, Ordering::SeqCst);
    if on || !search.visible.load(Ordering::SeqCst) {
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    return app.run_on_main_thread(|| panel::take_keyboard(WINDOW)).map_err(|e| e.to_string());
    #[cfg(not(target_os = "macos"))]
    return Ok(());
}

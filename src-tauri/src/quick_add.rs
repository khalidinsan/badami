//! Quick add: a small window over any app that turns a line into a task, a page,
//! or a thing on the Shelf. The page in it does the work.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, DragDropEvent, Emitter, Manager, State, WindowEvent};

use crate::panel;
use crate::quick_access::shortcut;

pub const WINDOW: &str = "quick-add";
const NAME: &str = "Quick add";
const SPEC: panel::Spec = panel::Spec {
    label: WINDOW,
    title: NAME,
    page: "quick-add",
    size: (620.0, 150.0),
    // As high as Quick Search
    room: 534.0,
    corner_radius: 24.0,
};
const DEFAULT_SHORTCUT: &str =
    if cfg!(target_os = "macos") { "Command+Shift+KeyJ" } else { "Control+Shift+KeyJ" };

/// In a file of this computer: shortcuts differ per system and must not sync.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
struct Settings {
    /// Whether the shortcut works. Badami itself can always open the window.
    enabled: bool,
    shortcut: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self { enabled: true, shortcut: DEFAULT_SHORTCUT.into() }
    }
}

/// Files or text that somebody drags, since the window lost the keyboard
#[derive(Default, Clone, Copy, PartialEq)]
enum Drag {
    #[default]
    Elsewhere,
    Over,
    Dropped,
}

#[derive(Default)]
pub struct QuickAdd {
    settings: Mutex<Settings>,
    /// Why the shortcut doesn't work now
    problem: Mutex<Option<String>>,
    visible: AtomicBool,
    /// A dialog may take the keyboard without closing the window
    held: AtomicBool,
    drag: Mutex<Drag>,
    /// Somebody may be dragging something to the window
    waiting: AtomicBool,
}

fn state(app: &AppHandle) -> State<'_, QuickAdd> {
    app.state()
}

// ─── Settings and shortcut ──────────────────────────────────────────

fn settings_file(app: &AppHandle) -> Result<PathBuf, String> {
    let folder = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(folder.join("quick-add.json"))
}

fn read_settings(file: &Path) -> Settings {
    std::fs::read(file)
        .ok()
        .and_then(|text| serde_json::from_slice(&text).ok())
        .unwrap_or_default()
}

fn write_settings(file: &Path, settings: &Settings) -> std::io::Result<()> {
    if let Some(folder) = file.parent() {
        std::fs::create_dir_all(folder)?;
    }
    let temp = file.with_extension("tmp");
    std::fs::write(&temp, serde_json::to_vec_pretty(settings)?)?;
    std::fs::rename(temp, file)
}

fn save(app: &AppHandle, settings: Settings) -> Result<(), String> {
    write_settings(&settings_file(app)?, &settings)
        .map_err(|e| format!("Couldn't save the setting: {e}"))?;
    *state(app).settings.lock().unwrap() = settings;
    Ok(())
}

/// Called once at startup.
pub fn setup(app: &AppHandle) {
    if let Ok(file) = settings_file(app) {
        *state(app).settings.lock().unwrap() = read_settings(&file);
    }
}

fn listen_to_shortcut(app: &AppHandle) {
    let Settings { enabled, shortcut } = state(app).settings.lock().unwrap().clone();
    let problem = if enabled { shortcut::listen(app, NAME, &shortcut, toggle) } else { None };
    *state(app).problem.lock().unwrap() = problem;
}

// ─── Window ─────────────────────────────────────────────────────────

/// Make the window ahead of time and listen to the shortcut. The main window asks
/// for it once the database is open, and again when its page is loaded again.
#[tauri::command]
pub async fn quick_add_start(app: AppHandle) -> Result<(), String> {
    if app.get_webview_window(WINDOW).is_none() {
        panel::make(&app, &SPEC, on_blur)?;
        if let Some(window) = app.get_webview_window(WINDOW) {
            let app = app.clone();
            window.on_window_event(move |event| {
                let WindowEvent::DragDrop(event) = event else { return };
                *state(&app).drag.lock().unwrap() = match event {
                    DragDropEvent::Drop { .. } => Drag::Dropped,
                    DragDropEvent::Leave => Drag::Elsewhere,
                    _ => Drag::Over,
                };
            });
        }
    }
    listen_to_shortcut(&app);
    Ok(())
}

fn toggle(app: &AppHandle) {
    let quick = state(app);
    if !quick.visible.load(Ordering::SeqCst) {
        show(app);
    } else if !quick.held.load(Ordering::SeqCst) {
        hide(app);
    }
}

fn show(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let quick = state(&handle);
        if quick.visible.swap(true, Ordering::SeqCst) {
            panel::take_keyboard(&handle, WINDOW);
            return;
        }
        quick.held.store(false, Ordering::SeqCst);
        if !panel::show(&handle, &SPEC) {
            quick.visible.store(false, Ordering::SeqCst);
            return;
        }
        let _ = handle.emit_to(WINDOW, "quick-add-shown", ());
    });
}

fn hide(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let quick = state(&handle);
        if !quick.visible.swap(false, Ordering::SeqCst) {
            return;
        }
        quick.held.store(false, Ordering::SeqCst);
        panel::hide(&handle, WINDOW);
        let _ = handle.emit_to(WINDOW, "quick-add-hidden", ());
    });
}

/// Another window took the keyboard. A pressed mouse button can be the start of a
/// drag to this window, so that is seen to its end first.
fn on_blur(app: &AppHandle) {
    let quick = state(app);
    if !quick.visible.load(Ordering::SeqCst) || quick.held.load(Ordering::SeqCst) {
        return;
    }
    if !mouse_is_down() {
        hide(app);
        return;
    }
    if quick.waiting.swap(true, Ordering::SeqCst) {
        return;
    }
    *quick.drag.lock().unwrap() = Drag::Elsewhere;
    let app = app.clone();
    std::thread::spawn(move || {
        wait_for_drop(&app);
        state(&app).waiting.store(false, Ordering::SeqCst);
    });
}

fn wait_for_drop(app: &AppHandle) {
    const STEP: Duration = Duration::from_millis(15);
    let quick = state(app);
    while mouse_is_down() {
        if !quick.visible.load(Ordering::SeqCst) {
            return;
        }
        std::thread::sleep(STEP);
    }
    // The news of a drop comes a moment after the button is up
    let released = Instant::now();
    let is_dropped = loop {
        let patience = match *quick.drag.lock().unwrap() {
            Drag::Dropped => break true,
            Drag::Over => 1500,
            Drag::Elsewhere => 150,
        };
        if released.elapsed() > Duration::from_millis(patience) {
            break false;
        }
        std::thread::sleep(STEP);
    };
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let quick = state(&handle);
        if !quick.visible.load(Ordering::SeqCst) || quick.held.load(Ordering::SeqCst) {
            return;
        }
        if is_dropped {
            panel::take_keyboard(&handle, WINDOW);
        } else if !panel::has_keyboard(&handle, WINDOW) {
            hide(&handle);
        }
    });
}

#[cfg(target_os = "macos")]
fn mouse_is_down() -> bool {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceButtonState(state: i32, button: u32) -> bool;
    }
    const SESSION: i32 = 0;
    const LEFT: u32 = 0;
    unsafe { CGEventSourceButtonState(SESSION, LEFT) }
}

#[cfg(windows)]
fn mouse_is_down() -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON,
    };
    // The buttons of the device: they can be swapped in the settings of Windows
    [VK_LBUTTON, VK_RBUTTON].iter().any(|key| unsafe { GetAsyncKeyState(i32::from(*key)) } < 0)
}

/// Wayland doesn't tell, so the window closes there.
#[cfg(not(any(target_os = "macos", windows)))]
fn mouse_is_down() -> bool {
    false
}

#[tauri::command]
pub fn quick_add_show(app: AppHandle) {
    show(&app);
}

#[tauri::command]
pub fn quick_add_hide(app: AppHandle) {
    hide(&app);
}

/// Call it before and after a dialog, such as the one that chooses a file.
#[tauri::command]
pub fn quick_add_hold(app: AppHandle, on: bool) -> Result<(), String> {
    state(&app).held.store(on, Ordering::SeqCst);
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if state(&handle).visible.load(Ordering::SeqCst) {
            panel::hold(&handle, WINDOW, on);
        }
    })
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn quick_add_resize(app: AppHandle, width: f64, height: f64) -> Result<(), String> {
    let handle = app.clone();
    app.run_on_main_thread(move || panel::resize(&handle, &SPEC, (width, height)))
        .map_err(|e| e.to_string())
}

/// The link or text of the last drag. The drop event of Tauri only has files.
#[tauri::command]
pub fn quick_add_dropped_text() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{
            NSPasteboard, NSPasteboardNameDrag, NSPasteboardTypeString, NSPasteboardTypeURL,
        };
        let (name, types) =
            unsafe { (NSPasteboardNameDrag, [NSPasteboardTypeURL, NSPasteboardTypeString]) };
        let dragged = NSPasteboard::pasteboardWithName(name);
        types
            .iter()
            .filter_map(|kind| dragged.stringForType(kind))
            .map(|text| text.to_string())
            .find(|text| !text.trim().is_empty())
    }
    #[cfg(not(target_os = "macos"))]
    None
}

// ─── Commands for Settings ──────────────────────────────────────────

#[derive(Serialize)]
pub struct Status {
    enabled: bool,
    shortcut: String,
    /// Why the shortcut doesn't work now
    problem: Option<String>,
}

#[tauri::command]
pub fn quick_add_status(app: AppHandle) -> Status {
    let quick = state(&app);
    let Settings { enabled, shortcut } = quick.settings.lock().unwrap().clone();
    let problem = quick.problem.lock().unwrap().clone();
    Status { enabled, shortcut, problem }
}

#[tauri::command]
pub async fn quick_add_set_enabled(app: AppHandle, on: bool) -> Result<Status, String> {
    let settings = Settings { enabled: on, ..state(&app).settings.lock().unwrap().clone() };
    let shortcut = settings.shortcut.clone();
    save(&app, settings)?;
    if !on {
        shortcut::unregister(&app, NAME, &shortcut);
        hide(&app);
    }
    listen_to_shortcut(&app);
    Ok(quick_add_status(app))
}

/// Rejects with the reason when the shortcut can't be used. The old one stays then.
#[tauri::command]
pub async fn quick_add_set_shortcut(app: AppHandle, shortcut: String) -> Result<Status, String> {
    shortcut::check(&app, &shortcut)?;
    let old = state(&app).settings.lock().unwrap().clone();
    shortcut::unregister(&app, NAME, &old.shortcut);
    let registered =
        if old.enabled { shortcut::register(&app, NAME, &shortcut, toggle) } else { Ok(()) };
    let changed = registered.and_then(|()| {
        let settings = Settings { shortcut: shortcut.clone(), ..old };
        save(&app, settings).inspect_err(|_| shortcut::unregister(&app, NAME, &shortcut))
    });
    // To the new one, or the old one again
    listen_to_shortcut(&app);
    changed?;
    Ok(quick_add_status(app))
}

/// While a new shortcut is recorded, the present one must not open the window.
#[tauri::command]
pub async fn quick_add_pause_shortcut(app: AppHandle, paused: bool) {
    if paused {
        let shortcut = state(&app).settings.lock().unwrap().shortcut.clone();
        shortcut::unregister(&app, NAME, &shortcut);
    } else {
        listen_to_shortcut(&app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::db::tests::TempDir;

    #[test]
    fn the_default_shortcut_can_be_used() {
        assert!(shortcut::parse(DEFAULT_SHORTCUT).is_ok());
    }

    #[test]
    fn settings_come_back_as_they_were_saved() {
        let dir = TempDir::new();
        let file = dir.0.join("new folder/quick-add.json");
        let settings = Settings { enabled: false, shortcut: "Alt+Space".into() };
        write_settings(&file, &settings).unwrap();
        assert_eq!(read_settings(&file), settings);
        let files = std::fs::read_dir(file.parent().unwrap()).unwrap().count();
        assert_eq!(files, 1);
    }

    #[test]
    fn a_missing_or_broken_file_gives_the_defaults() {
        let dir = TempDir::new();
        let file = dir.0.join("quick-add.json");
        assert_eq!(read_settings(&file), Settings::default());
        for broken in ["", "{\"enabled\":fal", "[]", "{\"enabled\":\"no\"}"] {
            std::fs::write(&file, broken).unwrap();
            assert_eq!(read_settings(&file), Settings::default(), "{broken}");
        }
        std::fs::write(&file, "{\"enabled\":false}").unwrap();
        assert_eq!(read_settings(&file), Settings { enabled: false, ..Settings::default() });
    }
}

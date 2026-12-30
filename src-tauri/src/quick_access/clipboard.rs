//! Copies of secrets: hidden from clipboard managers, and gone after a while.

use std::sync::{mpsc, Mutex};
use std::time::Duration;

use tauri::Emitter;
use zeroize::Zeroizing;

const KEPT_FOR: Duration = Duration::from_secs(30);

/// The copy that is still waiting to be cleared
static LAST_COPY: Mutex<Option<Mark>> = Mutex::new(None);

/// Recognises the clipboard as we left it. A counter where the system has one:
/// reading what the user copied since could show them a permission question.
#[cfg(target_os = "macos")]
type Mark = isize;
#[cfg(windows)]
type Mark = u32;
#[cfg(not(any(target_os = "macos", windows)))]
type Mark = Zeroizing<String>;

#[cfg(target_os = "macos")]
fn mark(_value: &Zeroizing<String>) -> Mark {
    objc2_app_kit::NSPasteboard::generalPasteboard().changeCount()
}
#[cfg(windows)]
fn mark(_value: &Zeroizing<String>) -> Mark {
    unsafe { windows_sys::Win32::System::DataExchange::GetClipboardSequenceNumber() }
}
#[cfg(not(any(target_os = "macos", windows)))]
fn mark(value: &Zeroizing<String>) -> Mark {
    value.clone()
}

fn is_unchanged(mark: &Mark, _clipboard: &mut arboard::Clipboard) -> bool {
    #[cfg(any(target_os = "macos", windows))]
    return *mark == self::mark(&Zeroizing::default());
    #[cfg(not(any(target_os = "macos", windows)))]
    return _clipboard.get_text().is_ok_and(|text| *Zeroizing::new(text) == **mark);
}

fn write(clipboard: &mut arboard::Clipboard, value: &str) -> Result<(), arboard::Error> {
    #[cfg(target_os = "macos")]
    use arboard::SetExtApple;
    #[cfg(target_os = "linux")]
    use arboard::SetExtLinux;
    #[cfg(windows)]
    use arboard::SetExtWindows;

    let set = clipboard.set().exclude_from_history();
    #[cfg(windows)]
    let set = set.exclude_from_cloud().exclude_from_monitoring();
    set.text(value)
}

/// Copy a secret for 30 seconds. A copy that the user makes later is left alone.
pub fn copy_secret(app: &tauri::AppHandle, value: Zeroizing<String>) -> Result<(), String> {
    let app = app.clone();
    let (sender, receiver) = mpsc::channel();
    // One thread for all of it: on Linux the text is gone when `clipboard` is.
    std::thread::spawn(move || {
        let copied = arboard::Clipboard::new()
            .and_then(|mut clipboard| write(&mut clipboard, &value).map(|()| clipboard));
        let mut clipboard = match copied {
            Ok(clipboard) => clipboard,
            Err(e) => {
                let _ = sender.send(Err(format!("The clipboard can't be used: {e}")));
                return;
            }
        };
        let mark = mark(&value);
        drop(value);
        *LAST_COPY.lock().unwrap() = Some(mark.clone());
        let _ = sender.send(Ok(()));

        std::thread::sleep(KEPT_FOR);
        if is_unchanged(&mark, &mut clipboard) && clipboard.clear().is_ok() {
            let _ = app.emit("clipboard-cleared", ());
        }
        let mut last = LAST_COPY.lock().unwrap();
        if last.as_ref() == Some(&mark) {
            *last = None;
        }
    });
    receiver.recv().unwrap_or_else(|_| Err("The clipboard can't be used.".to_string()))
}

/// Badami quits, and with it the wait above.
pub fn clear_on_exit() {
    let Some(mark) = LAST_COPY.lock().unwrap().take() else { return };
    if let Ok(mut clipboard) = arboard::Clipboard::new() {
        if is_unchanged(&mark, &mut clipboard) {
            let _ = clipboard.clear();
        }
    }
}

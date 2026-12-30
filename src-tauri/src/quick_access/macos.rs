//! macOS: the app in front, the permission to type, and typing with keyboard
//! events for one process.

use std::ffi::c_void;
use std::time::{Duration, Instant};

use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::AnyObject;
use objc2::{msg_send, ClassType};
use objc2_app_kit::NSRunningApplication;
use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSString};

use super::typing::{Keyboard, Stop};

pub const CAN_TYPE: bool = true;

#[derive(Clone)]
pub struct FrontApp {
    pub pid: i32,
    pub name: String,
    pub bundle_id: Option<String>,
    /// Badami itself
    pub is_self: bool,
    /// Only needed on Windows
    #[allow(dead_code)]
    pub window: isize,
}

#[repr(C)]
#[derive(Default)]
struct ProcessSerialNumber {
    high: u32,
    low: u32,
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn GetFrontProcess(process: *mut ProcessSerialNumber) -> i16;
    fn GetProcessPID(process: *const ProcessSerialNumber, pid: *mut i32) -> i32;
}

/// Asks the system itself. `NSWorkspace.frontmostApplication` still names the
/// old app for a while after a change, and typing has to stop at once.
fn front_pid() -> Option<i32> {
    let mut process = ProcessSerialNumber::default();
    let mut pid = 0;
    let found = unsafe {
        GetFrontProcess(&mut process) == 0 && GetProcessPID(&process, &mut pid) == 0
    };
    found.then_some(pid)
}

pub fn front_app() -> Option<FrontApp> {
    autoreleasepool(|_| {
        let pid = front_pid()?;
        let app: Option<Retained<NSRunningApplication>> = unsafe {
            msg_send![
                NSRunningApplication::class(),
                runningApplicationWithProcessIdentifier: pid,
            ]
        };
        let app = app?;
        Some(FrontApp {
            pid,
            name: app.localizedName().map(|name| name.to_string()).unwrap_or_default(),
            bundle_id: app.bundleIdentifier().map(|id| id.to_string()),
            is_self: pid == std::process::id() as i32,
            window: 0,
        })
    })
}

// ─── Permission ─────────────────────────────────────────────────────

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    static kAXTrustedCheckOptionPrompt: *const NSString;
    fn AXIsProcessTrusted() -> u8;
    fn AXIsProcessTrustedWithOptions(options: *const c_void) -> u8;
}

pub fn has_permission() -> bool {
    unsafe { AXIsProcessTrusted() != 0 }
}

/// Puts Badami on the list in System Settings, and opens the list.
pub fn request_permission() -> Result<(), String> {
    unsafe {
        let options = NSDictionary::from_slices(
            &[&*kAXTrustedCheckOptionPrompt],
            &[&*NSNumber::new_bool(true)],
        );
        if AXIsProcessTrustedWithOptions(Retained::as_ptr(&options).cast()) != 0 {
            return Ok(());
        }
    }
    let page = "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";
    match std::process::Command::new("/usr/bin/open").arg(page).status() {
        Ok(status) if status.success() => Ok(()),
        _ => Err("Open System Settings, Privacy & Security, Accessibility yourself.".to_string()),
    }
}

// ─── Shortcuts of macOS ─────────────────────────────────────────────

#[link(name = "Carbon", kind = "framework")]
extern "C" {
    fn CopySymbolicHotKeys(list: *mut *mut NSArray<NSDictionary<NSString, AnyObject>>) -> i32;
    fn IsSecureEventInputEnabled() -> u8;
}

/// Whether macOS itself uses this combination, such as Command+Space for
/// Spotlight. It would win. Main thread only.
pub fn is_system_shortcut(shortcut: &tauri_plugin_global_shortcut::Shortcut) -> bool {
    use tauri_plugin_global_shortcut::Modifiers;
    let Some(key) = super::shortcut::mac_key_code(shortcut.key) else { return false };
    let modifiers: u32 = [
        (Modifiers::SUPER, 1 << 8),
        (Modifiers::SHIFT, 1 << 9),
        (Modifiers::ALT, 1 << 11),
        (Modifiers::CONTROL, 1 << 12),
    ]
    .iter()
    .filter(|(modifier, _)| shortcut.mods.contains(*modifier))
    .map(|(_, bit)| bit)
    .sum();

    let mut list = std::ptr::null_mut();
    let list = unsafe {
        if CopySymbolicHotKeys(&mut list) != 0 {
            return false;
        }
        Retained::from_raw(list)
    };
    let number = |entry: &NSDictionary<NSString, AnyObject>, name: &str| {
        let value = entry.objectForKey(&NSString::from_str(name))?;
        Some(value.downcast::<NSNumber>().ok()?.unsignedIntValue())
    };
    // The low byte and the fn bit say nothing about the four modifiers
    const FOUR: u32 = 1 << 8 | 1 << 9 | 1 << 11 | 1 << 12;
    list.is_some_and(|list| {
        list.iter().any(|entry| {
            number(&entry, "kHISymbolicHotKeyEnabled") == Some(1)
                && number(&entry, "kHISymbolicHotKeyCode") == Some(key)
                && number(&entry, "kHISymbolicHotKeyModifiers").map(|m| m & FOUR) == Some(modifiers)
        })
    })
}

// ─── Typing ─────────────────────────────────────────────────────────

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventSourceCreate(state: i32) -> *mut c_void;
    fn CGEventCreateKeyboardEvent(source: *mut c_void, key: u16, down: bool) -> *mut c_void;
    fn CGEventKeyboardSetUnicodeString(event: *mut c_void, length: usize, text: *const u16);
    fn CGEventSetFlags(event: *mut c_void, flags: u64);
    fn CGEventPostToPid(pid: i32, event: *mut c_void);
    fn CGEventSourceKeyState(state: i32, key: u16) -> bool;
    fn CGEventSourceCounterForEventType(state: i32, kind: u32) -> u32;
    fn CGSessionCopyCurrentDictionary() -> *mut NSDictionary<NSString, AnyObject>;
}
#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRelease(object: *const c_void);
}

/// Our events don't mix with the state of the real keyboard
const PRIVATE_STATE: i32 = -1;
/// Only what people press on real devices
const HARDWARE_STATE: i32 = 1;
const CAPS_LOCK: u16 = 57;
const TAB: u16 = 48;

/// Presses of keys, modifiers, and mouse buttons so far
fn presses() -> u32 {
    const KEY_DOWN: u32 = 10;
    const FLAGS_CHANGED: u32 = 12;
    const MOUSE_DOWNS: [u32; 3] = [1, 3, 25];
    [KEY_DOWN, FLAGS_CHANGED]
        .into_iter()
        .chain(MOUSE_DOWNS)
        .map(|kind| unsafe { CGEventSourceCounterForEventType(HARDWARE_STATE, kind) })
        .fold(0, u32::wrapping_add)
}

fn any_key_held() -> bool {
    (0..128)
        .filter(|key| *key != CAPS_LOCK)
        .any(|key| unsafe { CGEventSourceKeyState(HARDWARE_STATE, key) })
}

/// The process whose password field or prompt hides the keyboard from others
fn protecting_process() -> Option<i32> {
    if unsafe { IsSecureEventInputEnabled() } == 0 {
        return None;
    }
    let session = unsafe { Retained::from_raw(CGSessionCopyCurrentDictionary()) }?;
    let pid = session.objectForKey(&NSString::from_str("kCGSSessionSecureInputPID"))?;
    Some(pid.downcast::<NSNumber>().ok()?.intValue())
}

/// Wait until no key is held: the shortcut would mix with the text, and a held
/// Enter would repeat in the other app.
pub fn wait_for_released_keys() -> Result<(), Stop> {
    let start = Instant::now();
    while any_key_held() {
        if start.elapsed() > Duration::from_secs(3) {
            return Err(Stop::KeysHeld);
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    Ok(())
}

/// Types into one app. Its events are addressed to that process, so not even a
/// change between two checks can bring them to another app.
pub struct Typist {
    pid: i32,
    source: *mut c_void,
    presses: u32,
}

impl Typist {
    /// Call after the panel is hidden. Waits until the app is ready for typing.
    pub fn new(app: &FrontApp) -> Result<Self, Stop> {
        // The app gets the keyboard back in its own time
        std::thread::sleep(Duration::from_millis(80));
        if any_key_held() {
            return Err(Stop::KeysHeld);
        }
        let mut typist = Self {
            pid: app.pid,
            source: unsafe { CGEventSourceCreate(PRIVATE_STATE) },
            presses: presses(),
        };
        typist.check()?;
        Ok(typist)
    }

    fn press(&self, key: u16, text: Option<&[u16]>) -> Result<(), Stop> {
        for down in [true, false] {
            unsafe {
                let event = CGEventCreateKeyboardEvent(self.source, key, down);
                if event.is_null() {
                    return Err(Stop::Failed);
                }
                if let Some(text) = text {
                    CGEventKeyboardSetUnicodeString(event, text.len(), text.as_ptr());
                }
                CGEventSetFlags(event, 0);
                CGEventPostToPid(self.pid, event);
                CFRelease(event);
            }
        }
        Ok(())
    }
}

impl Drop for Typist {
    fn drop(&mut self) {
        if !self.source.is_null() {
            unsafe { CFRelease(self.source) };
        }
    }
}

impl Keyboard for Typist {
    fn check(&mut self) -> Result<(), Stop> {
        autoreleasepool(|_| {
            if front_pid() != Some(self.pid) {
                return Err(Stop::AppChanged);
            }
            if presses() != self.presses {
                return Err(Stop::Interrupted);
            }
            match protecting_process() {
                // Our own lock screen may not have let go yet
                Some(pid) if pid != self.pid && pid != std::process::id() as i32 => {
                    Err(Stop::ProtectedInput)
                }
                _ => Ok(()),
            }
        })
    }

    fn character(&mut self, units: &[u16]) -> Result<(), Stop> {
        self.press(0, Some(units))
    }

    fn tab(&mut self) -> Result<(), Stop> {
        self.press(TAB, None)
    }

    fn rest(&mut self, after_tab: bool) {
        // Web pages move the focus a moment after the key
        std::thread::sleep(Duration::from_millis(if after_tab { 120 } else { 4 }));
    }
}

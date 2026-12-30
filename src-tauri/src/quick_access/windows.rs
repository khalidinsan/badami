//! Windows: the window takes the keyboard, and gives it back before typing.

use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::CloseHandle;
use windows_sys::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP,
    KEYEVENTF_UNICODE, VK_PACKET, VK_TAB,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowThreadProcessId, SetForegroundWindow,
};

use super::typing::{Keyboard, Stop};

pub const CAN_TYPE: bool = true;

#[derive(Clone)]
pub struct FrontApp {
    #[allow(dead_code)]
    pub pid: i32,
    pub name: String,
    /// Only macOS has them
    pub bundle_id: Option<String>,
    /// Badami itself
    pub is_self: bool,
    pub window: isize,
}

pub fn front_app() -> Option<FrontApp> {
    unsafe {
        let window = GetForegroundWindow();
        if window.is_null() {
            return None;
        }
        let mut pid = 0;
        GetWindowThreadProcessId(window, &mut pid);
        Some(FrontApp {
            pid: pid as i32,
            name: program_name(pid).unwrap_or_default(),
            bundle_id: None,
            is_self: pid == std::process::id(),
            window: window as isize,
        })
    }
}

/// "Slack" for C:\...\slack.exe
fn program_name(pid: u32) -> Option<String> {
    let mut path = [0u16; 1024];
    let mut length = path.len() as u32;
    let found = unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let found = QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut length);
        CloseHandle(process);
        found
    };
    if found == 0 {
        return None;
    }
    let path = String::from_utf16_lossy(&path[..length as usize]);
    let file = path.rsplit('\\').next()?;
    let name = file.rsplit_once('.').map_or(file, |(name, _)| name);
    let mut letters = name.chars();
    Some(letters.next()?.to_uppercase().chain(letters).collect())
}

pub fn has_permission() -> bool {
    true
}

pub fn request_permission() -> Result<(), String> {
    Ok(())
}

/// Keys and mouse buttons that are down. Characters we send count as VK_PACKET.
fn any_key_held() -> bool {
    (1..255)
        .filter(|key| *key != VK_PACKET as i32)
        .any(|key| unsafe { GetAsyncKeyState(key) } < 0)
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

pub struct Typist {
    window: isize,
}

impl Typist {
    /// Call after the window is hidden. Brings the app back to the front.
    pub fn new(app: &FrontApp) -> Result<Self, Stop> {
        let start = Instant::now();
        while unsafe { GetForegroundWindow() } as isize != app.window {
            if start.elapsed() > Duration::from_millis(800) {
                return Err(Stop::AppChanged);
            }
            unsafe { SetForegroundWindow(app.window as _) };
            std::thread::sleep(Duration::from_millis(20));
        }
        std::thread::sleep(Duration::from_millis(80));
        let mut typist = Self { window: app.window };
        typist.check()?;
        Ok(typist)
    }

    fn send(&self, keys: &[KEYBDINPUT]) -> Result<(), Stop> {
        let inputs: Vec<INPUT> = keys
            .iter()
            .map(|key| INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: *key } })
            .collect();
        // All at once, so nothing gets in between the parts of one character
        let sent = unsafe {
            SendInput(inputs.len() as u32, inputs.as_ptr(), size_of::<INPUT>() as i32)
        };
        if sent as usize == inputs.len() { Ok(()) } else { Err(Stop::Failed) }
    }
}

fn key(code: u16, unit: u16, flags: u32) -> KEYBDINPUT {
    KEYBDINPUT { wVk: code, wScan: unit, dwFlags: flags, time: 0, dwExtraInfo: 0 }
}

impl Keyboard for Typist {
    fn check(&mut self) -> Result<(), Stop> {
        if unsafe { GetForegroundWindow() } as isize != self.window {
            Err(Stop::AppChanged)
        } else if any_key_held() {
            Err(Stop::Interrupted)
        } else {
            Ok(())
        }
    }

    fn character(&mut self, units: &[u16]) -> Result<(), Stop> {
        let down = units.iter().map(|unit| key(0, *unit, KEYEVENTF_UNICODE));
        let up = units.iter().map(|unit| key(0, *unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
        self.send(&down.chain(up).collect::<Vec<_>>())
    }

    fn tab(&mut self) -> Result<(), Stop> {
        self.send(&[key(VK_TAB, 0, 0), key(VK_TAB, 0, KEYEVENTF_KEYUP)])
    }

    fn rest(&mut self, after_tab: bool) {
        // Web pages move the focus a moment after the key
        std::thread::sleep(Duration::from_millis(if after_tab { 120 } else { 4 }));
    }
}

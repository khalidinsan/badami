//! Which key combinations can open Quick Access.

use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut};

/// The first one that the system doesn't use itself: macOS 27 has something of
/// its own on Command+Shift+Space.
pub const DEFAULTS: &[&str] = if cfg!(target_os = "macos") {
    &["Command+Shift+Space", "Control+Shift+Space", "Alt+Shift+Space"]
} else {
    &["Control+Shift+Space"]
};
/// Opens Quick Search, see `__root.tsx`
const QUICK_SEARCH: &str =
    if cfg!(target_os = "macos") { "Command+Shift+KeyK" } else { "Control+Shift+KeyK" };

/// Read a combination such as `Command+Shift+Space`. The error says why it
/// can't be used.
pub fn parse(text: &str) -> Result<Shortcut, String> {
    let shortcut: Shortcut = text
        .parse()
        .map_err(|_| "This key can't be used in a shortcut. Try another one.".to_string())?;
    let function_key = matches!(
        shortcut.key,
        Code::F1 | Code::F2 | Code::F3 | Code::F4 | Code::F5 | Code::F6 | Code::F7 | Code::F8
            | Code::F9 | Code::F10 | Code::F11 | Code::F12 | Code::F13 | Code::F14 | Code::F15
            | Code::F16 | Code::F17 | Code::F18 | Code::F19 | Code::F20
    );
    let main = shortcut.mods.difference(Modifiers::SHIFT);
    if main.is_empty() && !function_key {
        return Err(if cfg!(target_os = "macos") {
            "Add Command, Control, or Option to the shortcut.".to_string()
        } else {
            "Add Ctrl, Alt, or the Windows key to the shortcut.".to_string()
        });
    }
    if matches!(shortcut.key, Code::Escape | Code::Enter | Code::NumpadEnter | Code::Tab) {
        return Err("Escape, Enter, and Tab can't be used in a shortcut.".to_string());
    }
    let one_modifier = shortcut.mods.bits().count_ones() == 1;
    if one_modifier && !function_key && shortcut.key != Code::Space {
        // Command+C, Option+5
        return Err("Other apps need this one. Add a second key such as Shift.".to_string());
    }
    if QUICK_SEARCH.parse::<Shortcut>().is_ok_and(|taken| taken == shortcut) {
        return Err("This shortcut already opens Quick Search in Badami.".to_string());
    }
    Ok(shortcut)
}

/// The macOS key code, for the keys that macOS uses in its own shortcuts.
#[cfg(target_os = "macos")]
pub fn mac_key_code(key: Code) -> Option<u32> {
    Some(match key {
        Code::Space => 49,
        Code::Digit1 => 18,
        Code::Digit2 => 19,
        Code::Digit3 => 20,
        Code::Digit4 => 21,
        Code::Digit5 => 23,
        Code::Digit6 => 22,
        Code::KeyD => 2,
        Code::KeyF => 3,
        Code::KeyM => 46,
        Code::KeyN => 45,
        Code::KeyQ => 12,
        Code::Slash => 44,
        Code::Backquote => 50,
        Code::ArrowLeft => 123,
        Code::ArrowRight => 124,
        Code::ArrowDown => 125,
        Code::ArrowUp => 126,
        Code::F1 => 122,
        Code::F2 => 120,
        Code::F3 => 99,
        Code::F4 => 118,
        Code::F5 => 96,
        Code::F6 => 97,
        Code::F7 => 98,
        Code::F8 => 100,
        Code::F9 => 101,
        Code::F10 => 109,
        Code::F11 => 103,
        Code::F12 => 111,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_default_and_common_choices_work() {
        for text in DEFAULTS.iter().chain(&["Control+Alt+KeyP", "Alt+Space", "F13", "Shift+F5"]) {
            assert!(parse(text).is_ok(), "{text}");
        }
        let cmd_backslash = parse("Command+Shift+Backslash").unwrap();
        assert_eq!(cmd_backslash.mods, Modifiers::SUPER | Modifiers::SHIFT);
        assert_eq!(cmd_backslash.key, Code::Backslash);
    }

    #[test]
    fn combinations_that_break_other_things_are_refused() {
        for text in [
            "",
            "Command",
            "Command+",
            "Space",
            "Shift+KeyA",
            "Command+KeyC",
            "Alt+Digit5",
            "Command+Shift+Enter",
            "Control+Shift+Escape",
            "Command+Shift+NotAKey",
            "KeyA+Command",
            QUICK_SEARCH,
        ] {
            assert!(parse(text).is_err(), "{text}");
        }
        assert!(parse(QUICK_SEARCH).unwrap_err().contains("Quick Search"));
    }
}

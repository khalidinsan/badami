//! What is typed into another app, and when that has to stop.

use zeroize::Zeroizing;

/// Why nothing, or not everything, was typed. The texts are shown to the user.
#[derive(Debug, PartialEq, Clone, Copy)]
#[cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]
pub enum Stop {
    AppChanged,
    Interrupted,
    KeysHeld,
    ProtectedInput,
    Failed,
}

impl Stop {
    pub fn text(self) -> &'static str {
        match self {
            Stop::AppChanged => "Typing stopped because another app came to the front.",
            Stop::Interrupted => "Typing stopped because you pressed a key or clicked.",
            Stop::KeysHeld => "A key is still held down. Let go of all keys and try again.",
            Stop::ProtectedInput => {
                "Another app is protecting the keyboard, often because of an open password \
                 prompt. Close it, or copy the password instead."
            }
            Stop::Failed => "Your computer didn't accept the typed text. Copy the password instead.",
        }
    }
}

/// One keyboard of the operating system.
pub trait Keyboard {
    /// Whether the next key still goes where the user wants it
    fn check(&mut self) -> Result<(), Stop>;
    /// One character, as UTF-16. It must not depend on the keyboard layout.
    fn character(&mut self, units: &[u16]) -> Result<(), Stop>;
    fn tab(&mut self) -> Result<(), Stop>;
    /// Apps lose keys that come faster than people can press them
    fn rest(&mut self, after_tab: bool);
}

enum Step {
    Text(Zeroizing<String>),
    Tab,
}

pub struct Plan(Vec<Step>);

impl Plan {
    /// Username, Tab, password, or only the ones there are. Never Enter.
    pub fn new(
        username: Option<Zeroizing<String>>,
        password: Option<Zeroizing<String>>,
    ) -> Result<Self, String> {
        let mut steps = Vec::new();
        for (name, text) in [("username", username), ("password", password)] {
            let Some(text) = text.filter(|text| !text.is_empty()) else { continue };
            // A line break would send the form, and a tab would leave the field
            if text.chars().any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}')) {
                return Err(format!(
                    "The {name} has a line break or another character that can't be typed. \
                     Copy it instead."
                ));
            }
            if !steps.is_empty() {
                steps.push(Step::Tab);
            }
            steps.push(Step::Text(text));
        }
        if steps.is_empty() {
            return Err("This item has nothing to type.".to_string());
        }
        Ok(Self(steps))
    }

    /// Type one character at a time: some apps only read the first of an event.
    pub fn run(&self, keyboard: &mut impl Keyboard) -> Result<(), Stop> {
        for step in &self.0 {
            match step {
                Step::Tab => {
                    keyboard.check()?;
                    keyboard.tab()?;
                    keyboard.rest(true);
                }
                Step::Text(text) => {
                    for character in text.chars() {
                        keyboard.check()?;
                        let mut units = Zeroizing::new([0u16; 2]);
                        keyboard.character(character.encode_utf16(&mut *units))?;
                        keyboard.rest(false);
                    }
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct FakeKeyboard {
        typed: Vec<Vec<u16>>,
        stop_after: Option<usize>,
    }

    const TAB: u16 = 9;

    impl Keyboard for FakeKeyboard {
        fn check(&mut self) -> Result<(), Stop> {
            match self.stop_after {
                Some(count) if self.typed.len() >= count => Err(Stop::AppChanged),
                _ => Ok(()),
            }
        }
        fn character(&mut self, units: &[u16]) -> Result<(), Stop> {
            self.typed.push(units.to_vec());
            Ok(())
        }
        fn tab(&mut self) -> Result<(), Stop> {
            self.typed.push(vec![TAB]);
            Ok(())
        }
        fn rest(&mut self, _after_tab: bool) {}
    }

    fn secret(text: &str) -> Option<Zeroizing<String>> {
        Some(Zeroizing::new(text.to_string()))
    }

    fn typed(plan: &Plan) -> String {
        let mut keyboard = FakeKeyboard::default();
        plan.run(&mut keyboard).unwrap();
        String::from_utf16(&keyboard.typed.concat()).unwrap()
    }

    #[test]
    fn username_tab_password_and_no_enter() {
        assert_eq!(typed(&Plan::new(secret("me"), secret("p w")).unwrap()), "me\tp w");
        // The cursor is already in the password field then
        assert_eq!(typed(&Plan::new(None, secret("pw")).unwrap()), "pw");
        assert_eq!(typed(&Plan::new(secret(""), secret("pw")).unwrap()), "pw");
        assert_eq!(typed(&Plan::new(secret("me"), None).unwrap()), "me");
        assert!(Plan::new(None, secret("")).is_err());
    }

    #[test]
    fn characters_outside_ascii_arrive_whole() {
        let password = "aß€日e\u{301}🔑👩‍💻{}~\\\"";
        let plan = Plan::new(None, secret(password)).unwrap();
        assert_eq!(typed(&plan), password);
        let mut keyboard = FakeKeyboard::default();
        plan.run(&mut keyboard).unwrap();
        // No event carries half of a surrogate pair
        assert!(keyboard.typed.iter().all(|units| String::from_utf16(units).is_ok()));
        assert_eq!(keyboard.typed.len(), password.chars().count());
    }

    #[test]
    fn long_passwords_are_complete() {
        let password = "xY9🔑".repeat(500);
        assert_eq!(typed(&Plan::new(None, secret(&password)).unwrap()), password);
    }

    #[test]
    fn text_that_would_press_keys_is_refused_without_naming_it() {
        for bad in ["hunter2\n", "hunter\r2", "hunter\t2", "hunter\u{1b}2", "hunter\u{2028}2"] {
            let error = Plan::new(secret("me"), secret(bad)).err().unwrap();
            assert!(error.starts_with("The password has a line break"), "{error}");
            assert!(!error.contains("hunter"));
            assert!(Plan::new(secret(bad), secret("pw")).is_err());
        }
    }

    #[test]
    fn nothing_more_is_typed_after_the_app_changed() {
        let plan = Plan::new(secret("me"), secret("password")).unwrap();
        let mut keyboard = FakeKeyboard { stop_after: Some(4), ..Default::default() };
        assert_eq!(plan.run(&mut keyboard), Err(Stop::AppChanged));
        assert_eq!(String::from_utf16(&keyboard.typed.concat()).unwrap(), "me\tp");
    }
}

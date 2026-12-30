//! The browsers Badami knows, and the files that tell them how to start it.

use super::HOST_NAME;
use serde_json::json;
use std::io;
use std::path::{Path, PathBuf};

const CHROMIUM_EXTENSION: &str = "chrome-extension://igmmgjjflcpbpalnfibdpncchgejhgkc/";
const FIREFOX_EXTENSION: &str = "browser@badami.app";
/// Only on Windows, where both kinds are in our own folder
pub const FIREFOX_MANIFEST: &str = "com.khalid.badami.browser.firefox.json";

#[derive(Clone, Copy, PartialEq)]
enum Family {
    Chromium,
    Firefox,
}

pub struct Browser {
    pub id: &'static str,
    /// Also the name of the app on macOS
    pub name: &'static str,
    family: Family,
    /// Made when the browser runs for the first time. In the home folder.
    marker: &'static str,
    /// Where it looks for hosts: folders in the home folder, or registry keys
    /// of the user on Windows.
    hosts: &'static [&'static str],
}

const fn chromium(
    id: &'static str,
    name: &'static str,
    marker: &'static str,
    hosts: &'static [&'static str],
) -> Browser {
    Browser { id, name, family: Family::Chromium, marker, hosts }
}

#[cfg(target_os = "macos")]
pub const BROWSERS: &[Browser] = &[
    chromium(
        "chrome",
        "Google Chrome",
        "Library/Application Support/Google/Chrome/Local State",
        &["Library/Application Support/Google/Chrome/NativeMessagingHosts"],
    ),
    chromium(
        "edge",
        "Microsoft Edge",
        "Library/Application Support/Microsoft Edge/Local State",
        &["Library/Application Support/Microsoft Edge/NativeMessagingHosts"],
    ),
    chromium(
        "brave",
        "Brave Browser",
        "Library/Application Support/BraveSoftware/Brave-Browser/Local State",
        &["Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts"],
    ),
    chromium(
        "arc",
        "Arc",
        "Library/Application Support/Arc/User Data/Local State",
        &["Library/Application Support/Arc/User Data/NativeMessagingHosts"],
    ),
    chromium(
        "vivaldi",
        "Vivaldi",
        "Library/Application Support/Vivaldi/Local State",
        &["Library/Application Support/Vivaldi/NativeMessagingHosts"],
    ),
    chromium(
        "chromium",
        "Chromium",
        "Library/Application Support/Chromium/Local State",
        &["Library/Application Support/Chromium/NativeMessagingHosts"],
    ),
    // Opera documents Chrome's folder, Chromium's code uses the profile folder
    chromium(
        "opera",
        "Opera",
        "Library/Application Support/com.operasoftware.Opera/Local State",
        &[
            "Library/Application Support/com.operasoftware.Opera/NativeMessagingHosts",
            "Library/Application Support/Google/Chrome/NativeMessagingHosts",
        ],
    ),
    Browser {
        id: "firefox",
        name: "Firefox",
        family: Family::Firefox,
        marker: "Library/Application Support/Firefox/profiles.ini",
        hosts: &["Library/Application Support/Mozilla/NativeMessagingHosts"],
    },
];

#[cfg(all(unix, not(target_os = "macos")))]
pub const BROWSERS: &[Browser] = &[
    chromium(
        "chrome",
        "Google Chrome",
        ".config/google-chrome/Local State",
        &[".config/google-chrome/NativeMessagingHosts"],
    ),
    chromium(
        "edge",
        "Microsoft Edge",
        ".config/microsoft-edge/Local State",
        &[".config/microsoft-edge/NativeMessagingHosts"],
    ),
    chromium(
        "brave",
        "Brave Browser",
        ".config/BraveSoftware/Brave-Browser/Local State",
        &[".config/BraveSoftware/Brave-Browser/NativeMessagingHosts"],
    ),
    chromium(
        "vivaldi",
        "Vivaldi",
        ".config/vivaldi/Local State",
        &[".config/vivaldi/NativeMessagingHosts"],
    ),
    chromium(
        "chromium",
        "Chromium",
        ".config/chromium/Local State",
        &[".config/chromium/NativeMessagingHosts"],
    ),
    chromium(
        "opera",
        "Opera",
        ".config/opera/Local State",
        &[".config/opera/NativeMessagingHosts", ".config/google-chrome/NativeMessagingHosts"],
    ),
    Browser {
        id: "firefox",
        name: "Firefox",
        family: Family::Firefox,
        marker: ".mozilla/firefox/profiles.ini",
        hosts: &[".mozilla/native-messaging-hosts"],
    },
];

// Every Chromium browser also reads Chrome's key.
#[cfg(windows)]
pub const BROWSERS: &[Browser] = &[
    chromium(
        "chrome",
        "Google Chrome",
        r"AppData\Local\Google\Chrome\User Data\Local State",
        &[r"Software\Google\Chrome\NativeMessagingHosts"],
    ),
    chromium(
        "edge",
        "Microsoft Edge",
        r"AppData\Local\Microsoft\Edge\User Data\Local State",
        &[r"Software\Microsoft\Edge\NativeMessagingHosts"],
    ),
    chromium(
        "brave",
        "Brave Browser",
        r"AppData\Local\BraveSoftware\Brave-Browser\User Data\Local State",
        &[r"Software\Google\Chrome\NativeMessagingHosts"],
    ),
    chromium(
        "vivaldi",
        "Vivaldi",
        r"AppData\Local\Vivaldi\User Data\Local State",
        &[r"Software\Google\Chrome\NativeMessagingHosts"],
    ),
    chromium(
        "chromium",
        "Chromium",
        r"AppData\Local\Chromium\User Data\Local State",
        &[
            r"Software\Chromium\NativeMessagingHosts",
            r"Software\Google\Chrome\NativeMessagingHosts",
        ],
    ),
    chromium(
        "opera",
        "Opera",
        r"AppData\Roaming\Opera Software\Opera Stable\Local State",
        &[r"Software\Google\Chrome\NativeMessagingHosts"],
    ),
    Browser {
        id: "firefox",
        name: "Firefox",
        family: Family::Firefox,
        marker: r"AppData\Roaming\Mozilla\Firefox\profiles.ini",
        hosts: &[r"Software\Mozilla\NativeMessagingHosts"],
    },
];

pub fn find(id: &str) -> Option<&'static Browser> {
    BROWSERS.iter().find(|browser| browser.id == id)
}

/// The browser that started this process.
pub fn calling_browser() -> Option<&'static str> {
    parent_executable().and_then(|path| browser_of(&path))
}

fn browser_of(executable: &Path) -> Option<&'static str> {
    let path = executable.to_string_lossy().to_lowercase();
    // Chrome is last: Chromium's folders can be inside others with its name
    [
        ("microsoft edge", "edge"),
        ("msedge", "edge"),
        ("brave", "brave"),
        ("arc.app", "arc"),
        ("vivaldi", "vivaldi"),
        ("opera", "opera"),
        ("firefox", "firefox"),
        ("chromium", "chromium"),
        ("chrome", "chrome"),
    ]
    .iter()
    .find(|(part, _)| path.contains(part))
    .map(|(_, id)| *id)
}

#[cfg(target_os = "macos")]
fn parent_executable() -> Option<PathBuf> {
    use std::os::unix::ffi::OsStringExt;
    let mut buffer = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    let length = unsafe {
        libc::proc_pidpath(libc::getppid(), buffer.as_mut_ptr().cast(), buffer.len() as u32)
    };
    buffer.truncate(usize::try_from(length).ok().filter(|&length| length > 0)?);
    Some(std::ffi::OsString::from_vec(buffer).into())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn parent_executable() -> Option<PathBuf> {
    std::fs::read_link(format!("/proc/{}/exe", unsafe { libc::getppid() })).ok()
}

#[cfg(windows)]
fn parent_executable() -> Option<PathBuf> {
    // It is a cmd.exe between the two
    None
}

/// The program that browsers should start: this one.
pub fn host_program() -> io::Result<PathBuf> {
    // An AppImage runs from a folder that is gone after it quits
    #[cfg(target_os = "linux")]
    if let Some(image) = std::env::var_os("APPIMAGE") {
        return Ok(image.into());
    }
    std::env::current_exe()
}

/// Where browsers are looked up. Tests use an empty folder.
pub struct Registration {
    pub home: PathBuf,
    #[cfg(windows)]
    pub folder: PathBuf,
}

impl Registration {
    pub fn is_installed(&self, browser: &Browser) -> bool {
        self.home.join(browser.marker).exists()
    }

    /// Tell the installed browsers about `program`, and take back what other
    /// ones were told. Without a program it is taken back everywhere.
    pub fn update(&self, program: Option<&Path>) -> Result<(), String> {
        let wants = |browser: &Browser| program.is_some() && self.is_installed(browser);
        let mut problems = Vec::new();
        for browser in BROWSERS {
            for place in browser.hosts {
                let user = BROWSERS
                    .iter()
                    .find(|other| other.hosts.contains(place) && wants(other));
                let result = match (user, program) {
                    (Some(_), Some(program)) => self.write(place, browser.family, program),
                    _ => self.remove(place),
                };
                if let Err(e) = result {
                    problems.push(format!("{}: {e}", browser.name));
                }
            }
        }
        if problems.is_empty() {
            Ok(())
        } else {
            Err(format!("Couldn't set up every browser. {}", problems.join(". ")))
        }
    }

    #[cfg(unix)]
    fn write(&self, place: &str, family: Family, program: &Path) -> io::Result<()> {
        write_if_changed(&self.home.join(place).join(manifest_name()), &manifest(family, program))
    }

    #[cfg(unix)]
    fn remove(&self, place: &str) -> io::Result<()> {
        ignore_missing(std::fs::remove_file(self.home.join(place).join(manifest_name())))
    }

    #[cfg(windows)]
    fn write(&self, place: &str, family: Family, program: &Path) -> io::Result<()> {
        let file = self.folder.join(match family {
            Family::Chromium => manifest_name(),
            Family::Firefox => FIREFOX_MANIFEST.to_string(),
        });
        write_if_changed(&file, &manifest(family, program))?;
        let (key, _) = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
            .create_subkey(format!(r"{place}\{HOST_NAME}"))?;
        key.set_value("", &file.as_os_str())
    }

    #[cfg(windows)]
    fn remove(&self, place: &str) -> io::Result<()> {
        ignore_missing(
            winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
                .delete_subkey(format!(r"{place}\{HOST_NAME}")),
        )
    }
}

fn manifest_name() -> String {
    format!("{HOST_NAME}.json")
}

fn manifest(family: Family, program: &Path) -> Vec<u8> {
    let mut manifest = json!({
        "name": HOST_NAME,
        "description": "Connects the Badami browser extension to the Badami app",
        "path": program,
        "type": "stdio",
    });
    match family {
        Family::Chromium => manifest["allowed_origins"] = json!([CHROMIUM_EXTENSION]),
        Family::Firefox => manifest["allowed_extensions"] = json!([FIREFOX_EXTENSION]),
    }
    manifest.to_string().into_bytes()
}

fn write_if_changed(path: &Path, content: &[u8]) -> io::Result<()> {
    if std::fs::read(path).is_ok_and(|present| present == content) {
        return Ok(());
    }
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder)?;
    }
    std::fs::write(path, content)
}

fn ignore_missing(result: io::Result<()>) -> io::Result<()> {
    match result {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

// ─── The extension's files ──────────────────────────────────────────

/// Every file below `folder` with its content, sorted.
fn files(folder: &Path) -> io::Result<Vec<(PathBuf, Vec<u8>)>> {
    fn walk(root: &Path, folder: &Path, found: &mut Vec<(PathBuf, Vec<u8>)>) -> io::Result<()> {
        for entry in std::fs::read_dir(folder)? {
            let path = entry?.path();
            if path.is_dir() {
                walk(root, &path, found)?;
            } else if path.file_name().is_some_and(|name| !name.to_string_lossy().starts_with('.')) {
                let name = path.strip_prefix(root).unwrap_or(&path).to_path_buf();
                found.push((name, std::fs::read(&path)?));
            }
        }
        Ok(())
    }
    let mut found = Vec::new();
    walk(folder, folder, &mut found)?;
    found.sort();
    Ok(found)
}

/// Copy the extension out of the app, so that browsers keep finding it after an
/// update moved or replaced the app.
pub fn copy_extension(from: &Path, to: &Path) -> Result<(), String> {
    let failed = |e: io::Error| format!("Couldn't copy the extension: {e}");
    let wanted = files(from).unwrap_or_default();
    if wanted.is_empty() {
        return Err("This version of Badami doesn't contain the extension.".to_string());
    }
    if files(to).is_ok_and(|present| present == wanted) {
        return Ok(());
    }
    ignore_missing(std::fs::remove_dir_all(to)).map_err(failed)?;
    for (name, content) in &wanted {
        write_if_changed(&to.join(name), content).map_err(failed)?;
    }
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::super::tests::Folder;
    use super::*;

    fn host_files(home: &Path) -> Vec<String> {
        let found = files(home).unwrap().into_iter();
        found
            .map(|(name, _)| name.to_string_lossy().into_owned())
            .filter(|name| name.ends_with(&manifest_name()))
            .collect()
    }

    fn install(home: &Path, id: &str) {
        write_if_changed(&home.join(find(id).unwrap().marker), b"{}").unwrap();
    }

    #[test]
    fn only_installed_browsers_are_told_and_all_is_taken_back() {
        let home = Folder::new();
        install(&home, "chrome");
        install(&home, "firefox");
        let foreign = home.join(find("chrome").unwrap().hosts[0]).join("com.other.json");
        write_if_changed(&foreign, b"theirs").unwrap();
        let registration = Registration { home: home.to_path_buf() };

        registration.update(Some(Path::new("/old/badami"))).unwrap();
        registration.update(Some(Path::new("/Applications/badami"))).unwrap();
        assert_eq!(host_files(&home).len(), 2);
        let read = |id: &str| -> serde_json::Value {
            let folder = home.join(find(id).unwrap().hosts[0]);
            serde_json::from_slice(&std::fs::read(folder.join(manifest_name())).unwrap()).unwrap()
        };
        assert_eq!(read("chrome")["path"], "/Applications/badami");
        assert_eq!(read("chrome")["allowed_origins"][0], CHROMIUM_EXTENSION);
        assert_eq!(read("firefox")["allowed_extensions"][0], FIREFOX_EXTENSION);

        registration.update(None).unwrap();
        assert!(host_files(&home).is_empty());
        assert!(foreign.exists());
    }

    #[test]
    fn opera_alone_does_not_make_chrome_look_installed() {
        let home = Folder::new();
        install(&home, "opera");
        let registration = Registration { home: home.to_path_buf() };
        registration.update(Some(Path::new("/badami"))).unwrap();
        assert_eq!(host_files(&home).len(), find("opera").unwrap().hosts.len());
        assert!(!registration.is_installed(find("chrome").unwrap()));
    }

    #[test]
    fn a_new_version_of_the_extension_replaces_the_old_files() {
        let folder = Folder::new();
        let (from, to) = (folder.join("app"), folder.join("copy"));
        assert!(copy_extension(&from, &to).is_err());
        write_if_changed(&to.join("old.js"), b"old").unwrap();
        write_if_changed(&from.join("src/new.js"), b"new").unwrap();
        copy_extension(&from, &to).unwrap();
        assert_eq!(files(&to).unwrap(), files(&from).unwrap());
    }

    #[test]
    fn the_calling_browser_is_recognized() {
        let of = |path: &str| browser_of(Path::new(path));
        assert_eq!(of("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"), Some("chrome"));
        assert_eq!(of("/Applications/Arc.app/Contents/MacOS/Arc"), Some("arc"));
        assert_eq!(of("/usr/lib/chromium/chromium"), Some("chromium"));
        assert_eq!(of("/bin/zsh"), None);
    }
}

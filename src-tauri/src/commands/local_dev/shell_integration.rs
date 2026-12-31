//! Shell integration: put the provisioned runtime on the user's `PATH`.
//!
//! Herd does this by appending `export PATH=...` to `~/.zshrc`. That works, but
//! it leaves the block behind after uninstall, and a stale entry silently
//! poisons every new shell. This module does the same job with three rules:
//!
//! 1. The block is delimited by markers, so removing it is exact.
//! 2. Removal never touches anything outside those markers.
//! 3. Nothing is written until the user asks for it, and the state is always
//!    reported from what is on disk rather than from a stored flag.
//!
//! The `bin/` directory Badami adds to `PATH` holds launchers, not the runtime
//! binaries themselves. A launcher pins the PHP version and its `php.ini`, which
//! a bare `PATH` entry cannot do: PHP reads `PHPRC`, not `PHP_INI_SCAN_DIR`, so
//! a direct path entry would run PHP with no ini at all.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

use super::discovery::build_runtime_paths;

/// Markers. Changing either string orphans an existing block, so treat them as
/// a format version rather than as cosmetic text.
const MARKER_START: &str = "# >>> badami local-dev >>>";
const MARKER_END: &str = "# <<< badami local-dev <<<";

/// In every launcher, so a refresh replaces only those
const LAUNCHER_NOTE: &str = "# Badami local-dev launcher";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShellIntegrationStatus {
    /// True when the marked block is present in the profile.
    pub installed: bool,
    /// Absolute path of the profile file that was inspected.
    pub profile: String,
    /// Directory added to PATH, whether or not it exists yet.
    pub bin_dir: String,
    /// Launchers that exist right now.
    pub commands: Vec<String>,
    /// True when the block is present but the runtime is gone, which would put
    /// a dead directory on PATH.
    pub stale: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShellIntegrationResult {
    pub installed: bool,
    pub profile: String,
    pub bin_dir: String,
    pub commands: Vec<String>,
    /// One line per action taken, for the UI to show.
    pub notes: Vec<String>,
}

/// The login shell profile. Only zsh and bash are handled: both are on macOS by
/// default, and guessing at others risks editing a file the shell never reads.
fn profile_path() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME").ok_or("HOME is not set")?;
    let home = PathBuf::from(home);
    let shell = std::env::var("SHELL").unwrap_or_default();
    let name = if shell.ends_with("/bash") {
        ".bash_profile"
    } else {
        ".zshrc"
    };
    Ok(home.join(name))
}

fn bin_dir() -> Result<PathBuf, String> {
    Ok(PathBuf::from(build_runtime_paths()?.local_dev_root).join("bin"))
}

/// Commands the launchers expose: the name, the program, and its `php.ini`. They follow
/// the versions that are in use, like the services. A missing program is left out.
fn launchers(paths: &super::discovery::RuntimePaths) -> Vec<(String, PathBuf, Option<PathBuf>)> {
    let manifest = super::runtime_manifest::load(Path::new(&paths.runtime));
    let folder = |c: &super::runtime_manifest::RuntimeComponent| {
        Path::new(&c.binary).parent().map(Path::to_path_buf).unwrap_or_default()
    };
    let mut out = Vec::new();

    let in_use = manifest.selected_for("php", None).map(|c| &c.version);
    for php in manifest.for_role("php") {
        let tag = php.version.replace('.', "");
        let Some(cli) = php_cli(php) else { continue };
        let ini = Path::new(&paths.php_config).join(&tag).join("php.ini");
        if in_use == Some(&php.version) {
            out.push(("php".into(), cli.clone(), Some(ini.clone())));
        }
        out.push((format!("php{tag}"), cli, Some(ini)));
    }

    if let Some(dir) = manifest.selected_for("mariadb", None).map(folder) {
        let client = dir.join("mariadb");
        let mysql = Some(dir.join("mysql")).filter(|p| p.is_file()).unwrap_or_else(|| client.clone());
        out.push(("mysql".into(), mysql, None));
        out.push(("mariadb".into(), client, None));
    }
    if let Some(dir) = manifest.selected_for("redis", None).map(folder) {
        out.push(("redis-cli".into(), dir.join("redis-cli"), None));
    }
    out.retain(|(_, program, _)| program.is_file());
    out
}

/// The `php` command next to php-fpm: `php84` in an imported version, `php` in a
/// downloaded one
pub fn php_cli(php: &super::runtime_manifest::RuntimeComponent) -> Option<PathBuf> {
    let dir = Path::new(&php.binary).parent()?;
    [format!("php{}", php.version.replace('.', "")), "php".into()]
        .into_iter()
        .map(|name| dir.join(name))
        .find(|path| path.is_file())
}

/// Replaces the launchers with one for each command there is now
fn write_launchers(paths: &super::discovery::RuntimePaths, dir: &Path) -> Result<Vec<String>, String> {
    let launchers = launchers(paths);
    if let Ok(entries) = fs::read_dir(dir) {
        for path in entries.flatten().map(|e| e.path()) {
            if fs::read_to_string(&path).is_ok_and(|text| text.contains(LAUNCHER_NOTE)) {
                fs::remove_file(&path).map_err(|e| format!("remove {}: {e}", path.display()))?;
            }
        }
    }
    fs::create_dir_all(dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    let mut written = Vec::new();
    for (name, program, ini) in launchers {
        if let Some(ini) = ini.as_ref().filter(|ini| !ini.is_file()) {
            let tag = ini.parent().and_then(Path::file_name).unwrap_or_default().to_string_lossy();
            super::provision::write_php_ini(paths, &tag)?;
        }
        let ini = ini.map(|p| p.to_string_lossy().into_owned());
        let path = dir.join(&name);
        fs::write(&path, launcher_script(&name, &program.to_string_lossy(), ini.as_deref()))
            .map_err(|e| format!("write {}: {e}", path.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755))
                .map_err(|e| format!("chmod {}: {e}", path.display()))?;
        }
        written.push(name);
    }
    Ok(written)
}

/// Brings the launchers in line with the versions, when they are on `PATH`
pub fn refresh() -> Result<(), String> {
    if status()?.installed {
        write_launchers(&build_runtime_paths()?, &bin_dir()?)?;
    }
    Ok(())
}

/// The launcher script for one command.
///
/// It resolves its own directory so the same text works no matter where the
/// runtime lives, and it pins the ini through `PHPRC` because PHP ignores
/// `PHP_INI_SCAN_DIR` for the CLI.
fn launcher_script(name: &str, target: &str, ini: Option<&str>) -> String {
    let mut s = String::new();
    s.push_str("#!/bin/sh\n");
    s.push_str(&format!("{LAUNCHER_NOTE} for `{name}`. Generated; do not edit.\n"));
    if let Some(ini) = ini {
        s.push_str(&format!("PHPRC=\"{ini}\"\nexport PHPRC\n"));
    }
    s.push_str(&format!("exec \"{target}\" \"$@\"\n"));
    s
}

/// Reads the profile and returns the byte range of the marked block.
fn find_block(text: &str) -> Option<(usize, usize)> {
    let start = text.find(MARKER_START)?;
    let end = text[start..].find(MARKER_END)? + start + MARKER_END.len();
    // Include the trailing newline so removal does not leave a blank line.
    let end = if text[end..].starts_with('\n') { end + 1 } else { end };
    Some((start, end))
}

pub fn status() -> Result<ShellIntegrationStatus, String> {
    // Surfaces the "no install on this machine" error before touching the
    // profile, so a caller on a fresh box gets a clear failure.
    build_runtime_paths()?;
    let profile = profile_path()?;
    let dir = bin_dir()?;

    let text = fs::read_to_string(&profile).unwrap_or_default();
    let installed = find_block(&text).is_some();

    let mut commands = Vec::new();
    if dir.is_dir() {
        if let Ok(entries) = fs::read_dir(&dir) {
            for e in entries.filter_map(|e| e.ok()) {
                if let Some(name) = e.file_name().to_str() {
                    commands.push(name.to_string());
                }
            }
        }
    }
    commands.sort();
    // A block whose bin dir is gone is worse than no block: every new shell
    // gets a dead PATH entry.
    let stale = installed && !dir.is_dir();

    Ok(ShellIntegrationStatus {
        installed,
        profile: profile.to_string_lossy().into_owned(),
        bin_dir: dir.to_string_lossy().into_owned(),
        commands,
        stale,
    })
}

/// Writes the launchers and appends the marked block to the profile.
pub fn install() -> Result<ShellIntegrationResult, String> {
    let paths = build_runtime_paths()?;
    let profile = profile_path()?;
    let dir = bin_dir()?;
    let mut notes = Vec::new();

    let written = write_launchers(&paths, &dir)?;
    if written.is_empty() {
        return Err("There are no commands to add yet. Install PHP, MariaDB, or Redis under Versions first.".into());
    }
    notes.push(format!("wrote {} launcher(s) to {}", written.len(), dir.display()));

    let mut text = fs::read_to_string(&profile).unwrap_or_default();
    // Replace an existing block rather than stacking a second one.
    if let Some((start, end)) = find_block(&text) {
        text.replace_range(start..end, "");
        notes.push("replaced the existing block".into());
    }

    let block = format!(
        "{MARKER_START}\n# Managed by Badami. Remove through Settings, not by hand.\nexport PATH=\"{}:$PATH\"\n{MARKER_END}\n",
        dir.display()
    );
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    text.push_str(&block);
    fs::write(&profile, &text).map_err(|e| format!("write {}: {e}", profile.display()))?;
    notes.push(format!("updated {}", profile.display()));
    notes.push(format!(
        "Open a new terminal, or run: source ~/{}",
        profile.file_name().unwrap_or_default().to_string_lossy()
    ));

    Ok(ShellIntegrationResult {
        installed: true,
        profile: profile.to_string_lossy().into_owned(),
        bin_dir: dir.to_string_lossy().into_owned(),
        commands: written,
        notes,
    })
}

/// Removes the marked block and the launchers. Nothing outside the markers is
/// touched, which is the whole reason for having them.
pub fn uninstall() -> Result<ShellIntegrationResult, String> {
    let profile = profile_path()?;
    let dir = bin_dir()?;
    let mut notes = Vec::new();

    let text = fs::read_to_string(&profile).unwrap_or_default();
    match find_block(&text) {
        Some((start, end)) => {
            let mut next = text.clone();
            next.replace_range(start..end, "");
            fs::write(&profile, next).map_err(|e| format!("write {}: {e}", profile.display()))?;
            notes.push(format!("removed the block from {}", profile.display()));
        }
        None => notes.push("no block found; nothing to remove".into()),
    }

    if dir.is_dir() {
        fs::remove_dir_all(&dir).map_err(|e| format!("remove {}: {e}", dir.display()))?;
        notes.push(format!("removed {}", dir.display()));
    }

    Ok(ShellIntegrationResult {
        installed: false,
        profile: profile.to_string_lossy().into_owned(),
        bin_dir: dir.to_string_lossy().into_owned(),
        commands: Vec::new(),
        notes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn block_is_found_and_removed_exactly() {
        let text = "export FOO=1\n# >>> badami local-dev >>>\nexport PATH=\"/x:$PATH\"\n# <<< badami local-dev <<<\nexport BAR=2\n";
        let (start, end) = find_block(text).expect("block");
        let mut out = text.to_string();
        out.replace_range(start..end, "");
        assert_eq!(out, "export FOO=1\nexport BAR=2\n");
        assert!(find_block(&out).is_none());
    }

    #[test]
    fn uninstall_leaves_other_content_untouched() {
        // The point of the markers: a profile full of other tools survives.
        let text = "# Herd injected PHP binary.\nexport PATH=\"/herd/bin:$PATH\"\n# >>> badami local-dev >>>\nexport PATH=\"/b:$PATH\"\n# <<< badami local-dev <<<\nexport JAVA_HOME=/x\n";
        let (start, end) = find_block(text).unwrap();
        let mut out = text.to_string();
        out.replace_range(start..end, "");
        assert!(out.contains("Herd injected PHP binary"));
        assert!(out.contains("export JAVA_HOME=/x"));
        assert!(!out.contains("badami local-dev"));
    }

    #[test]
    fn missing_block_is_not_an_error() {
        assert!(find_block("export PATH=/usr/bin\n").is_none());
        assert!(find_block("").is_none());
    }

    #[test]
    fn launcher_pins_ini_through_phprc() {
        let s = launcher_script("php84", "/r/php84", Some("/c/84/php.ini"));
        assert!(s.contains("PHPRC=\"/c/84/php.ini\""), "{s}");
        assert!(s.contains("exec \"/r/php84\" \"$@\""), "{s}");
        assert!(s.starts_with("#!/bin/sh\n"));
    }

    #[test]
    fn launcher_without_ini_still_execs() {
        let s = launcher_script("mysql", "/r/mysql", None);
        assert!(!s.contains("PHPRC"), "{s}");
        assert!(s.contains("exec \"/r/mysql\" \"$@\""), "{s}");
    }

    #[test]
    fn every_php_version_gets_a_command() {
        use super::super::discovery::{runtime_paths_from_root, RuntimePaths};
        use super::super::runtime_manifest::{self, RuntimeComponent};
        let root = std::env::temp_dir().join(format!("badami launchers {}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let paths: RuntimePaths = runtime_paths_from_root(root.clone());
        let mut manifest = runtime_manifest::RuntimeManifest::default();
        let mut add = |role: &str, version: &str, programs: &[&str], selected: bool| {
            let dir = Path::new(&paths.runtime).join(role).join(version);
            fs::create_dir_all(&dir).unwrap();
            for name in programs {
                fs::write(dir.join(name), "").unwrap();
            }
            manifest.upsert(RuntimeComponent {
                role: role.into(),
                version: version.into(),
                binary: dir.join(programs[0]).to_string_lossy().into_owned(),
                sha256: String::new(),
                source: "manual".into(),
                arch: "arm64".into(),
                installed_at: String::new(),
                selected,
            });
        };
        add("php", "7.4", &["php74-fpm", "php74"], false);
        add("php", "8.3", &["php-fpm", "php"], true);
        add("php", "8.5", &["php-fpm"], false);
        add("mariadb", "10.11.6", &["mariadbd", "mariadb", "mysql"], true);
        add("mariadb", "11.8.3", &["mariadbd", "mariadb"], false);
        runtime_manifest::save(Path::new(&paths.runtime), &manifest).unwrap();

        let bin = root.join("bin");
        fs::create_dir_all(&bin).unwrap();
        fs::write(bin.join("php82"), launcher_script("php82", "/gone", None)).unwrap();
        fs::write(bin.join("mine"), "#!/bin/sh\n").unwrap();
        let mut names = write_launchers(&paths, &bin).unwrap();
        names.sort();
        assert_eq!(names, ["mariadb", "mysql", "php", "php74", "php83"]);
        let read = |name: &str| fs::read_to_string(bin.join(name)).unwrap();
        assert!(read("php").contains("/php/8.3/php\""));
        assert!(read("php74").contains("/php/7.4/php74\""));
        assert!(read("mysql").contains("10.11.6"));
        assert!(Path::new(&paths.php_config).join("83/php.ini").is_file());
        assert!(!bin.join("php82").exists() && bin.join("mine").exists());
        let _ = fs::remove_dir_all(&root);
    }
}

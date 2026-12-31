//! Homebrew packages ("bottles") that run from Badami's own folder.
//!
//! A bottle names its libraries by the place Homebrew would put them. Badami copies
//! the libraries it needs into the `lib/` beside it and points to those, so neither
//! Homebrew nor the Xcode tools have to be on the Mac.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};

use super::runtime_updater::{download, ArchiveKind, UpdateSource};

const API: &str = "https://formulae.brew.sh/api/formula";
const PREFIX: &str = "@@HOMEBREW_PREFIX@@/opt/";
const CELLAR: &str = "@@HOMEBREW_CELLAR@@/";

/// What Badami offers: the role, and the formula it comes from. The first MariaDB is the
/// current long-term one, the second fits data that was made with 10.11.
pub const OFFERED: &[(&str, &str)] = &[
    ("nginx", "nginx"),
    ("mariadb", "mariadb@11.8"),
    ("mariadb", "mariadb@10.11"),
    ("redis", "redis"),
    ("dnsmasq", "dnsmasq"),
];

/// A bottle runs on the macOS it was built for and on newer ones. Newest first.
fn bottle_keys(macos: u32) -> Vec<&'static str> {
    let builds: &[(u32, &str)] = if cfg!(target_arch = "aarch64") {
        &[(27, "arm64_golden_gate"), (26, "arm64_tahoe"), (15, "arm64_sequoia"), (14, "arm64_sonoma")]
    } else {
        &[(26, "tahoe"), (15, "sequoia"), (14, "sonoma"), (13, "ventura")]
    };
    builds.iter().filter(|(version, _)| *version <= macos).map(|(_, key)| *key).collect()
}

fn macos_version() -> Result<u32, String> {
    let out = Command::new("/usr/bin/sw_vers")
        .arg("-productVersion")
        .output()
        .map_err(|e| format!("Couldn't read the macOS version: {e}"))?;
    let text = String::from_utf8_lossy(&out.stdout);
    text.split('.')
        .next()
        .and_then(|major| major.trim().parse().ok())
        .ok_or_else(|| format!("Couldn't read the macOS version from {text:?}"))
}

/// The current bottle of a formula for this Mac.
pub async fn source(client: &reqwest::Client, role: &str, formula: &str) -> Result<UpdateSource, String> {
    let url = format!("{API}/{formula}.json");
    let body: serde_json::Value = client
        .get(&url)
        .send()
        .await
        .and_then(|response| response.error_for_status())
        .map_err(|e| format!("GET {url}: {e}"))?
        .json()
        .await
        .map_err(|e| format!("parse {url}: {e}"))?;
    let text = |value: Option<&serde_json::Value>, what: &str| {
        value
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .ok_or_else(|| format!("{url} has no {what}"))
    };
    let version = text(body.pointer("/versions/stable"), "version")?;
    let files = &body["bottle"]["stable"]["files"];
    let (key, file) = bottle_keys(macos_version()?)
        .into_iter()
        .chain(["all"])
        .find_map(|key| files.get(key).map(|file| (key, file)))
        .ok_or_else(|| format!("{formula} has no package for this macOS version"))?;
    Ok(UpdateSource {
        id: format!("homebrew-{role}-{version}"),
        label: format!("{formula} {version} (Homebrew)"),
        role: role.to_string(),
        url: text(file.get("url"), "url")?,
        version,
        archive: ArchiveKind::TarGz,
        sha256: Some(text(file.get("sha256"), "sha256")?),
        note: format!("Homebrew bottle {key}, checked with its published sha256"),
    })
}

// ── Unpacking ───────────────────────────────────────────────────────

/// Not needed to run anything, and most of the size
fn is_wanted(path: &Path) -> bool {
    let parts: Vec<String> = path.iter().map(|p| p.to_string_lossy().into_owned()).collect();
    match parts.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
        ["include", ..] | ["share", "man" | "doc" | "info", ..] => false,
        ["bin", name] => !name.contains("test") && !name.contains("ldb"),
        _ => true,
    }
}

/// `path` without `.` and `..`, or `None` when it leaves the folder it starts in.
fn inside(path: &Path) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::Normal(name) => out.push(name),
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    return None;
                }
            }
            Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    Some(out)
}

/// Unpack a bottle into `dest`, without its `<formula>/<version>/` folders.
pub fn unpack(archive: &Path, dest: &Path) -> Result<(), String> {
    let failed = |what: &Path, e: std::io::Error| format!("unpack {}: {e}", what.display());
    let file = fs::File::open(archive).map_err(|e| failed(archive, e))?;
    let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(file));
    let mut links = Vec::new();
    for entry in tar.entries().map_err(|e| failed(archive, e))? {
        let mut entry = entry.map_err(|e| failed(archive, e))?;
        let raw = entry.path().map_err(|e| failed(archive, e))?.into_owned();
        let refused = || format!("refusing archive entry {}", raw.display());
        let path: PathBuf = inside(&raw).ok_or_else(refused)?.iter().skip(2).collect();
        if path.as_os_str().is_empty() || !is_wanted(&path) {
            continue;
        }
        let target = dest.join(&path);
        let kind = entry.header().entry_type();
        if kind.is_dir() {
            fs::create_dir_all(&target).map_err(|e| failed(&target, e))?;
        } else if kind.is_file() {
            fs::create_dir_all(target.parent().unwrap()).map_err(|e| failed(&target, e))?;
            entry.unpack(&target).map_err(|e| failed(&target, e))?;
            make_writable(&target)?;
        } else if kind.is_symlink() {
            let to = entry.link_name().map_err(|e| failed(&target, e))?.ok_or_else(refused)?.into_owned();
            links.push((path, to));
        } else {
            return Err(refused());
        }
    }
    // Last, so that no file is ever written through a link. Links out of the package
    // point at other packages, and nothing here uses them.
    for (path, to) in links {
        let Some(found) = inside(&path.parent().unwrap().join(&to)) else { continue };
        if !is_wanted(&found) || !dest.join(&found).exists() {
            continue;
        }
        let target = dest.join(&path);
        fs::create_dir_all(target.parent().unwrap()).map_err(|e| failed(&target, e))?;
        #[cfg(unix)]
        std::os::unix::fs::symlink(&to, &target).map_err(|e| failed(&target, e))?;
    }
    Ok(())
}

/// Bottles hold read-only files, and their libraries are changed below.
fn make_writable(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(path).map_err(|e| format!("stat {}: {e}", path.display()))?.permissions().mode();
        fs::set_permissions(path, fs::Permissions::from_mode(mode | 0o200))
            .map_err(|e| format!("chmod {}: {e}", path.display()))?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

// ── Libraries ───────────────────────────────────────────────────────

/// A library that a program loads, and the room its name has in the file
#[derive(Debug, PartialEq)]
struct LibraryRef {
    at: usize,
    room: usize,
    name: String,
}

/// The libraries in the load commands of a 64-bit Mach-O file. Empty for anything else.
fn library_refs(data: &[u8]) -> Vec<LibraryRef> {
    let word = |at: usize| Some(u32::from_le_bytes(data.get(at..at + 4)?.try_into().ok()?));
    let mut refs = Vec::new();
    if word(0) != Some(0xfeed_facf) {
        return refs;
    }
    let mut at = 32;
    for _ in 0..word(16).unwrap_or(0) {
        let (Some(command), Some(size)) = (word(at), word(at + 4)) else { break };
        let size = size as usize;
        // LC_LOAD_DYLIB, and the weak, re-exported, lazy, and upward ones
        if matches!(command, 0xc | 0x8000_0018 | 0x8000_001f | 0x20 | 0x8000_0023) {
            let start = at + word(at + 8).unwrap_or(0) as usize;
            if let Some(name) = data.get(start..at + size) {
                let end = name.iter().position(|b| *b == 0).unwrap_or(name.len());
                refs.push(LibraryRef {
                    at: start,
                    room: name.len(),
                    name: String::from_utf8_lossy(&name[..end]).into_owned(),
                });
            }
        }
        if size < 8 {
            break;
        }
        at += size;
    }
    refs
}

/// Every library that `program` loads from its own package, as its path and its place
/// relative to the program
pub fn own_libraries(program: &Path) -> Result<Vec<(PathBuf, PathBuf)>, String> {
    let mut found: Vec<(PathBuf, PathBuf)> = vec![(program.to_path_buf(), PathBuf::new())];
    let mut next = 0;
    while next < found.len() {
        let (path, place) = found[next].clone();
        next += 1;
        let data = fs::read(&path).map_err(|e| format!("read {}: {e}", path.display()))?;
        for library in library_refs(&data) {
            let Some(rest) = library.name.strip_prefix("@loader_path/") else { continue };
            let source = path.parent().unwrap_or(Path::new("")).join(rest);
            let mut target = place.parent().unwrap_or(Path::new("")).to_path_buf();
            for part in Path::new(rest).components() {
                match part {
                    Component::ParentDir if target.file_name().is_some_and(|name| name != "..") => {
                        target.pop();
                    }
                    part => target.push(part),
                }
            }
            if !found.iter().any(|(_, place)| *place == target) {
                found.push((source, target));
            }
        }
    }
    Ok(found.split_off(1))
}

/// The formula and file name of a library that Homebrew would have installed
fn homebrew_library(name: &str) -> Option<(&str, &str)> {
    let rest = name.strip_prefix(PREFIX).or_else(|| name.strip_prefix(CELLAR))?;
    Some((rest.split('/').next()?, rest.rsplit('/').next()?))
}

fn files_below(dir: &Path, found: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        match entry.file_type() {
            Ok(kind) if kind.is_dir() => files_below(&entry.path(), found),
            Ok(kind) if kind.is_file() => found.push(entry.path()),
            _ => {}
        }
    }
}

/// Programs and libraries of a package, with what they load
fn programs(root: &Path) -> Vec<(PathBuf, Vec<LibraryRef>)> {
    let mut files = Vec::new();
    for dir in ["bin", "sbin", "lib", "libexec"] {
        files_below(&root.join(dir), &mut files);
    }
    files
        .into_iter()
        .filter_map(|path| {
            let refs = library_refs(&fs::read(&path).ok()?);
            (!refs.is_empty()).then_some((path, refs))
        })
        .collect()
}

/// Libraries that are not in `lib/` yet, by formula. Plugins don't count: the ones that
/// need more are left out, because groonga alone would bring a dozen packages.
fn missing_libraries(root: &Path) -> BTreeMap<String, Vec<String>> {
    let plugins = root.join("lib/plugin");
    let mut missing: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (_, refs) in programs(root).iter().filter(|(path, _)| !path.starts_with(&plugins)) {
        for (formula, file) in refs.iter().filter_map(|r| homebrew_library(&r.name)) {
            let files = missing.entry(formula.to_string()).or_default();
            if !root.join("lib").join(file).exists() && !files.iter().any(|f| f == file) {
                files.push(file.to_string());
            }
        }
    }
    missing.retain(|_, files| !files.is_empty());
    missing
}

/// Download the libraries the package in `root` needs, and those that they need.
pub async fn add_libraries(client: &reqwest::Client, root: &Path, staging: &Path) -> Result<(), String> {
    let mut unpacked: BTreeMap<String, PathBuf> = BTreeMap::new();
    loop {
        let missing = missing_libraries(root);
        if missing.is_empty() {
            return Ok(());
        }
        for (formula, files) in missing {
            let package = match unpacked.get(&formula) {
                Some(package) => package.clone(),
                None => {
                    let source = source(client, "library", &formula).await?;
                    let dir = staging.join("libraries").join(&formula);
                    let archive = download(&source, &dir, &mut |_: u64, _: Option<u64>| {}).await?;
                    let package = dir.join("package");
                    unpack(&archive, &package)?;
                    unpacked.insert(formula.clone(), package.clone());
                    package
                }
            };
            for file in files {
                let from = package.join("lib").join(&file);
                let to = root.join("lib").join(&file);
                fs::create_dir_all(root.join("lib")).map_err(|e| format!("mkdir lib: {e}"))?;
                fs::copy(&from, &to).map_err(|e| format!("{formula} doesn't have {file}: {e}"))?;
            }
        }
    }
}

/// Make every program load its libraries from the package itself, and sign it again.
pub fn relink(root: &Path) -> Result<(), String> {
    let plugins = root.join("lib/plugin");
    for (path, refs) in programs(root) {
        let wanted: Vec<_> = refs.iter().filter_map(|r| Some((r, homebrew_library(&r.name)?.1))).collect();
        if wanted.is_empty() {
            continue;
        }
        if let Some((library, _)) = wanted.iter().find(|(_, file)| !root.join("lib").join(file).exists()) {
            if path.starts_with(&plugins) {
                fs::remove_file(&path).map_err(|e| format!("remove {}: {e}", path.display()))?;
                continue;
            }
            return Err(format!("{} needs {}, which is missing", path.display(), library.name));
        }
        let depth = path.parent().and_then(|dir| dir.strip_prefix(root).ok()).map_or(0, |dir| dir.iter().count());
        let mut data = fs::read(&path).map_err(|e| format!("read {}: {e}", path.display()))?;
        for (library, file) in wanted {
            let name = format!("@loader_path/{}lib/{file}", "../".repeat(depth));
            if name.len() >= library.room {
                return Err(format!("no room for {name} in {}", path.display()));
            }
            let field = &mut data[library.at..library.at + library.room];
            field.fill(0);
            field[..name.len()].copy_from_slice(name.as_bytes());
        }
        fs::write(&path, data).map_err(|e| format!("write {}: {e}", path.display()))?;
        sign(&path)?;
    }
    Ok(())
}

/// macOS doesn't run a changed program until it is signed again. codesign is a part of it.
fn sign(path: &Path) -> Result<(), String> {
    let out = Command::new("/usr/bin/codesign")
        .args(["--force", "-s", "-"])
        .arg(path)
        .output()
        .map_err(|e| format!("run codesign: {e}"))?;
    if out.status.success() {
        return Ok(());
    }
    Err(format!("codesign {}: {}", path.display(), String::from_utf8_lossy(&out.stderr).trim()))
}

// ── A new database ──────────────────────────────────────────────────

/// Give MariaDB its first, empty database in `datadir`: root without a password, and
/// only for this computer. Leaves a folder that has anything in it alone.
///
/// The same steps as `mariadb-install-db`, which can't deal with a space in its path.
pub fn create_database(basedir: &Path, datadir: &Path, version: &str) -> Result<(), String> {
    super::mariadb_guard::may_run_install_db(datadir)?;
    let mut sql = String::from("create database if not exists mysql;\nuse mysql;\nSET @auth_root_socket=NULL;\n");
    let scripts = basedir.join("share/mysql");
    for name in [
        "?_system_tables.sql",
        "?_performance_tables.sql",
        "?_system_tables_data.sql",
        "fill_help_tables.sql",
        "maria_add_gis_sp_bootstrap.sql",
        "?_sys_schema.sql",
    ] {
        // Called mysql_ up to 10.11
        let script = ["mariadb", "mysql"]
            .iter()
            .find_map(|brand| fs::read_to_string(scripts.join(name.replace('?', brand))).ok())
            .ok_or_else(|| format!("{} is missing in {}", name.replace('?', "mariadb"), scripts.display()))?;
        for line in script.lines().filter(|line| !line.contains("@current_hostname")) {
            sql.push_str(line);
            sql.push('\n');
        }
    }

    // Made beside it and moved at the end, so a half made one is never used
    let new = datadir.with_extension("new");
    let _ = fs::remove_dir_all(&new);
    fs::create_dir_all(&new).map_err(|e| format!("mkdir {}: {e}", new.display()))?;
    let made = run_bootstrap(basedir, &new, &sql).and_then(|()| {
        fs::write(new.join("mariadb_upgrade_info"), format!("{version}-MariaDB"))
            .map_err(|e| format!("write the version: {e}"))?;
        let _ = fs::remove_dir(datadir);
        fs::rename(&new, datadir).map_err(|e| format!("move {}: {e}", new.display()))
    });
    if made.is_err() {
        let _ = fs::remove_dir_all(&new);
    }
    made
}

fn run_bootstrap(basedir: &Path, datadir: &Path, sql: &str) -> Result<(), String> {
    let option = |name: &str, path: &Path| format!("--{name}={}", path.display());
    let mut child = Command::new(basedir.join("bin/mariadbd"))
        .args(["--no-defaults", "--bootstrap", "--silent-startup"])
        .arg(option("basedir", basedir))
        .arg(option("datadir", datadir))
        .arg(option("plugin-dir", &basedir.join("lib/plugin")))
        .args(["--log-warnings=0", "--enforce-storage-engine=", "--max_allowed_packet=8M", "--net_buffer_length=16K"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("start MariaDB: {e}"))?;
    let mut stdin = child.stdin.take().expect("stdin is piped");
    let sql = sql.to_owned();
    let writer = std::thread::spawn(move || stdin.write_all(sql.as_bytes()));
    let out = child.wait_with_output().map_err(|e| format!("wait for MariaDB: {e}"))?;
    let written = writer.join().map_err(|_| "Couldn't send the first tables".to_string())?;
    if out.status.success() && written.is_ok() {
        return Ok(());
    }
    let log = String::from_utf8_lossy(&out.stderr);
    let end: Vec<&str> = log.lines().rev().take(5).collect();
    Err(format!("MariaDB couldn't make its first database: {}", end.into_iter().rev().collect::<Vec<_>>().join("\n")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("badami bottles {name} {}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A Mach-O header with one LC_LOAD_DYLIB for each name
    fn program(names: &[&str]) -> Vec<u8> {
        let mut commands = Vec::new();
        for name in names {
            let size = (24 + name.len() + 1).next_multiple_of(8);
            let mut command = vec![0; size];
            command[0..4].copy_from_slice(&0xcu32.to_le_bytes());
            command[4..8].copy_from_slice(&(size as u32).to_le_bytes());
            command[8..12].copy_from_slice(&24u32.to_le_bytes());
            command[24..24 + name.len()].copy_from_slice(name.as_bytes());
            commands.extend(command);
        }
        let mut data = vec![0; 32];
        data[0..4].copy_from_slice(&0xfeed_facfu32.to_le_bytes());
        data[16..20].copy_from_slice(&(names.len() as u32).to_le_bytes());
        data.extend(commands);
        data
    }

    fn archive(dir: &Path, files: &[(&str, &[u8])], links: &[(&str, &str)]) -> PathBuf {
        let path = dir.join("bottle.tar.gz");
        let gz = flate2::write::GzEncoder::new(fs::File::create(&path).unwrap(), flate2::Compression::fast());
        let mut tar = tar::Builder::new(gz);
        for (name, body) in files {
            let mut header = tar::Header::new_gnu();
            header.set_size(body.len() as u64);
            header.set_mode(0o444);
            tar.append_data(&mut header, name, *body).unwrap();
        }
        for (name, to) in links {
            let mut header = tar::Header::new_gnu();
            header.set_entry_type(tar::EntryType::Symlink);
            header.set_size(0);
            tar.append_link(&mut header, name, to).unwrap();
        }
        tar.into_inner().unwrap().finish().unwrap();
        path
    }

    #[test]
    fn reads_the_libraries_and_ignores_damaged_files() {
        let names = ["@@HOMEBREW_PREFIX@@/opt/openssl@4/lib/libssl.4.dylib", "/usr/lib/libz.1.dylib"];
        let data = program(&names);
        assert_eq!(library_refs(&data).iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), names);
        assert_eq!(homebrew_library(names[0]), Some(("openssl@4", "libssl.4.dylib")));
        assert_eq!(
            homebrew_library("@@HOMEBREW_CELLAR@@/openssl@4/4.1.1/lib/libcrypto.4.dylib"),
            Some(("openssl@4", "libcrypto.4.dylib"))
        );
        assert_eq!(homebrew_library(names[1]), None);
        for cut in 0..data.len() {
            library_refs(&data[..cut]);
        }
        assert!(library_refs(b"#!/bin/sh").is_empty());
    }

    #[test]
    fn an_older_macos_never_gets_a_newer_package() {
        assert_eq!(bottle_keys(99).len(), 4);
        assert!(!bottle_keys(15).iter().any(|key| key.contains("tahoe") || key.contains("golden")));
        assert!(bottle_keys(12).is_empty());
    }

    #[test]
    #[cfg(unix)]
    fn unpacks_without_leaving_the_folder() {
        let dir = temp("unpack");
        let bottle = archive(
            &dir,
            &[("redis/8/bin/redis-server", b"x"), ("redis/8/include/a.h", b"x"), ("redis/8/bin/a-test", b"x")],
            &[
                ("redis/8/bin/redis-sentinel", "redis-server"),
                ("redis/8/bin/outside", "../../../../../etc/passwd"),
                ("redis/8/bin/absolute", "/etc/passwd"),
            ],
        );
        let dest = dir.join("out");
        unpack(&bottle, &dest).unwrap();
        assert_eq!(fs::read(dest.join("bin/redis-sentinel")).unwrap(), b"x");
        for name in ["include", "bin/a-test", "bin/outside", "bin/absolute"] {
            assert!(fs::symlink_metadata(dest.join(name)).is_err(), "{name}");
        }
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_plugin_without_its_library_is_left_out_but_a_program_is_an_error() {
        let dir = temp("relink");
        let needs = program(&["@@HOMEBREW_PREFIX@@/opt/groonga/lib/libgroonga.0.dylib"]);
        fs::create_dir_all(dir.join("lib/plugin")).unwrap();
        fs::write(dir.join("lib/plugin/ha_mroonga.so"), &needs).unwrap();
        assert!(missing_libraries(&dir).is_empty());
        relink(&dir).unwrap();
        assert!(!dir.join("lib/plugin/ha_mroonga.so").exists());

        fs::create_dir_all(dir.join("bin")).unwrap();
        fs::write(dir.join("bin/server"), &needs).unwrap();
        assert_eq!(missing_libraries(&dir)["groonga"], ["libgroonga.0.dylib"]);
        assert!(relink(&dir).unwrap_err().contains("libgroonga"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_new_database_never_touches_an_old_one() {
        let dir = temp("database");
        let data = dir.join("mariadb");
        fs::create_dir_all(&data).unwrap();
        fs::write(data.join("ibdata1"), "mine").unwrap();
        assert!(create_database(&dir, &data, "11.8.10").is_err());
        assert_eq!(fs::read(data.join("ibdata1")).unwrap(), b"mine");
        let _ = fs::remove_dir_all(dir);
    }

    /// Downloads about 100 MB. Installs everything offered into a folder with a space in its
    /// name, and starts MariaDB. `cargo test --lib bottles -- --ignored --nocapture`
    #[tokio::test]
    #[ignore]
    async fn every_package_runs_from_its_own_folder() {
        let client = super::super::runtime_updater::http_client().unwrap();
        let root = temp("live");
        for (role, formula) in OFFERED {
            let source = source(&client, role, formula).await.unwrap();
            let (staging, dest) = (root.join("staging").join(formula), root.join(formula));
            let archive = download(&source, &staging, &mut |_: u64, _: Option<u64>| {}).await.unwrap();
            unpack(&archive, &dest).unwrap();
            add_libraries(&client, &dest, &staging).await.unwrap();
            relink(&dest).unwrap();
            for (path, refs) in programs(&dest) {
                for library in refs {
                    let system = ["/usr/lib/", "/System/", "@loader_path/", "@rpath/"];
                    assert!(system.iter().any(|s| library.name.starts_with(s)), "{path:?}: {}", library.name);
                }
            }
            let hint = super::super::runtime_updater::binary_hint(role);
            let program = ["bin", "sbin"].map(|dir| dest.join(dir).join(hint)).into_iter().find(|p| p.is_file()).unwrap();
            let out = Command::new(&program).arg(if *role == "nginx" { "-v" } else { "--version" }).output().unwrap();
            assert!(out.status.success(), "{formula}: {}", String::from_utf8_lossy(&out.stderr));
            println!("{formula}: {}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));

            // The helpers copy the program with its libraries to a folder of their own
            if matches!(*role, "nginx" | "dnsmasq") {
                let helper = root.join(format!("helper {role}")).join("bin");
                fs::create_dir_all(helper.join("../lib")).unwrap();
                fs::copy(&program, helper.join(role)).unwrap();
                for (source, place) in own_libraries(&program).unwrap() {
                    println!("  {role} brings {}", place.display());
                    fs::copy(source, helper.join(place)).unwrap();
                }
                fs::rename(&dest, root.join("away")).unwrap();
                let out = Command::new(helper.join(role)).arg(if *role == "nginx" { "-V" } else { "--version" }).output().unwrap();
                fs::rename(root.join("away"), &dest).unwrap();
                assert!(out.status.success(), "{role}: {}", String::from_utf8_lossy(&out.stderr));
            }

            if *role == "mariadb" {
                let data = root.join(format!("data {formula}"));
                create_database(&dest, &data, &source.version).unwrap();
                let socket = PathBuf::from(format!("/tmp/badami-{}.sock", std::process::id()));
                let mut server = Command::new(dest.join("bin/mariadbd"))
                    .args(["--no-defaults", "--skip-networking"])
                    .arg(format!("--basedir={}", dest.display()))
                    .arg(format!("--datadir={}", data.display()))
                    .arg(format!("--socket={}", socket.display()))
                    .stderr(Stdio::null())
                    .spawn()
                    .unwrap();
                let ask = |sql: &str| {
                    Command::new(dest.join("bin/mariadb"))
                        .args(["--no-defaults", "-uroot", "-N", "-e", sql])
                        .arg(format!("--socket={}", socket.display()))
                        .output()
                        .unwrap()
                };
                let mut answer = ask("select version()");
                for _ in 0..40 {
                    if answer.status.success() {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(250));
                    answer = ask("select version()");
                }
                let work = ask("create database shop; create table shop.t (a int) engine=innodb; insert into shop.t values (7); select a from shop.t; select concat(user,'@',host) from mysql.user");
                let _ = server.kill();
                let _ = server.wait();
                println!("  {}{}{}", String::from_utf8_lossy(&answer.stdout), String::from_utf8_lossy(&work.stdout), String::from_utf8_lossy(&work.stderr));
                assert!(answer.status.success() && work.status.success());
            }
        }
        let _ = fs::remove_dir_all(root);
    }
}

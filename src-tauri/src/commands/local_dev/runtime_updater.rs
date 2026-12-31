//! Install and update Badami-owned runtime binaries from upstream archives.
//!
//! The network-facing counterpart to `provision.rs`: instead of copying out of
//! a local install it fetches a published archive, checks the digest
//! when the source publishes one, extracts it into `runtime/<role>/<version>/`,
//! and keeps the result only when the binary answers a version probe. A failed
//! install restores whatever it replaced, so rollback is flipping `selected`.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Write;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Command;

use super::bottles;
use super::discovery::build_runtime_paths;
use super::runtime_manifest::{self, RuntimeComponent, RuntimeManifest};

/// Archive container a source publishes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ArchiveKind {
    TarGz,
    Zip,
    RawBinary,
}

/// One artifact the user can install.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateSource {
    /// Stable catalog key, also the install request id. Installed components
    /// record it verbatim as their manifest `source`, so a downloaded install
    /// stays traceable without a lookup table; the family prefix (`homebrew-`,
    /// `static-php-cli-`) names the origin.
    pub id: String,
    pub label: String,
    /// One of [`runtime_manifest::ROLES`].
    pub role: String,
    /// Empty when upstream offers nothing for this role/version.
    pub url: String,
    /// Version directory name (`8.4`, `10.11.6`, `2.93`).
    pub version: String,
    pub archive: ArchiveKind,
    /// `None` when the publisher ships no checksum; the note says so.
    pub sha256: Option<String>,
    pub note: String,
}

/// static-php-cli FPM builds confirmed present upstream. A snapshot, not a live
/// index: upstream publishes patch releases this list will not know about.
const PHP_SNAPSHOT: &[&str] = &["8.0.30", "8.1.34", "8.2.32", "8.3.32", "8.4.23", "8.5.8"];

const SPC_BASE: &str = "https://dl.static-php.dev/static-php-cli/common";
const STAGING_DIR: &str = ".staging";

/// static-php-cli starts at PHP 8.0, so there is no upstream static build for
/// 7.4 and the updater cannot install that version.
pub const NO_UPSTREAM_PHP74: &str = "No upstream static build exists for PHP 7.4 \
     (static-php-cli starts at 8.0), so the updater cannot install this version.";

/// static-php-cli arch token used in its file names.
fn spc_arch() -> &'static str {
    if cfg!(target_arch = "aarch64") {
        "aarch64"
    } else {
        "x86_64"
    }
}

/// `8.4` of `8.4.23`. Badami keys PHP on it, matching the `config/php/<tag>/` ini
/// directories, and MariaDB keeps its data format within it.
fn series(patch: &str) -> String {
    let mut parts = patch.split('.');
    match (parts.next(), parts.next()) {
        (Some(major), Some(minor)) => format!("{major}.{minor}"),
        _ => patch.to_string(),
    }
}

/// Primary executable name for a role, used to find the binary after extraction.
pub fn binary_hint(role: &str) -> &'static str {
    match role {
        "nginx" => "nginx",
        "php" => "php-fpm",
        "mariadb" => "mariadbd",
        "redis" => "redis-server",
        "dnsmasq" => "dnsmasq",
        _ => "",
    }
}

/// Static catalog. Live sources are appended by [`resolve_catalog`].
pub fn catalog() -> Vec<UpdateSource> {
    let arch = spc_arch();
    let mut out: Vec<UpdateSource> = PHP_SNAPSHOT
        .iter()
        .map(|patch| UpdateSource {
            id: format!("static-php-cli-php-{patch}"),
            label: format!("PHP {patch} (static-php-cli)"),
            role: "php".to_string(),
            url: format!("{SPC_BASE}/php-{patch}-fpm-macos-{arch}.tar.gz"),
            version: series(patch),
            archive: ArchiveKind::TarGz,
            sha256: None,
            note: "static-php-cli publishes no checksum for this build; the download will be unverified"
                .to_string(),
        })
        .collect();
    out.push(UpdateSource {
        id: "static-php-cli-php-7.4".to_string(),
        label: "PHP 7.4 (unavailable upstream)".to_string(),
        role: "php".to_string(),
        url: String::new(),
        version: "7.4".to_string(),
        archive: ArchiveKind::TarGz,
        sha256: None,
        note: NO_UPSTREAM_PHP74.to_string(),
    });
    out
}

/// Catalog plus the Homebrew packages, whose current versions are read live.
///
/// A source that cannot be read appears as an entry with an empty url and the
/// reason in `note`, so the UI can say so without offering an install.
pub async fn resolve_catalog() -> Result<Vec<UpdateSource>, String> {
    let client = http_client()?;
    let found = futures_util::future::join_all(
        bottles::OFFERED.iter().map(|(role, formula)| bottles::source(&client, role, formula)),
    )
    .await;
    let mut out = catalog();
    for (found, (role, formula)) in found.into_iter().zip(bottles::OFFERED) {
        out.push(found.unwrap_or_else(|e| unavailable(&format!("homebrew-{formula}"), role, formula, &e)));
    }
    Ok(out)
}

/// Catalog entry standing in for a source that could not be read.
fn unavailable(id: &str, role: &str, label: &str, reason: &str) -> UpdateSource {
    UpdateSource {
        id: id.to_string(),
        label: label.to_string(),
        role: role.to_string(),
        url: String::new(),
        version: String::new(),
        archive: ArchiveKind::TarGz,
        sha256: None,
        note: format!("unavailable: {reason}"),
    }
}

/// Look a source up by id.
pub fn find_source<'a>(sources: &'a [UpdateSource], id: &str) -> Option<&'a UpdateSource> {
    sources.iter().find(|s| s.id == id)
}

/// Client shared by every catalog read and download. The read timeout is
/// generous because bottles and PHP archives are tens of megabytes, but a
/// stalled connection still fails.
pub(super) fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(concat!("Badami/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(std::time::Duration::from_secs(20))
        .read_timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| format!("build HTTP client: {e}"))
}

/// Stream a source archive into `dest_dir`, hashing as it goes, and return the
/// published file path. A declared digest is enforced before the file is
/// published, so extraction can never see a mismatched archive.
///
/// The `Send` bound on the callback is what keeps the returned future usable
/// from a Tauri command, which requires a `Send` future.
pub async fn download(
    source: &UpdateSource,
    dest_dir: &Path,
    progress: &mut (dyn FnMut(u64, Option<u64>) + Send),
) -> Result<PathBuf, String> {
    if source.url.trim().is_empty() {
        return Err(format!("{} is not downloadable: {}", source.label, source.note));
    }
    let client = http_client()?;
    let mut request = client.get(source.url.trim());
    if let Some(token) = ghcr_token(&client, source).await? {
        request = request.bearer_auth(token);
    }
    let mut response = request
        .send()
        .await
        .map_err(|e| format!("GET {}: {e}", source.url))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("GET {}: HTTP {status}", source.url));
    }
    let total = response.content_length();

    let name = archive_file_name(source);
    let final_path = dest_dir.join(&name);
    let part_path = dest_dir.join(format!("{name}.part"));
    fs::create_dir_all(dest_dir).map_err(|e| format!("mkdir {}: {e}", dest_dir.display()))?;
    let _ = fs::remove_file(&part_path);
    let mut file =
        fs::File::create(&part_path).map_err(|e| format!("create {}: {e}", part_path.display()))?;

    let mut hasher = Sha256::new();
    let mut written: u64 = 0;
    progress(0, total);
    loop {
        let chunk = match response.chunk().await {
            Ok(Some(chunk)) => chunk,
            Ok(None) => break,
            Err(e) => {
                drop(file);
                let _ = fs::remove_file(&part_path);
                return Err(format!("read body of {}: {e}", source.url));
            }
        };
        hasher.update(&chunk[..]);
        if let Err(e) = file.write_all(&chunk) {
            drop(file);
            let _ = fs::remove_file(&part_path);
            return Err(format!("write {}: {e}", part_path.display()));
        }
        written += chunk.len() as u64;
        progress(written, total);
    }
    if let Err(e) = file.flush() {
        drop(file);
        let _ = fs::remove_file(&part_path);
        return Err(format!("flush {}: {e}", part_path.display()));
    }
    drop(file);
    let digest = format!("{:x}", hasher.finalize());
    publish_verified(&part_path, &final_path, source.sha256.as_deref(), &digest)
}

/// Verify a finished download and move it into place.
///
/// Extraction is only reachable once this returns `Ok`, and every failure path
/// deletes the partial file rather than leaving it for a later run to trust.
fn publish_verified(
    part: &Path,
    final_path: &Path,
    expected: Option<&str>,
    actual: &str,
) -> Result<PathBuf, String> {
    if let Some(expected) = expected {
        if !expected.eq_ignore_ascii_case(actual) {
            let _ = fs::remove_file(part);
            return Err(format!(
                "checksum mismatch for {}: expected {expected}, got {actual}; archive discarded before extraction",
                final_path.display()
            ));
        }
    }
    if let Err(e) = fs::rename(part, final_path) {
        let _ = fs::remove_file(part);
        return Err(format!("move {} into place: {e}", final_path.display()));
    }
    Ok(final_path.to_path_buf())
}

/// Homebrew bottles live in GHCR and need an anonymous pull token. The blob
/// request then 307-redirects to a public CDN host, where reqwest drops the
/// Authorization header on the cross-origin hop; the target needs no auth.
async fn ghcr_token(client: &reqwest::Client, source: &UpdateSource) -> Result<Option<String>, String> {
    let Some(formula) = ghcr_formula(&source.url) else {
        return Ok(None);
    };
    let url = format!("https://ghcr.io/token?scope=repository:homebrew/core/{formula}:pull");
    let body: serde_json::Value = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("GET {url}: {e}"))?
        .json()
        .await
        .map_err(|e| format!("parse {url}: {e}"))?;
    let token = body
        .get("token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| format!("{url} returned no token"))?;
    Ok(Some(token.to_string()))
}

/// Formula name inside a GHCR blob URL, or `None` for any other host.
fn ghcr_formula(url: &str) -> Option<String> {
    // A formula with a version has two parts: `mariadb/11.8`
    let rest = url.strip_prefix("https://ghcr.io/v2/homebrew/core/")?;
    let name = rest.split("/blobs/").next()?;
    (!name.is_empty()).then(|| name.to_string())
}

/// Staged file name: source id plus the URL tail, sanitized, with the archive
/// extension appended when the URL has none (a GHCR blob URL ends in a digest).
fn archive_file_name(source: &UpdateSource) -> String {
    let base = sanitize(&format!("{}-{}", source.id, url_tail(&source.url)));
    match source.archive {
        ArchiveKind::TarGz if !base.ends_with(".tar.gz") => format!("{base}.tar.gz"),
        ArchiveKind::Zip if !base.ends_with(".zip") => format!("{base}.zip"),
        _ => base,
    }
}

fn url_tail(url: &str) -> String {
    let path = url.split(['?', '#']).next().unwrap_or(url);
    path.rsplit('/').next().unwrap_or("archive").to_string()
}

/// Keep only characters that are safe in a single file name.
fn sanitize(raw: &str) -> String {
    raw.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '-'
            }
        })
        .collect()
}

/// Unpack an archive into `dest` and return the primary binary inside it.
pub fn extract(
    archive: &Path,
    kind: ArchiveKind,
    dest: &Path,
    binary_hint: &str,
) -> Result<PathBuf, String> {
    if binary_hint.trim().is_empty() {
        return Err(format!("no primary binary name is known for {}", archive.display()));
    }
    fs::create_dir_all(dest).map_err(|e| format!("mkdir {}: {e}", dest.display()))?;
    match kind {
        ArchiveKind::TarGz => extract_tar_gz(archive, dest)?,
        ArchiveKind::Zip => extract_zip(archive, dest)?,
        ArchiveKind::RawBinary => extract_raw(archive, dest, binary_hint)?,
    }
    collapse_single_root(dest)?;
    let binary = find_binary(dest, binary_hint)?;
    make_executable(&binary)?;
    Ok(binary)
}

/// Archives commonly wrap the payload in one top-level folder, and Homebrew
/// bottles nest `<formula>/<version>/`. Unwrap those while the destination
/// holds exactly one directory, so `binary_rel` names the real layout instead
/// of a redundant prefix.
///
/// Conventional layout directories (`bin/`, `lib/`, ...) are left alone: redis
/// ships `bin/` holding its server beside the dylibs it loads from
/// `@executable_path`, and flattening that would scatter them.
fn collapse_single_root(dest: &Path) -> Result<(), String> {
    loop {
        let mut entries =
            fs::read_dir(dest).map_err(|e| format!("read_dir {}: {e}", dest.display()))?;
        let Some(first) = entries.next() else {
            return Ok(());
        };
        if entries.next().is_some() {
            return Ok(());
        }
        let first = first.map_err(|e| format!("read_dir {}: {e}", dest.display()))?;
        if !first
            .file_type()
            .map_err(|e| format!("file_type: {e}"))?
            .is_dir()
        {
            return Ok(());
        }
        if is_layout_dir(&first.file_name().to_string_lossy()) {
            return Ok(());
        }
        let inner = first.path();
        for entry in fs::read_dir(&inner).map_err(|e| format!("read_dir {}: {e}", inner.display()))? {
            let entry = entry.map_err(|e| format!("read_dir entry: {e}"))?;
            let to = dest.join(entry.file_name());
            fs::rename(entry.path(), &to).map_err(|e| {
                format!("move {} to {}: {e}", entry.path().display(), to.display())
            })?;
        }
        fs::remove_dir(&inner).map_err(|e| format!("remove {}: {e}", inner.display()))?;
    }
}

/// Directory names that carry layout meaning for the supervisor and config
/// generator, so they must survive extraction at the top level.
fn is_layout_dir(name: &str) -> bool {
    matches!(
        name,
        "bin" | "sbin" | "lib" | "share" | "etc" | "var" | "include"
    )
}

fn extract_tar_gz(archive: &Path, dest: &Path) -> Result<(), String> {
    let file = fs::File::open(archive).map_err(|e| format!("open {}: {e}", archive.display()))?;
    let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(file));
    let entries = tar
        .entries()
        .map_err(|e| format!("read tar {}: {e}", archive.display()))?;
    for entry in entries {
        let mut entry = entry.map_err(|e| format!("read tar entry: {e}"))?;
        let raw = entry
            .path()
            .map_err(|e| format!("entry path in {}: {e}", archive.display()))?
            .into_owned();
        let target = safe_join(dest, &raw)?;
        let kind = entry.header().entry_type();
        if kind.is_dir() {
            fs::create_dir_all(&target).map_err(|e| format!("mkdir {}: {e}", target.display()))?;
            continue;
        }
        if !kind.is_file() {
            // Links could point anywhere; none of the catalog archives use them.
            return Err(format!(
                "refusing archive entry {}: only regular files and directories are extracted",
                raw.display()
            ));
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("mkdir {}: {e}", parent.display()))?;
        }
        let mut out =
            fs::File::create(&target).map_err(|e| format!("create {}: {e}", target.display()))?;
        std::io::copy(&mut entry, &mut out)
            .map_err(|e| format!("extract {}: {e}", target.display()))?;
    }
    Ok(())
}

fn extract_zip(archive: &Path, dest: &Path) -> Result<(), String> {
    let file = fs::File::open(archive).map_err(|e| format!("open {}: {e}", archive.display()))?;
    let mut zip = zip::ZipArchive::new(file)
        .map_err(|e| format!("read zip {}: {e}", archive.display()))?;
    for index in 0..zip.len() {
        let mut entry = zip
            .by_index(index)
            .map_err(|e| format!("read zip entry {index}: {e}"))?;
        let name = entry.name().to_string();
        let Some(relative) = entry.enclosed_name() else {
            return Err(format!("refusing archive entry {name}: path escapes the destination"));
        };
        let target = safe_join(dest, &relative)?;
        if entry.is_dir() {
            fs::create_dir_all(&target).map_err(|e| format!("mkdir {}: {e}", target.display()))?;
            continue;
        }
        if entry.is_symlink() {
            return Err(format!("refusing archive entry {name}: symlinks are not extracted"));
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("mkdir {}: {e}", parent.display()))?;
        }
        let mut out =
            fs::File::create(&target).map_err(|e| format!("create {}: {e}", target.display()))?;
        std::io::copy(&mut entry, &mut out)
            .map_err(|e| format!("extract {}: {e}", target.display()))?;
    }
    Ok(())
}

fn extract_raw(archive: &Path, dest: &Path, binary_hint: &str) -> Result<(), String> {
    let name = if binary_hint.trim().is_empty() {
        archive
            .file_name()
            .ok_or_else(|| format!("cannot name the copy of {}", archive.display()))?
            .to_string_lossy()
            .into_owned()
    } else {
        binary_hint.trim().to_string()
    };
    let target = dest.join(&name);
    fs::copy(archive, &target)
        .map_err(|e| format!("copy {} to {}: {e}", archive.display(), target.display()))?;
    Ok(())
}

/// Resolve an archive entry path under `dest`, refusing anything that would
/// escape it: absolute paths, root/prefix components, and `..`.
fn safe_join(dest: &Path, entry: &Path) -> Result<PathBuf, String> {
    let mut out = dest.to_path_buf();
    let mut saw_name = false;
    for component in entry.components() {
        match component {
            Component::Normal(part) => {
                out.push(part);
                saw_name = true;
            }
            Component::CurDir => {}
            Component::ParentDir => {
                return Err(format!(
                    "refusing archive entry {}: contains a `..` component",
                    entry.display()
                ))
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err(format!(
                    "refusing archive entry {}: absolute path",
                    entry.display()
                ))
            }
        }
    }
    if !saw_name {
        return Err(format!("refusing archive entry {}: empty path", entry.display()));
    }
    Ok(out)
}

/// Shallowest file named `hint` under `dest`.
fn find_binary(dest: &Path, hint: &str) -> Result<PathBuf, String> {
    let mut found: Vec<PathBuf> = Vec::new();
    let mut stack = vec![dest.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                stack.push(path);
                continue;
            }
            if kind.is_file() && path.file_name().map(|n| n == hint).unwrap_or(false) {
                found.push(path);
            }
        }
    }
    found.sort_by(|a, b| {
        a.components()
            .count()
            .cmp(&b.components().count())
            .then_with(|| a.cmp(b))
    });
    found
        .into_iter()
        .next()
        .ok_or_else(|| format!("no file named {hint} was extracted from the archive"))
}

/// Archives do not always carry the exec bit, and the smoke test needs it.
#[cfg(unix)]
fn make_executable(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    let mut perms = fs::metadata(path)
        .map_err(|e| format!("stat {}: {e}", path.display()))?
        .permissions();
    perms.set_mode(0o755);
    fs::set_permissions(path, perms).map_err(|e| format!("chmod {}: {e}", path.display()))
}

#[cfg(not(unix))]
fn make_executable(_path: &Path) -> Result<(), String> {
    Ok(())
}

/// Move a staged tree into `runtime/<role>/<version>/` and prove it runs.
///
/// An existing directory at the same version is parked first and restored if
/// anything below fails, so a bad update never destroys a working install.
/// The returned component is marked `selected`: an update is meant to be used.
pub fn install(
    runtime_root: &Path,
    source: &UpdateSource,
    staged_binary: &Path,
    staged_root: &Path,
    binary_rel: &str,
) -> Result<RuntimeComponent, String> {
    if source.role.trim().is_empty() || source.version.trim().is_empty() {
        return Err("a component needs both a role and a version".to_string());
    }
    if !staged_root.is_dir() {
        return Err(format!("staged tree missing: {}", staged_root.display()));
    }
    let rel = if binary_rel.trim().is_empty() {
        staged_binary
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .ok_or_else(|| format!("cannot derive a binary path from {}", staged_binary.display()))?
    } else {
        binary_rel.trim().to_string()
    };

    let dest = runtime_manifest::component_dir(runtime_root, &source.role, &source.version);
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir {}: {e}", parent.display()))?;
    }
    let parked = park_existing(&dest)?;
    if let Err(e) = move_tree(staged_root, &dest) {
        rollback(&dest, parked.as_deref());
        return Err(e);
    }

    let binary = dest.join(&rel);
    if !binary.is_file() {
        rollback(&dest, parked.as_deref());
        return Err(format!("staged binary is missing after install: {}", binary.display()));
    }
    if let Err(e) = make_executable(&binary) {
        rollback(&dest, parked.as_deref());
        return Err(e);
    }
    match probe_version(&binary, &source.role) {
        Ok(text) if !text.trim().is_empty() => {}
        Ok(_) => {
            rollback(&dest, parked.as_deref());
            return Err(format!("{} printed no version; install rejected", binary.display()));
        }
        Err(e) => {
            rollback(&dest, parked.as_deref());
            return Err(e);
        }
    }
    let sha256 = match runtime_manifest::hash_file(&binary) {
        Ok(hash) => hash,
        Err(e) => {
            rollback(&dest, parked.as_deref());
            return Err(e);
        }
    };
    if let Some(parked) = parked {
        let _ = fs::remove_dir_all(parked);
    }

    Ok(RuntimeComponent {
        role: source.role.clone(),
        version: source.version.clone(),
        binary: binary.to_string_lossy().into_owned(),
        sha256,
        source: source.id.clone(),
        arch: std::env::consts::ARCH.to_string(),
        installed_at: runtime_manifest::now_rfc3339(),
        selected: true,
    })
}

/// Move an existing version directory aside so a failed install can put it back.
fn park_existing(dest: &Path) -> Result<Option<PathBuf>, String> {
    if !dest.is_dir() {
        return Ok(None);
    }
    let name = dest
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "version".to_string());
    let parked = dest.with_file_name(format!(
        "{name}.replaced-{}",
        chrono::Utc::now().timestamp_millis()
    ));
    fs::rename(dest, &parked).map_err(|e| format!("park {}: {e}", dest.display()))?;
    Ok(Some(parked))
}

/// Drop a failed install and put back whatever it replaced.
fn rollback(dest: &Path, parked: Option<&Path>) {
    let _ = fs::remove_dir_all(dest);
    if let Some(parked) = parked {
        let _ = fs::rename(parked, dest);
    }
}

/// Move a staged tree into place, falling back to a copy when the staging area
/// is on another filesystem (rename then fails with EXDEV).
fn move_tree(src: &Path, dst: &Path) -> Result<(), String> {
    match fs::rename(src, dst) {
        Ok(()) => Ok(()),
        Err(_) => {
            copy_tree(src, dst)?;
            fs::remove_dir_all(src).map_err(|e| format!("remove staged {}: {e}", src.display()))
        }
    }
}

fn copy_tree(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("mkdir {}: {e}", dst.display()))?;
    for entry in fs::read_dir(src).map_err(|e| format!("read_dir {}: {e}", src.display()))? {
        let entry = entry.map_err(|e| format!("read_dir entry: {e}"))?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        let kind = entry
            .file_type()
            .map_err(|e| format!("file_type {}: {e}", from.display()))?;
        if kind.is_dir() {
            copy_tree(&from, &to)?;
        } else if kind.is_file() {
            fs::copy(&from, &to)
                .map_err(|e| format!("copy {} to {}: {e}", from.display(), to.display()))?;
        }
    }
    Ok(())
}

/// Version probe used as the install smoke test. nginx prints its version on
/// stderr while the other roles use stdout, so both streams are concatenated.
fn probe_version(binary: &Path, role: &str) -> Result<String, String> {
    let arg = match role {
        "nginx" | "php" => "-v",
        _ => "--version",
    };
    let out = Command::new(binary)
        .arg(arg)
        .output()
        .map_err(|e| format!("run {} {arg}: {e}", binary.display()))?;
    let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
    text.push_str(&String::from_utf8_lossy(&out.stderr));
    if !out.status.success() {
        return Err(format!(
            "{} {arg} exited with {}: {}",
            binary.display(),
            out.status,
            text.trim()
        ));
    }
    Ok(text)
}

/// Remove a component and its version directory.
///
/// Refuses to remove the selected version when it is the only one for its role,
/// because that would leave the role with nothing to run.
pub fn uninstall(runtime_root: &Path, role: &str, version: &str) -> Result<RuntimeManifest, String> {
    let mut manifest = runtime_manifest::load(runtime_root);
    let Some(component) = manifest
        .components
        .iter()
        .find(|c| c.role == role && c.version == version)
        .cloned()
    else {
        return Err(format!("{role} {version} is not installed"));
    };
    if component.selected && manifest.for_role(role).len() <= 1 {
        return Err(format!(
            "{role} {version} is the selected and only {role} install; install or select another \
             version first"
        ));
    }

    let dir = runtime_manifest::component_dir(runtime_root, role, version);
    if dir.is_dir() {
        fs::remove_dir_all(&dir).map_err(|e| format!("remove {}: {e}", dir.display()))?;
    }
    manifest.remove(role, version);
    if component.selected {
        // Keep the one-selected-per-role invariant when its holder goes away.
        let next = manifest.for_role(role).first().map(|c| c.version.clone());
        if let Some(next) = next {
            for c in manifest.components.iter_mut() {
                if c.role == role {
                    c.selected = c.version == next;
                }
            }
        }
    }
    runtime_manifest::save(runtime_root, &manifest)?;
    Ok(manifest)
}

/// Catalog of runtime binaries the user can install or update to.
#[tauri::command]
pub async fn ld_runtime_sources() -> Result<Vec<UpdateSource>, String> {
    resolve_catalog().await
}

/// Download, verify, extract, and install one catalog source.
#[tauri::command]
pub async fn ld_runtime_install(source_id: String) -> Result<RuntimeComponent, String> {
    let sources = resolve_catalog().await?;
    let source = find_source(&sources, &source_id)
        .ok_or_else(|| format!("unknown runtime source: {source_id}"))?
        .clone();
    if source.url.trim().is_empty() {
        return Err(format!("{} is unavailable: {}", source.label, source.note));
    }

    let runtime_root = PathBuf::from(build_runtime_paths()?.runtime);
    let staging = runtime_root.join(STAGING_DIR).join(sanitize(&source.id));
    let _ = fs::remove_dir_all(&staging);
    fs::create_dir_all(&staging).map_err(|e| format!("mkdir {}: {e}", staging.display()))?;

    let archive = match download(&source, &staging, &mut |_bytes: u64, _total: Option<u64>| {}).await
    {
        Ok(path) => path,
        Err(e) => {
            let _ = fs::remove_dir_all(&staging);
            return Err(e);
        }
    };
    let extract_dir = staging.join("extracted");
    let unpacked = if source.id.starts_with("homebrew-") {
        unpack_bottle(&source, &archive, &extract_dir, &staging).await
    } else {
        extract(&archive, source.archive, &extract_dir, binary_hint(&source.role))
    };
    let unpacked = match unpacked {
        Ok(fpm) if source.role == "php" => {
            let cli = fpm.with_file_name("php");
            add_php_cli(&source, &staging, &cli).await.map(|()| fpm)
        }
        other => other,
    };
    let staged_binary = match unpacked {
        Ok(path) => path,
        Err(e) => {
            let _ = fs::remove_dir_all(&staging);
            return Err(e);
        }
    };
    let binary_rel = staged_binary
        .strip_prefix(&extract_dir)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();

    let root = runtime_root.clone();
    let task_source = source.clone();
    let task_binary = staged_binary.clone();
    let task_root = extract_dir.clone();
    let installed = tokio::task::spawn_blocking(move || {
        install(&root, &task_source, &task_binary, &task_root, &binary_rel)
    })
    .await
    .map_err(|e| format!("ld_runtime_install task failed: {e}"))?;

    let mut component = match installed {
        Ok(component) => component,
        Err(e) => {
            let _ = fs::remove_dir_all(&staging);
            return Err(e);
        }
    };

    let mut manifest = runtime_manifest::load(&runtime_root);
    if component.role == "mariadb" {
        if let Err(e) = prepare_database(&component).await {
            let _ = fs::remove_dir_all(&staging);
            let _ = fs::remove_dir_all(runtime_manifest::component_dir(&runtime_root, "mariadb", &component.version));
            return Err(e);
        }
    }
    let in_use = manifest.selected_for(&component.role, None).map(|c| c.version.clone());
    if in_use.as_deref().is_some_and(|old| !may_replace(&component.role, old, &component.version)) {
        component.selected = false;
    }
    // Exactly one component per role is selected
    for existing in manifest.components.iter_mut() {
        if existing.role == component.role {
            existing.selected = !component.selected && Some(&existing.version) == in_use.as_ref();
        }
    }
    manifest.upsert(component.clone());
    if let Err(e) = runtime_manifest::save(&runtime_root, &manifest) {
        let _ = fs::remove_dir_all(&staging);
        return Err(e);
    }
    let _ = fs::remove_dir_all(&staging);
    refresh_commands();
    Ok(component)
}

/// The terminal commands follow the versions. A failure there is no reason to report the
/// change itself as failed.
pub(super) fn refresh_commands() {
    if let Err(e) = super::shell_integration::refresh() {
        eprintln!("[local-dev] the terminal commands were not updated: {e}");
    }
}

/// php-fpm serves sites. The `php` command is a download of its own.
async fn add_php_cli(fpm: &UpdateSource, staging: &Path, dest: &Path) -> Result<(), String> {
    let source = UpdateSource {
        id: fpm.id.replace("-php-", "-php-command-"),
        url: fpm.url.replace("-fpm-", "-cli-"),
        ..fpm.clone()
    };
    let dir = staging.join("command");
    fs::create_dir_all(&dir).map_err(|e| format!("mkdir {}: {e}", dir.display()))?;
    let archive = download(&source, &dir, &mut |_: u64, _: Option<u64>| {}).await?;
    let cli = extract(&archive, source.archive, &dir.join("extracted"), "php")?;
    probe_version(&cli, "php")?;
    fs::copy(&cli, dest).map_err(|e| format!("copy to {}: {e}", dest.display()))?;
    Ok(())
}

/// Badami 2.1.1 and older installed PHP without its command. Returns the versions that
/// still have none.
pub async fn add_missing_php_clis() -> Result<Vec<String>, String> {
    let runtime_root = PathBuf::from(build_runtime_paths()?.runtime);
    let sources = catalog();
    let mut missing = Vec::new();
    for php in runtime_manifest::load(&runtime_root).for_role("php") {
        if super::shell_integration::php_cli(php).is_some() {
            continue;
        }
        let staging = runtime_root.join(STAGING_DIR).join(format!("php-command-{}", sanitize(&php.version)));
        let added = match find_source(&sources, &php.source) {
            Some(source) => add_php_cli(source, &staging, &Path::new(&php.binary).with_file_name("php")).await,
            None => Err("it was not downloaded by Badami".into()),
        };
        let _ = fs::remove_dir_all(&staging);
        if let Err(e) = added {
            missing.push(format!("PHP {} has no command: {e}", php.version));
        }
    }
    Ok(missing)
}

/// Whether a new version may take over without a question. MariaDB changes its data for
/// a new series, such as 10.11 to 11.8, and an older one can't open it afterwards.
fn may_replace(role: &str, old: &str, new: &str) -> bool {
    role != "mariadb" || series(old) == series(new)
}

async fn unpack_bottle(
    source: &UpdateSource,
    archive: &Path,
    dest: &Path,
    staging: &Path,
) -> Result<PathBuf, String> {
    let (from, to, hint) = (archive.to_path_buf(), dest.to_path_buf(), binary_hint(&source.role));
    blocking(move || bottles::unpack(&from, &to)).await?;
    bottles::add_libraries(&http_client()?, dest, staging).await?;
    let root = dest.to_path_buf();
    blocking(move || bottles::relink(&root).and_then(|()| find_binary(&root, hint))).await
}

/// A new Mac has no database yet. One that is there stays as it is.
async fn prepare_database(component: &RuntimeComponent) -> Result<(), String> {
    use super::mariadb_guard::{datadir_is_nonempty, load_wrapper_config};
    let paths = build_runtime_paths()?;
    let datadir = PathBuf::from(&paths.data).join("mariadb");
    let used = load_wrapper_config(&Path::new(&paths.mariadb).join("my.cnf")).map(|config| config.datadir);
    if datadir_is_nonempty(&datadir) || used.is_ok_and(|dir| datadir_is_nonempty(&dir)) {
        return Ok(());
    }
    let basedir = Path::new(&component.binary)
        .parent()
        .and_then(Path::parent)
        .ok_or("MariaDB has no folder")?
        .to_path_buf();
    let version = component.version.clone();
    blocking(move || bottles::create_database(&basedir, &datadir, &version)).await
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| format!("The installation stopped: {e}"))?
}

/// Remove an installed component and its version directory.
#[tauri::command]
pub async fn ld_runtime_uninstall(role: String, version: String) -> Result<RuntimeManifest, String> {
    let runtime_root = PathBuf::from(build_runtime_paths()?.runtime);
    tokio::task::spawn_blocking(move || {
        let manifest = uninstall(&runtime_root, &role, &version)?;
        refresh_commands();
        Ok(manifest)
    })
        .await
        .map_err(|e| format!("ld_runtime_uninstall task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "badami-runtime-updater-{name}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Build a one-entry tar.gz whose header name is written verbatim, so a
    /// hostile name survives the builder's own path validation.
    fn tar_gz_with(dir: &Path, file_name: &str, entry_name: &str, body: &[u8]) -> PathBuf {
        let path = dir.join(file_name);
        let file = fs::File::create(&path).unwrap();
        let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::fast());
        let mut builder = tar::Builder::new(encoder);
        let mut header = tar::Header::new_old();
        let bytes = entry_name.as_bytes();
        header.as_old_mut().name[..bytes.len()].copy_from_slice(bytes);
        header.set_size(body.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        builder.append(&header, body).unwrap();
        builder.into_inner().unwrap().finish().unwrap();
        path
    }

    fn write_component(root: &Path, role: &str, version: &str, selected: bool) -> RuntimeComponent {
        let binary = runtime_manifest::component_dir(root, role, version)
            .join("bin")
            .join("server");
        fs::create_dir_all(binary.parent().unwrap()).unwrap();
        fs::write(&binary, format!("{role} {version}")).unwrap();
        RuntimeComponent {
            role: role.to_string(),
            version: version.to_string(),
            binary: binary.to_string_lossy().into_owned(),
            sha256: runtime_manifest::hash_file(&binary).unwrap(),
            source: "manual".to_string(),
            arch: std::env::consts::ARCH.to_string(),
            installed_at: runtime_manifest::now_rfc3339(),
            selected,
        }
    }

    /// Stand-in for a downloaded binary: prints a version line so the smoke
    /// test passes on `exit_code == 0`, and exits non-zero otherwise.
    fn staged_script(root: &Path, name: &str, exit_code: u8) -> (PathBuf, PathBuf) {
        let staged_root = root.join("extracted");
        let binary = staged_root.join("bin").join(name);
        fs::create_dir_all(binary.parent().unwrap()).unwrap();
        fs::write(
            &binary,
            format!("#!/bin/sh\necho \"{name} 1.0\"\nexit {exit_code}\n"),
        )
        .unwrap();
        (staged_root, binary)
    }

    fn source_for(role: &str, version: &str) -> UpdateSource {
        UpdateSource {
            id: "manual-test".to_string(),
            label: "test".to_string(),
            role: role.to_string(),
            url: String::new(),
            version: version.to_string(),
            archive: ArchiveKind::Zip,
            sha256: None,
            note: String::new(),
        }
    }

    #[test]
    fn only_mariadb_waits_before_it_takes_over_a_new_series() {
        assert!(may_replace("mariadb", "10.11.6", "10.11.20"));
        assert!(!may_replace("mariadb", "10.11.6", "11.8.10"));
        assert!(!may_replace("mariadb", "11.8.10", "10.11.20"));
        assert!(may_replace("redis", "7.4.7", "8.12.2"));
    }

    #[test]
    fn reads_formulas_with_a_version_from_their_url() {
        let url = |name: &str| format!("https://ghcr.io/v2/homebrew/core/{name}/blobs/sha256:ab");
        assert_eq!(ghcr_formula(&url("nginx")).as_deref(), Some("nginx"));
        assert_eq!(ghcr_formula(&url("mariadb/11.8")).as_deref(), Some("mariadb/11.8"));
        assert_eq!(ghcr_formula("https://dl.static-php.dev/x"), None);
    }

    #[test]
    fn php_74_is_reported_unavailable_instead_of_attempted() {
        let catalog = catalog();
        let entry = find_source(&catalog, "static-php-cli-php-7.4").expect("7.4 must be listed");
        assert!(entry.url.is_empty(), "7.4 has no upstream URL");
        assert_eq!(entry.version, "7.4");
        assert!(
            entry.note.contains("No upstream static build"),
            "the note must state why 7.4 is unavailable: {}",
            entry.note
        );
        assert!(
            !catalog
                .iter()
                .any(|s| s.role == "php" && s.version == "7.4" && !s.url.is_empty()),
            "no php 7.4 entry may be installable"
        );
    }

    #[test]
    fn catalog_only_lists_sources_badami_can_fetch() {
        for source in catalog() {
            assert!(
                source.id.starts_with("static-php-cli-") || source.id.starts_with("homebrew-"),
                "unexpected catalog origin: {}",
                source.id
            );
            if !source.url.is_empty() {
                assert!(
                    source.url.starts_with("https://dl.static-php.dev/")
                        || source.url.starts_with("https://ghcr.io/v2/homebrew/core/"),
                    "{} points at an unvetted host: {}",
                    source.id,
                    source.url
                );
            }
        }
        assert!(
            !catalog().iter().any(|s| s.role == "mariadb" || s.role == "redis"),
            "no third-party index may offer MariaDB or Redis"
        );
    }

    #[test]
    fn catalog_never_invents_a_checksum() {
        for source in catalog() {
            match source.sha256.as_deref() {
                Some(digest) => assert_eq!(digest.len(), 64, "{} has a malformed digest", source.id),
                None if !source.url.is_empty() => assert!(
                    source.note.contains("unverified"),
                    "{} must say the download is unverified",
                    source.id
                ),
                None => {}
            }
        }
    }

    #[test]
    fn extract_refuses_a_parent_dir_entry() {
        let dir = test_dir("tar-traversal");
        let archive = tar_gz_with(&dir, "evil.tar.gz", "../evil", b"pwn");
        let dest = dir.join("extract");
        let err = extract(&archive, ArchiveKind::TarGz, &dest, "php-fpm").unwrap_err();
        assert!(err.contains(".."), "{err}");
        assert!(
            !dir.join("evil").exists(),
            "nothing may be written outside the destination"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn extract_refuses_an_absolute_entry() {
        let dir = test_dir("tar-absolute");
        let archive = tar_gz_with(&dir, "abs.tar.gz", "/tmp/badami-evil", b"pwn");
        let dest = dir.join("extract");
        let err = extract(&archive, ArchiveKind::TarGz, &dest, "php-fpm").unwrap_err();
        assert!(err.contains("absolute"), "{err}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn safe_join_rejects_escaping_entry_paths() {
        let dest = Path::new("/tmp/badami-safe-join");
        assert!(safe_join(dest, Path::new("../evil")).is_err());
        assert!(safe_join(dest, Path::new("bin/../../evil")).is_err());
        assert!(safe_join(dest, Path::new("/etc/passwd")).is_err());
        assert!(safe_join(dest, Path::new("")).is_err());
        assert_eq!(
            safe_join(dest, Path::new("bin/redis-server")).unwrap(),
            dest.join("bin/redis-server")
        );
        assert_eq!(
            safe_join(dest, Path::new("./bin/./redis-server")).unwrap(),
            dest.join("bin/redis-server")
        );
    }

    #[test]
    fn checksum_mismatch_discards_the_archive_before_extraction() {
        let dir = test_dir("checksum-mismatch");
        let part = dir.join("mariadb.zip.part");
        fs::write(&part, b"not the archive you asked for").unwrap();
        let final_path = dir.join("mariadb.zip");

        let err = publish_verified(&part, &final_path, Some(&"0".repeat(64)), &"1".repeat(64))
            .unwrap_err();
        assert!(err.contains("checksum mismatch"), "{err}");
        assert!(!part.exists(), "the partial download must be deleted");
        assert!(
            !final_path.exists(),
            "a mismatched archive must never be published for extraction"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn matching_checksum_publishes_the_archive() {
        let dir = test_dir("checksum-ok");
        let part = dir.join("php.tar.gz.part");
        fs::write(&part, b"archive").unwrap();
        let digest = runtime_manifest::hash_file(&part).unwrap();
        let final_path = dir.join("php.tar.gz");

        let published = publish_verified(&part, &final_path, Some(&digest), &digest).unwrap();
        assert_eq!(published, final_path);
        assert!(final_path.is_file());
        assert!(!part.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn uninstall_refuses_the_selected_and_only_component() {
        let root = test_dir("uninstall-guard");
        let mut manifest = RuntimeManifest::default();
        manifest.upsert(write_component(&root, "redis", "7.4.11", true));
        runtime_manifest::save(&root, &manifest).unwrap();

        let err = uninstall(&root, "redis", "7.4.11").unwrap_err();
        assert!(err.contains("only"), "{err}");
        assert_eq!(runtime_manifest::load(&root).components.len(), 1);
        assert!(runtime_manifest::component_dir(&root, "redis", "7.4.11").is_dir());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn uninstall_of_the_selected_version_promotes_a_survivor() {
        let root = test_dir("uninstall-promote");
        let mut manifest = RuntimeManifest::default();
        manifest.upsert(write_component(&root, "redis", "7.2.14", false));
        manifest.upsert(write_component(&root, "redis", "7.4.11", true));
        runtime_manifest::save(&root, &manifest).unwrap();

        let after = uninstall(&root, "redis", "7.4.11").unwrap();
        assert_eq!(after.components.len(), 1);
        assert_eq!(after.components[0].version, "7.2.14");
        assert!(after.components[0].selected, "the survivor must become selected");
        assert!(!runtime_manifest::component_dir(&root, "redis", "7.4.11").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn uninstall_of_an_unknown_component_errors() {
        let root = test_dir("uninstall-unknown");
        let err = uninstall(&root, "php", "9.9").unwrap_err();
        assert!(err.contains("not installed"), "{err}");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn install_rejects_a_binary_that_fails_its_version_probe() {
        let root = test_dir("install-probe");
        let staging = test_dir("install-probe-staging");
        let (staged_root, staged_binary) = staged_script(&staging, "redis-server", 3);

        let err = install(
            &root,
            &source_for("redis", "7.4.11"),
            &staged_binary,
            &staged_root,
            "bin/redis-server",
        )
        .unwrap_err();
        assert!(err.contains("exited with"), "{err}");
        assert!(
            !runtime_manifest::component_dir(&root, "redis", "7.4.11").exists(),
            "a failed install must leave nothing behind"
        );
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&staging);
    }

    #[test]
    fn a_failed_reinstall_restores_the_previous_version_directory() {
        let root = test_dir("install-rollback");
        let dest = runtime_manifest::component_dir(&root, "redis", "7.4.11");
        fs::create_dir_all(dest.join("bin")).unwrap();
        fs::write(dest.join("bin").join("redis-server"), "#!/bin/sh\nexit 0\n").unwrap();
        fs::write(dest.join("keep.txt"), "previous install").unwrap();

        let staging = test_dir("install-rollback-staging");
        let (staged_root, staged_binary) = staged_script(&staging, "redis-server", 4);

        assert!(install(
            &root,
            &source_for("redis", "7.4.11"),
            &staged_binary,
            &staged_root,
            "bin/redis-server",
        )
        .is_err());
        assert_eq!(
            fs::read_to_string(dest.join("keep.txt")).unwrap(),
            "previous install",
            "the replaced install must come back"
        );
        let leftovers: Vec<String> = fs::read_dir(root.join("redis"))
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|name| name.contains(".replaced-"))
            .collect();
        assert!(leftovers.is_empty(), "no parked directory may survive: {leftovers:?}");
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&staging);
    }

    #[test]
    fn install_marks_the_new_component_selected() {
        let root = test_dir("install-selected");
        let staging = test_dir("install-selected-staging");
        let (staged_root, staged_binary) = staged_script(&staging, "dnsmasq", 0);

        let component = install(
            &root,
            &source_for("dnsmasq", "2.93"),
            &staged_binary,
            &staged_root,
            "bin/dnsmasq",
        )
        .unwrap();
        assert!(component.selected);
        assert_eq!(component.role, "dnsmasq");
        assert_eq!(component.version, "2.93");
        assert!(runtime_manifest::verify(&component));
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&staging);
    }

    /// A Mac without anything, through the commands the app calls. Run the test program
    /// itself with HOME at a new folder below /tmp: it stops anywhere else.
    /// Downloads about 200 MB.
    #[tokio::test]
    #[ignore]
    async fn a_new_mac_gets_a_running_server_and_database() {
        use crate::commands::local_dev::{config_gen, mariadb_guard::load_wrapper_config};
        let paths = build_runtime_paths().unwrap();
        assert!(paths.runtime.starts_with("/tmp/"), "set HOME to a new folder below /tmp");
        let sources = resolve_catalog().await.unwrap();
        let id = |start: &str| sources.iter().find(|s| s.id.starts_with(start)).unwrap().id.clone();

        let php = ld_runtime_install(id("static-php-cli-php-8.4")).await.unwrap();
        let nginx = ld_runtime_install(id("homebrew-nginx")).await.unwrap();
        let old = ld_runtime_install(id("homebrew-mariadb-10.11")).await.unwrap();
        assert!(php.selected && nginx.selected && old.selected);
        let data = Path::new(&paths.data).join("mariadb");
        assert!(data.join("ibdata1").is_file());

        // A new series waits for the user, and the data stays as it is
        let before = fs::read(data.join("mariadb_upgrade_info")).unwrap();
        let new = ld_runtime_install(id("homebrew-mariadb-11.8")).await.unwrap();
        assert!(!new.selected);
        let manifest = runtime_manifest::load(Path::new(&paths.runtime));
        assert_eq!(manifest.selected_for("mariadb", None).unwrap().version, old.version);
        assert_eq!(fs::read(data.join("mariadb_upgrade_info")).unwrap(), before);

        let shell = crate::commands::local_dev::shell_integration::install().unwrap();
        assert_eq!(shell.commands, ["php", "php84", "mysql", "mariadb"]);
        for name in &shell.commands {
            let out = Command::new(Path::new(&shell.bin_dir).join(name)).arg("--version").output().unwrap();
            assert!(out.status.success(), "{name}: {}", String::from_utf8_lossy(&out.stderr));
            println!("{name}: {}", String::from_utf8_lossy(&out.stdout).lines().next().unwrap_or_default());
        }

        config_gen::generate_configs(serde_json::from_value(serde_json::json!({
            "http_port": 18080, "php_tags": ["84"], "default_php_tag": "84"
        })).unwrap()).unwrap();
        let conf = Path::new(&paths.nginx).join("nginx.conf");
        for dir in [&paths.logs, &paths.pids] {
            fs::create_dir_all(dir).unwrap();
        }
        let out = Command::new(&nginx.binary).arg("-t").arg("-c").arg(&conf).output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));

        let wrapper = Path::new(&paths.mariadb).join("my.cnf");
        let config = load_wrapper_config(&wrapper).unwrap();
        assert_eq!(config.datadir, data);
        assert!(old.binary.starts_with(&*config.basedir.to_string_lossy()));
        let mut server = Command::new(&old.binary)
            .arg(format!("--defaults-file={}", wrapper.display()))
            .args(["--port=13306", "--socket=/tmp/badami-new-mac.sock"])
            .spawn()
            .unwrap();
        let mut up = false;
        for _ in 0..40 {
            up = std::net::TcpStream::connect("127.0.0.1:13306").is_ok();
            if up {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(250));
        }
        let _ = server.kill();
        let _ = server.wait();
        assert!(up, "MariaDB didn't start");
    }
}

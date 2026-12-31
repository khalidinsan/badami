//! Files that were added to notes and the Shelf. They stay on this computer, each
//! in a folder of its own: `files/<id>/<name>`.

use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager};

const SIZE_LIMIT: u64 = 200 * 1024 * 1024;
const TOO_LARGE: &str = "This file is larger than 200 MB.";
/// It was added on another computer, or deleted
const MISSING: &str = "FILE_MISSING";
/// Bytes. Most systems allow 255.
const NAME_LIMIT: usize = 200;
/// Folders that are not complete yet
const UNFINISHED: char = '.';

#[derive(Serialize, Debug, PartialEq)]
pub struct StoredFile {
    id: String,
    name: String,
    size: u64,
    /// Mime type. Empty when unknown.
    #[serde(rename = "type")]
    kind: String,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Usage {
    count: usize,
    bytes: u64,
}

fn files_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("files"))
}

// ─── Ids and names ──────────────────────────────────────────────────

/// A random UUID, version 4
fn new_id() -> String {
    let mut bytes: [u8; 16] = rand::random();
    bytes[6] = bytes[6] & 0x0f | 0x40;
    bytes[8] = bytes[8] & 0x3f | 0x80;
    let hex = format!("{:032x}", u128::from_be_bytes(bytes));
    [&hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..]].join("-")
}

/// Ids come from notes that sync, so they must not lead out of the folder.
fn is_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => matches!(byte, b'0'..=b'9' | b'a'..=b'f'),
        })
}

/// A name that every system can store, as close to the given one as possible
fn clean_name(name: &str) -> String {
    let is_refused = |c: char| {
        c.is_control()
            || matches!(c, '/' | '\\' | ':')
            || cfg!(windows) && matches!(c, '<' | '>' | '"' | '|' | '?' | '*')
    };
    let name: String = name.chars().map(|c| if is_refused(c) { '-' } else { c }).collect();
    // Windows drops dots and spaces at the end
    let name = name.trim_start().trim_end_matches(|c: char| c == '.' || c.is_whitespace());
    if name.is_empty() {
        return "File".to_string();
    }
    if name.len() <= NAME_LIMIT {
        return name.to_string();
    }
    let extension = name.rfind('.').map_or("", |dot| &name[dot..]);
    let extension = if extension.len() <= 20 { extension } else { "" };
    let mut end = NAME_LIMIT - extension.len();
    while !name.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{extension}", name[..end].trim_end())
}

fn kind_of(name: &str) -> &'static str {
    let extension = name.rsplit_once('.').map(|(_, extension)| extension.to_ascii_lowercase());
    match extension.as_deref().unwrap_or_default() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "heic" => "image/heic",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "tif" | "tiff" => "image/tiff",
        "ico" => "image/x-icon",
        "pdf" => "application/pdf",
        "txt" | "log" => "text/plain",
        "md" => "text/markdown",
        "csv" => "text/csv",
        "html" | "htm" => "text/html",
        "json" => "application/json",
        "zip" => "application/zip",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "wav" => "audio/wav",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        _ => "",
    }
}

// ─── The folder ─────────────────────────────────────────────────────

/// `write` fills the new file and returns its size. The folder only gets its id
/// once the file is complete.
fn keep(
    dir: &Path,
    name: &str,
    kind: String,
    write: impl FnOnce(&Path) -> std::io::Result<u64>,
) -> Result<StoredFile, String> {
    let id = new_id();
    let name = clean_name(name);
    let unfinished = dir.join(format!("{UNFINISHED}{id}"));
    let written = std::fs::create_dir_all(&unfinished)
        .and_then(|()| write(&unfinished.join(&name)))
        .and_then(|size| std::fs::rename(&unfinished, dir.join(&id)).map(|()| size));
    match written {
        Ok(size) => Ok(StoredFile { id, name, size, kind }),
        Err(e) => {
            let _ = std::fs::remove_dir_all(&unfinished);
            Err(format!("Couldn't store the file: {e}"))
        }
    }
}

fn save(dir: &Path, name: &str, kind: &str, bytes: &[u8]) -> Result<StoredFile, String> {
    if bytes.len() as u64 > SIZE_LIMIT {
        return Err(TOO_LARGE.to_string());
    }
    let kind = if kind.is_empty() { kind_of(name) } else { kind };
    keep(dir, name, kind.to_string(), |path| {
        let mut file = std::fs::File::create_new(path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(bytes.len() as u64)
    })
}

fn import(dir: &Path, source: &Path) -> Result<StoredFile, String> {
    let info = std::fs::metadata(source).map_err(|e| match e.kind() {
        ErrorKind::NotFound => "This file doesn't exist any more.".to_string(),
        _ => format!("Couldn't read the file: {e}"),
    })?;
    if info.is_dir() {
        return Err("Folders can't be added. Add the files in it.".to_string());
    }
    if !info.is_file() {
        return Err("This is not a file that can be added.".to_string());
    }
    if info.len() > SIZE_LIMIT {
        return Err(TOO_LARGE.to_string());
    }
    let name = source.file_name().unwrap_or_default().to_string_lossy();
    keep(dir, &name, kind_of(&name).to_string(), |path| {
        // Takes no space on macOS, and keeps the mark of a download
        let size = std::fs::copy(source, path)?;
        #[cfg(target_os = "macos")]
        unlock(path)?;
        Ok(size)
    })
}

/// A copy of a file that is locked in Finder could never be deleted.
#[cfg(target_os = "macos")]
fn unlock(path: &Path) -> std::io::Result<()> {
    use std::os::macos::fs::MetadataExt;
    use std::os::unix::ffi::OsStrExt;
    let flags = std::fs::metadata(path)?.st_flags();
    if flags & libc::UF_IMMUTABLE == 0 {
        return Ok(());
    }
    let path = std::ffi::CString::new(path.as_os_str().as_bytes())?;
    match unsafe { libc::chflags(path.as_ptr(), flags & !libc::UF_IMMUTABLE) } {
        0 => Ok(()),
        _ => Err(std::io::Error::last_os_error()),
    }
}

/// Where the file is, or `None` when it is not on this computer
fn find(dir: &Path, id: &str) -> Option<PathBuf> {
    if !is_id(id) {
        return None;
    }
    std::fs::read_dir(dir.join(id))
        .ok()?
        .filter_map(|entry| Some(entry.ok()?.path()))
        .filter(|path| path.is_file())
        // Finder and Office leave files of their own beside it
        .min_by_key(|path| {
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            name.starts_with(['.', '~'])
        })
}

fn read(dir: &Path, id: &str) -> Result<Vec<u8>, String> {
    let path = find(dir, id).ok_or(MISSING)?;
    std::fs::read(path).map_err(|e| match e.kind() {
        ErrorKind::NotFound => MISSING.to_string(),
        _ => format!("Couldn't read the file: {e}"),
    })
}

/// Deletes all that it can, and returns the first problem.
fn delete(dir: &Path, ids: &[String]) -> Result<(), String> {
    let mut result = Ok(());
    for id in ids.iter().filter(|id| is_id(id)) {
        match std::fs::remove_dir_all(dir.join(id)) {
            Err(e) if e.kind() != ErrorKind::NotFound && result.is_ok() => {
                result = Err(format!("Couldn't delete the file: {e}"));
            }
            _ => {}
        }
    }
    result
}

fn usage(dir: &Path) -> Usage {
    let mut usage = Usage { count: 0, bytes: 0 };
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let file = find(dir, &entry.file_name().to_string_lossy());
        if let Some(info) = file.and_then(|path| path.metadata().ok()) {
            usage.count += 1;
            usage.bytes += info.len();
        }
    }
    usage
}

/// What a crash left behind while a file was written
fn sweep(dir: &Path) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = entry.file_name();
        if name.to_string_lossy().strip_prefix(UNFINISHED).is_some_and(is_id) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// Called once at startup, before any page can add a file.
pub fn setup(app: &AppHandle) {
    if let Ok(dir) = files_dir(app) {
        sweep(&dir);
    }
}

// ─── Commands ───────────────────────────────────────────────────────

#[tauri::command(async)]
pub fn stored_file_save(app: AppHandle, request: Request<'_>) -> Result<StoredFile, String> {
    let header = |name| request.headers().get(name).and_then(|value| value.to_str().ok());
    let name = header("x-name").unwrap_or_default();
    // Percent-encoded, so it has no other signs of a form
    let name = url::form_urlencoded::parse(name.as_bytes()).next();
    let name = name.map_or_else(String::new, |(name, _)| name.into_owned());
    let kind = header("x-type").unwrap_or_default();
    let dir = files_dir(&app)?;
    match request.body() {
        InvokeBody::Raw(bytes) => save(&dir, &name, kind, bytes),
        // How Tauri sends bytes where the web view blocks its own protocol
        InvokeBody::Json(numbers) => {
            let bytes = Vec::<u8>::deserialize(numbers).map_err(|e| e.to_string())?;
            save(&dir, &name, kind, &bytes)
        }
    }
}

#[tauri::command(async)]
pub fn stored_file_import(app: AppHandle, path: PathBuf) -> Result<StoredFile, String> {
    import(&files_dir(&app)?, &path)
}

#[tauri::command(async)]
pub fn stored_file_read(app: AppHandle, id: String) -> Result<Response, String> {
    read(&files_dir(&app)?, &id).map(Response::new)
}

#[tauri::command(async)]
pub fn stored_file_path(app: AppHandle, id: String) -> Result<Option<PathBuf>, String> {
    Ok(find(&files_dir(&app)?, &id))
}

/// Show it in Finder, Explorer, or the file manager.
#[tauri::command(async)]
pub fn stored_file_reveal(app: AppHandle, id: String) -> Result<(), String> {
    let path = find(&files_dir(&app)?, &id).ok_or(MISSING)?;
    #[cfg(target_os = "macos")]
    let opened = std::process::Command::new("/usr/bin/open").arg("-R").arg(&path).status();
    #[cfg(windows)]
    let opened = {
        use std::os::windows::process::CommandExt;
        // Explorer has its own rules for quotes
        std::process::Command::new("explorer.exe")
            .raw_arg(format!("/select,\"{}\"", path.display()))
            .status()
    };
    #[cfg(not(any(target_os = "macos", windows)))]
    let opened =
        std::process::Command::new("xdg-open").arg(path.parent().unwrap_or(&path)).status();
    opened.map(|_| ()).map_err(|e| format!("Can't open the folder: {e}"))
}

#[tauri::command(async)]
pub fn stored_files_delete(app: AppHandle, ids: Vec<String>) -> Result<(), String> {
    delete(&files_dir(&app)?, &ids)
}

#[tauri::command(async)]
pub fn stored_files_usage(app: AppHandle) -> Result<Usage, String> {
    Ok(usage(&files_dir(&app)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::db::tests::TempDir;

    const UNKNOWN: &str = "00000000-0000-4000-8000-000000000000";

    fn entries(dir: &Path) -> usize {
        std::fs::read_dir(dir).map_or(0, Iterator::count)
    }

    #[test]
    fn names_stay_readable_and_inside_the_folder() {
        for (name, cleaned) in [
            ("Invoice 1/2.pdf", "Invoice 1-2.pdf"),
            ("../../etc/passwd", "..-..-etc-passwd"),
            ("C:\\Users\\a.txt", "C--Users-a.txt"),
            ("..", "File"),
            (" . ", "File"),
            ("", "File"),
            (".gitignore", ".gitignore"),
            ("notes.txt. ", "notes.txt"),
            ("a\0b\nc.txt", "a-b-c.txt"),
            ("Résumé 日本 🔑.png", "Résumé 日本 🔑.png"),
        ] {
            assert_eq!(clean_name(name), cleaned, "{name:?}");
        }
        let long = clean_name(&format!("{}.jpeg", "日本🔑".repeat(80)));
        assert!(long.len() <= NAME_LIMIT && long.starts_with("日本🔑") && long.ends_with(".jpeg"));
        assert!(clean_name(&format!("a.{}", "b".repeat(300))).len() <= NAME_LIMIT);
    }

    #[test]
    fn a_saved_file_comes_back() {
        let dir = TempDir::new();
        let name = "../Résumé 日本.png";
        let file = save(&dir.0, name, "image/png", b"bytes").unwrap();
        assert!(is_id(&file.id));
        assert_eq!((file.name.as_str(), file.size), ("..-Résumé 日本.png", 5));
        assert_eq!(find(&dir.0, &file.id).unwrap(), dir.0.join(&file.id).join(&file.name));
        assert_eq!(read(&dir.0, &file.id).unwrap(), b"bytes");
        assert_eq!(save(&dir.0, "a.PDF", "", b"").unwrap().kind, "application/pdf");
        assert_eq!(serde_json::to_value(&file).unwrap()["type"], "image/png");
    }

    #[test]
    fn bad_and_unknown_ids_are_never_here() {
        let dir = TempDir::new();
        let files = dir.0.join("files");
        save(&files, "a.txt", "", b"a").unwrap();
        std::fs::write(dir.0.join("secret"), "x").unwrap();
        let upper = "ABCDEF00-0000-4000-8000-000000000000";
        for id in ["", ".", "..", "../", "/etc", upper, "0000000000004000800000000000000000000", UNKNOWN] {
            assert_eq!(find(&files, id), None, "{id}");
            assert_eq!(read(&files, id).unwrap_err(), MISSING, "{id}");
            delete(&files, &[id.to_string()]).unwrap();
        }
        assert_eq!(usage(&files), Usage { count: 1, bytes: 1 });
        assert!(dir.0.join("secret").exists());
    }

    #[test]
    fn a_file_that_was_removed_by_hand_is_missing() {
        let dir = TempDir::new();
        let file = save(&dir.0, "a.txt", "", b"a").unwrap();
        std::fs::remove_file(find(&dir.0, &file.id).unwrap()).unwrap();
        assert_eq!(read(&dir.0, &file.id).unwrap_err(), MISSING);
        assert_eq!(usage(&dir.0).count, 0);
    }

    #[test]
    fn import_copies_the_file() {
        let dir = TempDir::new();
        let (files, source) = (dir.0.join("files"), dir.0.join("Foto liburan.JPG"));
        std::fs::write(&source, b"photo").unwrap();
        let file = import(&files, &source).unwrap();
        assert_eq!(file.name, "Foto liburan.JPG");
        assert_eq!((file.size, file.kind.as_str()), (5, "image/jpeg"));
        std::fs::write(&source, b"changed").unwrap();
        assert_eq!(read(&files, &file.id).unwrap(), b"photo");
    }

    #[test]
    fn folders_and_missing_files_are_refused() {
        let dir = TempDir::new();
        let files = dir.0.join("files");
        assert!(import(&files, &dir.0).unwrap_err().contains("Folders"));
        assert!(import(&files, &dir.0.join("gone")).unwrap_err().contains("exist"));
        assert_eq!(entries(&files), 0);
    }

    #[test]
    fn files_over_the_limit_are_refused() {
        let dir = TempDir::new();
        let files = dir.0.join("files");
        let source = dir.0.join("large.bin");
        // Has no content on the disk
        std::fs::File::create(&source).unwrap().set_len(SIZE_LIMIT + 1).unwrap();
        assert_eq!(import(&files, &source).unwrap_err(), TOO_LARGE);
        assert_eq!(save(&files, "a", "", &vec![0; SIZE_LIMIT as usize + 1]).unwrap_err(), TOO_LARGE);
        assert_eq!(entries(&files), 0);
    }

    #[test]
    fn an_interrupted_write_leaves_nothing_behind() {
        let dir = TempDir::new();
        let error = keep(&dir.0, "a.txt", String::new(), |path| {
            std::fs::write(path, "half")?;
            assert_eq!(usage(&dir.0).count, 0);
            Err(std::io::Error::other("disk full"))
        });
        assert!(error.unwrap_err().contains("disk full"));
        assert_eq!(entries(&dir.0), 0);

        // The app was killed
        let file = save(&dir.0, "b.txt", "", b"b").unwrap();
        std::fs::create_dir(dir.0.join(format!(".{UNKNOWN}"))).unwrap();
        std::fs::write(dir.0.join(".DS_Store"), "").unwrap();
        sweep(&dir.0);
        assert_eq!(entries(&dir.0), 2);
        assert!(find(&dir.0, &file.id).is_some());
    }

    #[test]
    fn usage_and_delete_only_know_stored_files() {
        let dir = TempDir::new();
        assert_eq!(usage(&dir.0.join("not there")), Usage { count: 0, bytes: 0 });
        let first = save(&dir.0, "a", "", &[0; 10]).unwrap();
        let second = save(&dir.0, ".hidden", "", &[0; 7]).unwrap();
        std::fs::write(dir.0.join(&first.id).join(".DS_Store"), [0; 100]).unwrap();
        std::fs::create_dir(dir.0.join("other")).unwrap();
        assert_eq!(usage(&dir.0), Usage { count: 2, bytes: 17 });
        delete(&dir.0, &[UNKNOWN.into(), "../x".into(), first.id.clone()]).unwrap();
        assert_eq!(usage(&dir.0), Usage { count: 1, bytes: 7 });
        assert!(find(&dir.0, &first.id).is_none() && find(&dir.0, &second.id).is_some());
        assert!(dir.0.join("other").exists());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_copy_of_a_locked_file_can_be_deleted() {
        let dir = TempDir::new();
        let (files, source) = (dir.0.join("files"), dir.0.join("locked.txt"));
        std::fs::write(&source, "x").unwrap();
        let lock = |flag: &str| {
            std::process::Command::new("chflags").arg(flag).arg(&source).status().unwrap()
        };
        assert!(lock("uchg").success());
        let file = import(&files, &source);
        lock("nouchg");
        delete(&files, &[file.unwrap().id]).unwrap();
        assert_eq!(entries(&files), 0);
    }
}

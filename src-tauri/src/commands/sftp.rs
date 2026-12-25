use bytesize::ByteSize;
use serde::Serialize;
use ssh2::{ErrorCode, FileStat, OpenFlags, OpenType, Session, Sftp};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex, MutexGuard, TryLockError,
};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

use super::ssh::{CommandResult, Exec, ExecPoll, EXEC_POLL};
use super::ssh_auth::{self, SshLogin, SESSION_LOST};

/// Prefixes the UI recognizes, see `src/lib/remoteFiles.ts`.
const FILE_CHANGED: &str = "FILE_CHANGED:";
const FILE_EXISTS: &str = "FILE_EXISTS:";
/// The user stopped the transfer, see `src/hooks/useFileManager.ts`.
const CANCELED: &str = "CANCELED:";

// Use an idle connection this often, so neither side drops it unnoticed.
const DEFAULT_KEEPALIVE_SECS: u32 = 60;
const HOUSEKEEPING_INTERVAL: Duration = Duration::from_secs(5);
// Close the transfer connection after this long without a transfer.
const TRANSFER_IDLE: Duration = Duration::from_secs(30);
// Deleting a large folder or replacing a large file prints nothing meanwhile.
const EXEC_SILENCE_LIMIT: Duration = Duration::from_secs(10 * 60);
const MAX_TEXT_FILE: u64 = 10 * 1024 * 1024;
// libssh2 sends several packets at once only when it gets a large buffer.
const CHUNK: usize = 256 * 1024;

/// Represents a remote file/directory entry.
#[derive(Debug, Clone, Serialize)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub size_formatted: String,
    pub kind: String, // "file" | "directory" | "symlink"
    pub permissions: String,
    pub owner: String,
    pub modified_at: String,
    pub is_hidden: bool,
}

#[derive(Debug, Serialize)]
pub struct RemoteFile {
    content: String,
    mtime: u64,
    size: u64,
}

#[derive(Debug, Serialize)]
pub struct FileVersion {
    mtime: u64,
    size: u64,
}

impl From<FileStat> for FileVersion {
    fn from(stat: FileStat) -> Self {
        Self {
            mtime: stat.mtime.unwrap_or(0),
            size: stat.size.unwrap_or(0),
        }
    }
}

// ── Connection ───────────────────────────────────────────────────────

/// An authenticated connection, always left in blocking mode.
struct SftpConn {
    // Before `session`, so it is closed first.
    sftp: Sftp,
    session: Session,
}

impl SftpConn {
    fn open(
        login: &SshLogin,
        verify: impl FnOnce(&Session) -> Result<(), String>,
    ) -> Result<Self, String> {
        let session = ssh_auth::open_session(login, verify)?;
        // Sent while waiting for a long command.
        session.set_keepalive(false, 30);
        let sftp = session
            .sftp()
            .map_err(|e| format!("SFTP subsystem error: {e}"))?;
        Ok(Self { sftp, session })
    }

    /// Describe the remote call that just failed.
    fn error(&self, what: &str, err: impl Into<std::io::Error>) -> String {
        if ssh_auth::connection_lost(&self.session) {
            // Closing handles would otherwise wait for the dead connection.
            self.session.set_timeout(1);
            return format!("{SESSION_LOST} The connection to the server was lost.");
        }
        let reason = match err.into().to_string() {
            text if text == "failure" => "the server refused without giving a reason".into(),
            text => text,
        };
        format!("{what}: {reason}")
    }

    /// Run a shell command and wait for it to end.
    fn exec(&self, command: &str) -> Result<CommandResult, String> {
        let mut exec =
            Exec::start(&self.session, command).map_err(|e| self.error("No shell access", e))?;
        self.session.set_blocking(false);
        let mut last_data = Instant::now();
        let result = loop {
            match exec.poll() {
                Ok(ExecPoll::Data) => last_data = Instant::now(),
                Ok(ExecPoll::Ended) => break Ok(exec.result()),
                Ok(ExecPoll::Idle) if last_data.elapsed() < EXEC_SILENCE_LIMIT => {
                    let _ = self.session.keepalive_send();
                    thread::sleep(EXEC_POLL);
                }
                Ok(ExecPoll::Idle) | Err(_) => {
                    self.session.set_timeout(1);
                    break Err(format!("{SESSION_LOST} The connection to the server was lost."));
                }
            }
        };
        self.session.set_blocking(true);
        result
    }

    /// Like `exec`, but `None` when there is no POSIX shell to run it. With
    /// `seen`, also `None` when the shell can't find that file: its paths can
    /// have another root than SFTP's, and would then mean other files.
    fn shell(&self, seen: Option<&str>, command: &str) -> Result<Option<CommandResult>, String> {
        let check = seen.map_or(String::new(), |f| format!("test -f {} && ", shell_quote(f)));
        match self.exec(&format!("{check}echo {SHELL_MARKER} && {command}")) {
            Ok(mut out) => Ok(after_marker(&out.stdout).map(str::to_string).map(|stdout| {
                out.stdout = stdout;
                out
            })),
            Err(e) if is_lost(&e) => Err(e),
            Err(_) => Ok(None),
        }
    }

    /// Whether the call that just failed left this connection unusable.
    fn is_dead(&self, err: &str) -> bool {
        is_lost(err) || ssh_auth::connection_lost(&self.session)
    }

    /// Entries with the names as the server sent them. `Sftp::readdir` joins
    /// them to the folder, where Windows takes a backslash for a separator.
    fn list(&self, dir: &Path) -> Result<Vec<(PathBuf, FileStat)>, ssh2::Error> {
        // libssh2 ends a listing with "file error".
        const END: ErrorCode = ErrorCode::Session(-16);
        let mut handle = self.sftp.opendir(dir)?;
        let mut entries = Vec::new();
        loop {
            match handle.readdir() {
                Ok((name, _)) if name == Path::new(".") || name == Path::new("..") => {}
                Ok(entry) => entries.push(entry),
                Err(e) if e.code() == END => return Ok(entries),
                Err(e) => return Err(e),
            }
        }
    }
}

/// Printed by a command once a shell runs it.
const SHELL_MARKER: &str = "badami-shell";

/// The output after the marker. It must be a line of its own: `cmd.exe` echoes
/// the rest of the command along with it instead of running it.
fn after_marker(stdout: &str) -> Option<&str> {
    let mut rest = stdout;
    while let Some((line, after)) = rest.split_once('\n') {
        if line.strip_suffix('\r').unwrap_or(line) == SHELL_MARKER {
            return Some(after);
        }
        rest = after;
    }
    None
}

/// A remote path to pass to `ssh2`, which on Windows turns each backslash into
/// a slash and would so reach another file.
fn remote(path: &str) -> Result<&Path, String> {
    if cfg!(windows) && path.contains('\\') {
        return Err(format!(
            "{} has a backslash in its path, which isn't supported on Windows.",
            file_name(path)
        ));
    }
    Ok(Path::new(path))
}

fn is_lost(err: &str) -> bool {
    err.starts_with(SESSION_LOST)
}

fn is_missing(err: &ssh2::Error) -> bool {
    // No such file, no such path.
    matches!(err.code(), ErrorCode::SFTP(2 | 10))
}

struct SftpSession {
    login: SshLogin,
    /// For browsing and editing.
    conn: Mutex<SftpConn>,
    /// Transfers use their own connection, so browsing keeps working.
    transfer: Mutex<Option<(SftpConn, Instant)>>,
}

impl SftpSession {
    fn open_another(&self, app: &AppHandle) -> Result<SftpConn, String> {
        let login = &self.login;
        SftpConn::open(login, |session| {
            super::ssh_host_key::verify(app, session, &login.host, login.port)
        })
    }
}

fn lock(conn: &Mutex<SftpConn>) -> MutexGuard<'_, SftpConn> {
    conn.lock().unwrap_or_else(|e| e.into_inner())
}

type SftpSessionMap = HashMap<String, Arc<SftpSession>>;

/// Lock `sessions` only for lookups, never while waiting for a connection.
pub struct SftpState {
    sessions: Mutex<SftpSessionMap>,
}

impl SftpState {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
        }
    }
}

impl Default for SftpState {
    fn default() -> Self {
        Self::new()
    }
}

fn get_session(app: &AppHandle, session_id: &str) -> Result<Arc<SftpSession>, String> {
    app.state::<SftpState>()
        .sessions
        .lock()
        .unwrap()
        .get(session_id)
        .cloned()
        .ok_or_else(|| format!("{SESSION_LOST} Not connected to the server."))
}

fn emit_status(app: &AppHandle, session_id: &str, error: Option<&str>) {
    let _ = app.emit(
        &format!("sftp-status-{session_id}"),
        serde_json::json!({ "connected": error.is_none(), "error": error }),
    );
}

/// Forget a session whose connection is dead and tell the UI, once.
fn mark_lost(app: &AppHandle, session_id: &str, session: &Arc<SftpSession>) {
    let state = app.state::<SftpState>();
    let mut sessions = state.sessions.lock().unwrap();
    if !sessions.get(session_id).is_some_and(|s| Arc::ptr_eq(s, session)) {
        return;
    }
    sessions.remove(session_id);
    drop(sessions);
    emit_status(app, session_id, Some("The connection to the server was lost."));
}

/// Run `work` on the session's browsing connection, on a blocking thread.
async fn with_conn<T: Send + 'static>(
    app: AppHandle,
    session_id: String,
    work: impl FnOnce(&SftpConn) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let session = get_session(&app, &session_id)?;
    tokio::task::spawn_blocking(move || {
        let (result, dead) = {
            let conn = lock(&session.conn);
            let result = work(&conn);
            let dead = result.as_ref().is_err_and(|e| conn.is_dead(e));
            (result, dead)
        };
        if dead {
            mark_lost(&app, &session_id, &session);
        }
        result
    })
    .await
    .map_err(|e| format!("Task error: {e}"))?
}

/// Connect to an SSH server for SFTP operations.
///
/// `keepalive_secs` optionally overrides how often an idle connection is used
/// (clamped to 5..=300). Losing the connection emits `sftp-status-{id}`.
#[tauri::command]
pub async fn sftp_connect(
    app: AppHandle,
    session_id: String,
    host: String,
    port: u16,
    username: String,
    auth_type: String,
    password: Option<String>,
    pem_content: Option<String>,
    passphrase: Option<String>,
    keepalive_secs: Option<u32>,
) -> Result<String, String> {
    let keepalive = match keepalive_secs {
        Some(s) if s > 0 => s.clamp(5, 300),
        _ => DEFAULT_KEEPALIVE_SECS,
    };
    let login = SshLogin {
        host,
        port,
        username,
        auth_type,
        password,
        pem_content,
        passphrase,
    };

    let task_app = app.clone();
    let session = tokio::task::spawn_blocking(move || -> Result<_, String> {
        let conn = SftpConn::open(&login, |session| {
            super::ssh_host_key::verify(&task_app, session, &login.host, login.port)
        })?;
        Ok(Arc::new(SftpSession {
            login,
            conn: Mutex::new(conn),
            transfer: Mutex::new(None),
        }))
    })
    .await
    .map_err(|e| format!("Task error: {e}"))??;

    // Weak: a session removed from the map closes as soon as it is unused.
    let weak = Arc::downgrade(&session);
    let previous = app
        .state::<SftpState>()
        .sessions
        .lock()
        .unwrap()
        .insert(session_id.clone(), session);
    // Closing a connection waits for the network.
    tokio::task::spawn_blocking(move || drop(previous));
    emit_status(&app, &session_id, None);

    let sid = session_id.clone();
    thread::spawn(move || {
        let interval = Duration::from_secs(keepalive as u64);
        let mut last_check = Instant::now();
        loop {
            thread::sleep(HOUSEKEEPING_INTERVAL);
            let Some(session) = weak.upgrade() else { break };

            if let Ok(mut transfer) = session.transfer.try_lock() {
                if transfer.as_ref().is_some_and(|(_, used)| used.elapsed() > TRANSFER_IDLE) {
                    *transfer = None;
                }
            }

            if last_check.elapsed() >= interval {
                // A real request: SSH keepalives go unanswered on a dead
                // connection without anyone noticing.
                let lost = {
                    let conn = lock(&session.conn);
                    conn.sftp.stat(Path::new(".")).is_err_and(|e| is_lost(&conn.error("", e)))
                };
                if lost {
                    mark_lost(&app, &sid, &session);
                    break;
                }
                last_check = Instant::now();
            }
        }
    });

    Ok(session_id)
}

/// Disconnect an SFTP session and cancel its transfers.
#[tauri::command]
pub async fn sftp_disconnect(app: AppHandle, session_id: String) -> Result<(), String> {
    app.state::<TransferState>().cancel_session(&session_id);
    let removed = app
        .state::<SftpState>()
        .sessions
        .lock()
        .unwrap()
        .remove(&session_id);
    // Closing a connection waits for the network. The caller doesn't have to.
    tokio::task::spawn_blocking(move || drop(removed));
    Ok(())
}

// ── Folders and single files ─────────────────────────────────────────

fn unix_mode_to_string(mode: u32) -> String {
    let mut s = String::with_capacity(10);
    let kinds = mode & 0o170000;
    s.push(match kinds {
        0o040000 => 'd',
        0o120000 => 'l',
        _ => '-',
    });
    for shift in [6, 3, 0] {
        let bits = (mode >> shift) & 7;
        s.push(if bits & 4 != 0 { 'r' } else { '-' });
        s.push(if bits & 2 != 0 { 'w' } else { '-' });
        s.push(if bits & 1 != 0 { 'x' } else { '-' });
    }
    s
}

fn format_time(secs: u64) -> String {
    let dt = chrono::DateTime::from_timestamp(secs as i64, 0);
    match dt {
        Some(d) => d.format("%Y-%m-%d %H:%M:%S").to_string(),
        None => String::new(),
    }
}

fn file_name(path: &str) -> &str {
    path.trim_end_matches('/').rsplit('/').next().unwrap_or(path)
}

fn file_entry(path: String, stat: &FileStat) -> FileEntry {
    let name = file_name(&path).to_string();
    let kind = if stat.is_dir() {
        "directory"
    } else if stat.file_type().is_symlink() {
        "symlink"
    } else {
        "file"
    };
    let size = stat.size.unwrap_or(0);
    FileEntry {
        is_hidden: name.starts_with('.'),
        name,
        path,
        size,
        size_formatted: ByteSize(size).to_string(),
        kind: kind.to_string(),
        permissions: stat.perm.map(unix_mode_to_string).unwrap_or_default(),
        owner: stat.uid.unwrap_or(0).to_string(),
        modified_at: format_time(stat.mtime.unwrap_or(0)),
    }
}

/// List directory contents via SFTP.
#[tauri::command]
pub async fn sftp_list_dir(
    app: AppHandle,
    session_id: String,
    path: String,
) -> Result<Vec<FileEntry>, String> {
    with_conn(app, session_id, move |conn| {
        let entries = conn
            .list(remote(&path)?)
            .map_err(|e| conn.error(&format!("Couldn't open {path}"), e))?;
        let base = path.trim_end_matches('/');
        let mut result: Vec<FileEntry> = entries
            .into_iter()
            .map(|(name, stat)| file_entry(format!("{base}/{}", name.display()), &stat))
            .collect();

        // Sort: directories first, then by name
        result.sort_by_cached_key(|e| (e.kind != "directory", e.name.to_lowercase()));
        Ok(result)
    })
    .await
}

/// Create a directory via SFTP.
#[tauri::command]
pub async fn sftp_mkdir(app: AppHandle, session_id: String, path: String) -> Result<(), String> {
    with_conn(app, session_id, move |conn| {
        conn.sftp.mkdir(remote(&path)?, 0o755).map_err(|e| {
            conn.exists_error(&path)
                .unwrap_or_else(|| conn.error("Couldn't create the folder", e))
        })
    })
    .await
}

/// Rename/move a remote file or directory.
#[tauri::command]
pub async fn sftp_rename(
    app: AppHandle,
    session_id: String,
    old_path: String,
    new_path: String,
) -> Result<(), String> {
    with_conn(app, session_id, move |conn| {
        conn.sftp
            .rename(remote(&old_path)?, remote(&new_path)?, None)
            .map_err(|e| {
                conn.exists_error(&new_path)
                    .unwrap_or_else(|| conn.error("Couldn't rename", e))
            })
    })
    .await
}

/// Delete a remote file.
#[tauri::command]
pub async fn sftp_delete_file(
    app: AppHandle,
    session_id: String,
    path: String,
) -> Result<(), String> {
    with_conn(app, session_id, move |conn| {
        conn.sftp
            .unlink(remote(&path)?)
            .map_err(|e| conn.error(&format!("Couldn't delete {}", file_name(&path)), e))
    })
    .await
}

/// Delete a remote directory (must be empty).
#[tauri::command]
pub async fn sftp_rmdir(app: AppHandle, session_id: String, path: String) -> Result<(), String> {
    with_conn(app, session_id, move |conn| {
        let err = match conn.sftp.rmdir(remote(&path)?) {
            Ok(()) => return Ok(()),
            Err(e) => conn.error(&format!("Couldn't delete {}", file_name(&path)), e),
        };
        match conn.sftp.readdir(Path::new(&path)) {
            Ok(entries) if !is_lost(&err) && !entries.is_empty() => {
                Err(format!("{} isn't empty.", file_name(&path)))
            }
            _ => Err(err),
        }
    })
    .await
}

/// Delete a folder and everything in it, without following links out of it.
#[tauri::command]
pub async fn sftp_delete_recursive(
    app: AppHandle,
    session_id: String,
    path: String,
) -> Result<(), String> {
    if path.split('/').all(|part| part.is_empty() || part == "." || part == "..") {
        return Err(format!("Refusing to delete {path}."));
    }
    with_conn(app, session_id, move |conn| conn.delete_recursive(&path)).await
}

/// Read a remote text file.
#[tauri::command]
pub async fn sftp_read_file(
    app: AppHandle,
    session_id: String,
    path: String,
) -> Result<RemoteFile, String> {
    with_conn(app, session_id, move |conn| conn.read_text(&path)).await
}

/// Replace a remote text file, see `replace_file`.
#[tauri::command]
pub async fn sftp_write_file(
    app: AppHandle,
    session_id: String,
    path: String,
    content: String,
    expected_mtime: Option<u64>,
) -> Result<FileVersion, String> {
    with_conn(app, session_id, move |conn| {
        let mut source = std::io::Cursor::new(content.as_bytes());
        conn.replace_file(&path, &mut source, expected_mtime, &mut |_| Ok(()))
    })
    .await
}

/// Create a remote file. Fails when the path exists.
#[tauri::command]
pub async fn sftp_create_file(
    app: AppHandle,
    session_id: String,
    path: String,
    content: String,
) -> Result<FileVersion, String> {
    with_conn(app, session_id, move |conn| {
        conn.create_file(&path, content.as_bytes())
    })
    .await
}

/// Stat a single remote path.
#[tauri::command]
pub async fn sftp_stat(
    app: AppHandle,
    session_id: String,
    path: String,
) -> Result<FileEntry, String> {
    with_conn(app, session_id, move |conn| {
        let stat = conn
            .sftp
            .stat(remote(&path)?)
            .map_err(|e| conn.error(&format!("Couldn't open {path}"), e))?;
        Ok(file_entry(path, &stat))
    })
    .await
}

/// Search for files by name, optionally recursive. Uses `find` on the server.
#[tauri::command]
pub async fn sftp_search_files(
    app: AppHandle,
    session_id: String,
    base_path: String,
    query: String,
    recursive: bool,
    max_results: Option<u32>,
) -> Result<Vec<FileEntry>, String> {
    let search = move |conn: &SftpConn| -> Result<Vec<FileEntry>, String> {
        let depth = if recursive { "" } else { "-maxdepth 1 " };
        let command = format!(
            "find {} {depth}-iname {} 2>/dev/null | head -n {}",
            shell_quote(&base_path),
            shell_quote(&format!("*{}*", escape_glob(&query))),
            max_results.unwrap_or(200),
        );
        let output = conn
            .shell(None, &command)?
            .ok_or("Searching needs shell access, which this server doesn't allow.")?;

        // Skip what can't be read, such as broken links.
        Ok(output
            .stdout
            .lines()
            .filter_map(|path| {
                let stat = conn.sftp.stat(remote(path).ok()?).ok()?;
                Some(file_entry(path.to_string(), &stat))
            })
            .collect())
    };

    let session = get_session(&app, &session_id)?;
    // On a connection of its own: a long search must not block saving.
    let extra = tokio::task::spawn_blocking({
        let app = app.clone();
        move || session.open_another(&app).ok()
    })
    .await
    .map_err(|e| format!("Task error: {e}"))?;
    match extra {
        Some(conn) => tokio::task::spawn_blocking(move || {
            search(&conn).map_err(|e| e.trim_start_matches(SESSION_LOST).trim().to_string())
        })
        .await
        .map_err(|e| format!("Task error: {e}"))?,
        // Some servers allow one connection per user: share it.
        None => with_conn(app, session_id, search).await,
    }
}

/// Quote a string for a POSIX shell.
fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// Make the special characters of a `find -name` pattern literal.
fn escape_glob(s: &str) -> String {
    let mut escaped = String::with_capacity(s.len());
    for c in s.chars() {
        if matches!(c, '*' | '?' | '[' | '\\') {
            escaped.push('\\');
        }
        escaped.push(c);
    }
    escaped
}

impl SftpConn {
    /// OpenSSH only says "failure" when the target exists. Keep a lost
    /// connection's own error.
    fn exists_error(&self, path: &str) -> Option<String> {
        let exists =
            !ssh_auth::connection_lost(&self.session) && self.sftp.lstat(Path::new(path)).is_ok();
        exists.then(|| format!("{FILE_EXISTS} {} already exists.", file_name(path)))
    }

    fn read_text(&self, path: &str) -> Result<RemoteFile, String> {
        let name = file_name(path);
        let what = format!("Couldn't open {name}");
        let mut file = self
            .sftp
            .open(remote(path)?)
            .map_err(|e| self.error(&what, e))?;
        let stat = file.stat().map_err(|e| self.error(&what, e))?;
        if stat.is_dir() {
            return Err(format!("{name} is a folder."));
        }
        let too_large = || {
            format!(
                "{name} is too large to edit here. The limit is {}.",
                ByteSize(MAX_TEXT_FILE)
            )
        };
        let size = stat.size.unwrap_or(0);
        if size > MAX_TEXT_FILE {
            return Err(too_large());
        }
        let mut bytes = Vec::with_capacity(size as usize);
        // The size can be wrong, as it is for everything in /proc.
        Read::by_ref(&mut file)
            .take(MAX_TEXT_FILE + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| self.error(&what, e))?;
        if bytes.len() as u64 > MAX_TEXT_FILE {
            return Err(too_large());
        }
        let content = String::from_utf8(bytes)
            .ok()
            .filter(|text| !text.contains('\0'))
            .ok_or_else(|| format!("{name} isn't a UTF-8 text file, so it can't be edited here."))?;
        Ok(RemoteFile {
            content,
            mtime: stat.mtime.unwrap_or(0),
            size,
        })
    }

    fn create_file(&self, path: &str, content: &[u8]) -> Result<FileVersion, String> {
        let what = format!("Couldn't create {}", file_name(path));
        let target = remote(path)?;
        let flags = OpenFlags::WRITE | OpenFlags::EXCLUSIVE;
        let mut file = self
            .sftp
            .open_mode(target, flags, 0o644, OpenType::File)
            .map_err(|e| {
                self.exists_error(path)
                    .unwrap_or_else(|| self.error(&what, e))
            })?;
        let written = file
            .write_all(content)
            .map_err(|e| self.error(&what, e))
            .and_then(|()| file.close().map_err(|e| self.error(&what, e)));
        if let Err(e) = written {
            drop(file);
            let _ = self.sftp.unlink(target);
            return Err(e);
        }
        self.version(path)
    }

    fn version(&self, path: &str) -> Result<FileVersion, String> {
        self.sftp
            .stat(Path::new(path))
            .map(FileVersion::from)
            .map_err(|e| self.error(&format!("Couldn't check {}", file_name(path)), e))
    }

    fn delete_recursive(&self, path: &str) -> Result<(), String> {
        let path = path.trim_end_matches('/');
        let what = format!("Couldn't delete {}", file_name(path));
        let target = remote(path)?;
        let stat = self.sftp.lstat(target).map_err(|e| self.error(&what, e))?;
        if !stat.is_dir() {
            // A link: what it points to stays.
            return self.sftp.unlink(target).map_err(|e| self.error(&what, e));
        }

        // Let the shell delete the folder only if it finds this file in it.
        let proof = format!("{path}/.badami-{:016x}", rand::random::<u64>());
        let flags = OpenFlags::WRITE | OpenFlags::EXCLUSIVE;
        match self.sftp.open_mode(Path::new(&proof), flags, 0o600, OpenType::File) {
            Ok(file) => drop(file),
            // Not writable. Deleting one by one gives the reason, if it fails.
            Err(_) => return self.delete_tree(target, &what),
        }
        match self.shell(Some(&proof), &format!("rm -rf -- {}", shell_quote(path)))? {
            Some(out) if out.exit_code == 0 => Ok(()),
            Some(out) => {
                let _ = self.sftp.unlink(Path::new(&proof));
                Err(format!("{what}: {}", first_line(&out.stderr)))
            }
            None => {
                let _ = self.sftp.unlink(Path::new(&proof));
                self.delete_tree(target, &what)
            }
        }
    }

    /// Slow, one request per file: for when the shell can't be used.
    fn delete_tree(&self, dir: &Path, what: &str) -> Result<(), String> {
        for (name, stat) in self.list(dir).map_err(|e| self.error(what, e))? {
            if let Some(name) = name.to_str() {
                remote(name)?;
            }
            // Not `join`, which lets a name such as "C:x" replace the folder.
            let mut path = dir.as_os_str().to_owned();
            path.push("/");
            path.push(&name);
            let path = Path::new(&path);
            if stat.is_dir() {
                self.delete_tree(path, what)?;
            } else {
                self.sftp.unlink(path).map_err(|e| self.error(what, e))?;
            }
        }
        self.sftp.rmdir(dir).map_err(|e| self.error(what, e))
    }

    /// Replace the content of a file, or create it.
    ///
    /// The new content is first uploaded next to the target and then copied
    /// over it on the server. Losing the connection leaves the old file as it
    /// was, and copying into it keeps its owner, mode and links.
    ///
    /// `on_progress` gets the bytes sent so far and stops the upload by failing.
    fn replace_file(
        &self,
        path: &str,
        source: &mut (impl Read + Seek),
        expected_mtime: Option<u64>,
        on_progress: &mut dyn FnMut(u64) -> Result<(), String>,
    ) -> Result<FileVersion, String> {
        let name = file_name(path);
        let what = format!("Couldn't save {name}");
        let target = remote(path)?;

        let existing = match self.sftp.stat(target) {
            Ok(stat) if stat.is_dir() => return Err(format!("{name} is a folder on the server.")),
            Ok(stat) if !stat.is_file() => return Err(format!("{name} isn't a regular file.")),
            Ok(stat) => Some(stat),
            Err(e) if is_missing(&e) => None,
            Err(e) => return Err(self.error(&what, e)),
        };
        if let Some(expected) = expected_mtime {
            match &existing {
                None => return Err(format!("{FILE_CHANGED} {name} was deleted on the server.")),
                Some(stat) if stat.mtime != Some(expected) => {
                    return Err(format!("{FILE_CHANGED} {name} was changed on the server."));
                }
                Some(_) => {}
            }
        }
        if existing.is_some() {
            // Find out before uploading. Opening alone changes nothing.
            self.sftp
                .open_mode(target, OpenFlags::WRITE, 0, OpenType::File)
                .map_err(|e| self.error(&what, e))?;
        }
        // Also true for a link to a missing file, which copying creates.
        let in_place = existing.is_some() || self.sftp.lstat(target).is_ok();

        let temp = self.upload_temp(path, in_place, source, on_progress)?;
        if !in_place {
            if let Err(e) = self.sftp.rename(Path::new(&temp), target, None) {
                let err = self.error(&what, e);
                let _ = self.sftp.unlink(Path::new(&temp));
                return Err(err);
            }
            return self.version(path);
        }

        const COPIED: &str = "badami-copied";
        let (from, to) = (shell_quote(&temp), shell_quote(path));
        let command = format!("cat < {from} > {to} && echo {COPIED} && rm -f -- {from}");
        match self.shell(Some(&temp), &command) {
            Ok(Some(out)) if out.stdout.contains(COPIED) => {}
            Ok(Some(out)) => {
                let reason = first_line(&out.stderr);
                // Copying needs room for both versions, so it can stop halfway.
                let now = self.sftp.stat(target).ok();
                let untouched = now.as_ref().map(|s| (s.size, s.mtime))
                    == existing.as_ref().map(|s| (s.size, s.mtime));
                if untouched {
                    let _ = self.sftp.unlink(Path::new(&temp));
                    return Err(format!("{what}: {reason}"));
                }
                return Err(incomplete(name, &temp, &reason));
            }
            Ok(None) => {
                // No usable shell to copy with. Keep the uploaded version until the
                // target is complete.
                let direct = source
                    .rewind()
                    .map_err(|e| e.to_string())
                    .and_then(|()| self.sftp.create(target).map_err(|e| self.error(&what, e)))
                    .and_then(|mut file| self.copy_to(source, &mut file, &what, &mut |_| Ok(())));
                if let Err(reason) = direct {
                    return Err(incomplete(name, &temp, &reason));
                }
                let _ = self.sftp.unlink(Path::new(&temp));
            }
            Err(_) => {
                // Without the prefix, after which the UI would try again and
                // take its own finished save for someone else's change.
                return Err(format!(
                    "The connection was lost while {name} was being saved. Reconnect and check the file."
                ));
            }
        }
        self.version(path)
    }

    /// Upload `source` to a new hidden file and return its path.
    fn upload_temp(
        &self,
        path: &str,
        private: bool,
        source: &mut impl Read,
        on_progress: &mut dyn FnMut(u64) -> Result<(), String>,
    ) -> Result<String, String> {
        let what = format!("Couldn't upload {}", file_name(path));
        // A new file is renamed into place and keeps this mode.
        let mode = if private { 0o600 } else { 0o644 };
        let flags = OpenFlags::WRITE | OpenFlags::EXCLUSIVE;
        let temp_name = format!(".badami-{:016x}", rand::random::<u64>());
        let folder = path.rfind('/').map_or("", |at| &path[..=at]);

        let mut temp = format!("{folder}{temp_name}");
        let mut opened = self.sftp.open_mode(Path::new(&temp), flags, mode, OpenType::File);
        if opened.is_err() && private && !ssh_auth::connection_lost(&self.session) {
            // The file can be writable in a folder that is not.
            temp = format!("/tmp/{temp_name}");
            opened = self.sftp.open_mode(Path::new(&temp), flags, mode, OpenType::File);
        }
        let mut file = opened.map_err(|e| self.error(&what, e))?;
        if let Err(e) = self.copy_to(source, &mut file, &what, on_progress) {
            drop(file);
            let _ = self.sftp.unlink(Path::new(&temp));
            return Err(e);
        }
        Ok(temp)
    }

    fn copy_to(
        &self,
        source: &mut impl Read,
        file: &mut ssh2::File,
        what: &str,
        on_progress: &mut dyn FnMut(u64) -> Result<(), String>,
    ) -> Result<(), String> {
        copy_chunks(
            source,
            file,
            |e| format!("Couldn't read the local file: {e}"),
            |e| self.error(what, e),
            on_progress,
        )?;
        file.close().map_err(|e| self.error(what, e))
    }

    fn download(
        &self,
        remote_path: &str,
        local_path: &str,
        on_progress: &mut dyn FnMut(u64, u64) -> Result<(), String>,
    ) -> Result<FileVersion, String> {
        let name = file_name(remote_path);
        let what = format!("Couldn't download {name}");
        let mut remote = self
            .sftp
            .open(remote(remote_path)?)
            .map_err(|e| self.error(&what, e))?;
        let stat = remote.stat().map_err(|e| self.error(&what, e))?;
        if stat.is_dir() {
            return Err(format!("{name} is a folder. Only files can be downloaded."));
        }
        let total = stat.size.unwrap_or(0);
        save_local(local_path, |local| {
            copy_chunks(
                &mut remote,
                local,
                |e| self.error(&what, e),
                |e| format!("Couldn't write the local file: {e}"),
                &mut |done| on_progress(done, total),
            )
        })?;
        Ok(stat.into())
    }
}

fn first_line(stderr: &str) -> &str {
    stderr
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("the server gave no reason")
}

/// The target is partly overwritten, but the new version exists elsewhere.
/// Never starts with `SESSION_LOST`, after which the UI would try again.
fn incomplete(name: &str, temp: &str, reason: &str) -> String {
    let reason = reason.trim_start_matches(SESSION_LOST).trim();
    format!(
        "{name} is incomplete on the server ({}). The full new version is there as {temp}.",
        reason.trim_end_matches('.')
    )
}

/// Copy in chunks, telling read errors and write errors apart.
pub(super) fn copy_chunks(
    from: &mut impl Read,
    to: &mut impl Write,
    read_error: impl Fn(std::io::Error) -> String,
    write_error: impl Fn(std::io::Error) -> String,
    on_progress: &mut dyn FnMut(u64) -> Result<(), String>,
) -> Result<(), String> {
    let mut buf = vec![0u8; CHUNK];
    let mut done = 0u64;
    loop {
        on_progress(done)?;
        let n = from.read(&mut buf).map_err(&read_error)?;
        if n == 0 {
            return Ok(());
        }
        to.write_all(&buf[..n]).map_err(&write_error)?;
        done += n as u64;
    }
}

/// Write a local file through a temporary one, so that a failed download does
/// not destroy the file it was going to replace.
pub(super) fn save_local(
    path: &str,
    write: impl FnOnce(&mut fs::File) -> Result<(), String>,
) -> Result<(), String> {
    let part = format!("{path}.{:08x}.part", rand::random::<u32>());
    let failed = |e: std::io::Error| format!("Couldn't write the local file: {e}");
    let mut file = fs::File::create(&part).map_err(failed)?;
    let result = write(&mut file).and_then(|()| {
        drop(file);
        fs::rename(&part, path).map_err(failed)
    });
    if result.is_err() {
        let _ = fs::remove_file(&part);
    }
    result
}

// ── Transfers ────────────────────────────────────────────────────────

/// Running SFTP and FTP transfers, so they can be canceled.
#[derive(Default)]
pub struct TransferState {
    running: Mutex<HashMap<String, RunningTransfer>>,
}

struct RunningTransfer {
    session_id: String,
    cancel: Arc<AtomicBool>,
}

impl TransferState {
    pub(super) fn cancel_session(&self, session_id: &str) {
        for transfer in self.running.lock().unwrap().values() {
            if transfer.session_id == session_id {
                transfer.cancel.store(true, Ordering::Relaxed);
            }
        }
    }
}

/// Registered while it exists.
pub(super) struct Transfer {
    app: AppHandle,
    id: String,
    cancel: Arc<AtomicBool>,
    percent: u64,
}

impl Transfer {
    pub fn begin(app: &AppHandle, id: String, session_id: &str) -> Self {
        let cancel = Arc::new(AtomicBool::new(false));
        app.state::<TransferState>().running.lock().unwrap().insert(
            id.clone(),
            RunningTransfer {
                session_id: session_id.to_string(),
                cancel: Arc::clone(&cancel),
            },
        );
        Self {
            app: app.clone(),
            id,
            cancel,
            percent: 0,
        }
    }

    /// Fails once the transfer is canceled.
    pub fn check(&self) -> Result<(), String> {
        if self.cancel.load(Ordering::Relaxed) {
            return Err(format!("{CANCELED} The transfer was canceled."));
        }
        Ok(())
    }

    pub fn progress(&mut self, done: u64, total: u64) -> Result<(), String> {
        self.check()?;
        let percent = (done * 100).checked_div(total).unwrap_or(0).min(100);
        if percent != self.percent {
            self.percent = percent;
            let _ = self.app.emit(
                &format!("transfer-progress-{}", self.id),
                serde_json::json!({ "progress": percent }),
            );
        }
        Ok(())
    }
}

impl Drop for Transfer {
    fn drop(&mut self) {
        let state = self.app.state::<TransferState>();
        state.running.lock().unwrap().remove(&self.id);
    }
}

/// Stop a running transfer. It fails with a `CANCELED:` error shortly after.
#[tauri::command]
pub fn cancel_transfer(app: AppHandle, transfer_id: String) {
    let state = app.state::<TransferState>();
    let running = state.running.lock().unwrap();
    if let Some(transfer) = running.get(&transfer_id) {
        transfer.cancel.store(true, Ordering::Relaxed);
    }
}

/// Run `work` on the session's transfer connection, one transfer at a time.
async fn with_transfer<T: Send + 'static>(
    app: AppHandle,
    session_id: String,
    transfer_id: String,
    work: impl FnOnce(&SftpConn, &mut Transfer) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let session = get_session(&app, &session_id)?;
    tokio::task::spawn_blocking(move || {
        let mut transfer = Transfer::begin(&app, transfer_id, &session_id);
        // Not `lock()`: a waiting transfer can be canceled too.
        let mut slot = loop {
            transfer.check()?;
            match session.transfer.try_lock() {
                Ok(slot) => break slot,
                Err(TryLockError::Poisoned(e)) => break e.into_inner(),
                Err(TryLockError::WouldBlock) => thread::sleep(Duration::from_millis(50)),
            }
        };

        if slot.is_none() {
            match session.open_another(&app) {
                Ok(conn) => *slot = Some((conn, Instant::now())),
                Err(_) => {
                    // Some servers allow one connection per user: share it.
                    drop(slot);
                    let (result, dead) = {
                        let conn = lock(&session.conn);
                        let result = work(&conn, &mut transfer);
                        let dead = result.as_ref().is_err_and(|e| conn.is_dead(e));
                        (result, dead)
                    };
                    if dead {
                        mark_lost(&app, &session_id, &session);
                    }
                    return result;
                }
            }
        }

        let (conn, used) = slot.as_mut().expect("connected above");
        let result = work(conn, &mut transfer);
        *used = Instant::now();
        if result.as_ref().is_err_and(|e| conn.is_dead(e)) {
            *slot = None;
        }
        // Only this connection is known to be lost, not the session.
        result.map_err(|e| e.trim_start_matches(SESSION_LOST).trim().to_string())
    })
    .await
    .map_err(|e| format!("Task error: {e}"))?
}

/// Download a remote file to a local path, with progress events.
#[tauri::command]
pub async fn sftp_download(
    app: AppHandle,
    session_id: String,
    remote_path: String,
    local_path: String,
    transfer_id: String,
) -> Result<FileVersion, String> {
    with_transfer(app, session_id, transfer_id, move |conn, transfer| {
        conn.download(&remote_path, &local_path, &mut |done, total| {
            transfer.progress(done, total)
        })
    })
    .await
}

/// Upload a local file to a remote path, with progress events.
/// `expected_mtime` works as in `sftp_write_file`.
#[tauri::command]
pub async fn sftp_upload(
    app: AppHandle,
    session_id: String,
    local_path: String,
    remote_path: String,
    transfer_id: String,
    expected_mtime: Option<u64>,
) -> Result<FileVersion, String> {
    with_transfer(app, session_id, transfer_id, move |conn, transfer| {
        let (mut local, total) = open_upload(&local_path)?;
        conn.replace_file(&remote_path, &mut local, expected_mtime, &mut |done| {
            transfer.progress(done, total)
        })
    })
    .await
}

pub(super) fn open_upload(path: &str) -> Result<(fs::File, u64), String> {
    let failed = |e| format!("Couldn't read the local file: {e}");
    let file = fs::File::open(path).map_err(failed)?;
    let meta = file.metadata().map_err(failed)?;
    if meta.is_dir() {
        return Err("Folders can't be uploaded.".into());
    }
    Ok((file, meta.len()))
}

#[derive(Serialize)]
pub struct LocalPath {
    path: String,
    name: String,
    is_dir: bool,
}

/// Look at paths dropped on the window, before uploading them.
#[tauri::command]
pub fn inspect_local_paths(paths: Vec<String>) -> Vec<LocalPath> {
    paths
        .into_iter()
        .map(|path| {
            let local = Path::new(&path);
            LocalPath {
                name: local
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| path.clone()),
                is_dir: local.is_dir(),
                path,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_what_a_shell_would_expand() {
        assert_eq!(shell_quote("a b$(id)`x`"), "'a b$(id)`x`'");
        assert_eq!(shell_quote("it's"), r"'it'\''s'");
        assert_eq!(escape_glob(r"a*[b]?\"), r"a\*\[b]\?\\");
    }

    #[test]
    fn takes_only_a_whole_line_for_the_shell_marker() {
        assert_eq!(after_marker("Welcome\r\nbadami-shell\r\na\nb"), Some("a\nb"));
        assert_eq!(after_marker("badami-shell\n"), Some(""));
        // cmd.exe
        assert_eq!(after_marker("badami-shell; rm -rf -- '/C:/x'\r\n"), None);
        assert_eq!(after_marker("badami-shell \r\n"), None);
        assert_eq!(after_marker("badami-shell"), None);
    }

    #[test]
    fn failed_download_keeps_the_old_file() {
        let dir = std::env::temp_dir().join(format!("badami-save-{:x}", rand::random::<u64>()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("a.txt");
        fs::write(&path, "old").unwrap();
        let path = path.to_str().unwrap();

        let failed = save_local(path, |file| {
            file.write_all(b"ne").unwrap();
            Err("lost".into())
        });
        assert_eq!(failed, Err("lost".into()));
        assert_eq!(fs::read_to_string(path).unwrap(), "old");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);

        save_local(path, |file| file.write_all(b"new").map_err(|e| e.to_string())).unwrap();
        assert_eq!(fs::read_to_string(path).unwrap(), "new");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(&dir).unwrap();
    }
}

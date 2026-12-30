use base64::Engine;
use bytesize::ByteSize;
use serde::Serialize;
use ssh2::{ErrorCode, FileStat, OpenFlags, OpenType, Session, Sftp};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex, MutexGuard, TryLockError,
};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

#[cfg(any(test, windows))]
#[path = "sftp_wire.rs"]
mod wire;
#[path = "sftp_script.rs"]
mod sftp_script;
#[path = "sftp_jobs.rs"]
pub mod jobs;
#[path = "sftp_folders.rs"]
pub mod folders;
use sftp_script::{shell_quote, Leftover};
use super::ssh_auth::{self, SshLogin, SESSION_LOST};

/// Prefixes the UI recognizes, see `src/lib/remoteFiles.ts`.
const FILE_CHANGED: &str = "FILE_CHANGED:";
pub(super) const FILE_EXISTS: &str = "FILE_EXISTS:";
/// The user stopped the transfer, see `src/hooks/useFileManager.ts`.
const CANCELED: &str = "CANCELED:";

// Use an idle connection this often, so neither side drops it unnoticed.
const DEFAULT_KEEPALIVE_SECS: u32 = 60;
const HOUSEKEEPING_INTERVAL: Duration = Duration::from_secs(5);
// Close an extra connection after this long without work.
const SIDE_IDLE: Duration = Duration::from_secs(30);
const MAX_SIDE_IDLE: usize = 2;
// Check an extra connection before using it again after this long.
const SIDE_FRESH: Duration = Duration::from_secs(5);
// Limit for each call while browsing, where someone is waiting.
const BROWSE_TIMEOUT_MS: u32 = 15_000;
const PROBE_TIMEOUT_MS: u32 = 5_000;
// When to try to remove what a lost connection left on the server.
const CLEAN_UP_WAITS: [u64; 6] = [0, 5, 30, 60, 120, 300];
const MAX_TEXT_FILE: u64 = 10 * 1024 * 1024;
const MAX_IMAGE: u64 = 15 * 1024 * 1024;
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
    /// Permission bits, when known.
    pub mode: Option<u32>,
    /// A name when the server tells it, else the number.
    pub owner: String,
    pub group: String,
    pub modified_at: String,
    /// Seconds since 1970, 0 when unknown.
    pub modified: u64,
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
pub(super) struct SftpConn {
    // Before `session`, so it is closed first.
    pub(super) sftp: Sftp,
    pub(super) session: Session,
    user: String,
    accounts: RefCell<Option<Accounts>>,
    /// Whether there is a usable shell, once someone asked.
    pub(super) shell: Cell<Option<bool>>,
    /// What this connection couldn't remove because it was lost.
    leftovers: RefCell<Vec<Leftover>>,
}

impl SftpConn {
    pub(super) fn open(
        login: &SshLogin,
        verify: impl FnOnce(&Session) -> Result<(), String>,
    ) -> Result<Self, String> {
        let session = ssh_auth::open_session(login, verify)?;
        let sftp = session
            .sftp()
            .map_err(|e| format!("SFTP subsystem error: {e}"))?;
        Ok(Self {
            sftp,
            session,
            user: login.username.clone(),
            accounts: RefCell::new(None),
            shell: Cell::new(None),
            leftovers: RefCell::new(Vec::new()),
        })
    }

    /// Describe the remote call that just failed.
    pub(super) fn error(&self, what: &str, err: impl Into<std::io::Error>) -> String {
        use std::io::ErrorKind::*;
        let err = err.into();
        if matches!(err.kind(), TimedOut | BrokenPipe | UnexpectedEof | ConnectionReset | NotConnected)
            || ssh_auth::connection_lost(&self.session)
        {
            return self.lost_error();
        }
        format!("{what}: {}", self.explain(&err.to_string()))
    }

    pub(super) fn lost_error(&self) -> String {
        // Closing handles would otherwise wait for the dead connection.
        self.session.set_timeout(1);
        format!("{SESSION_LOST} The connection to the server was lost.")
    }

    /// The server's reason, with what it means for the user.
    pub(super) fn explain(&self, reason: &str) -> String {
        let lower = reason.to_lowercase();
        let has = |text: &str| lower.contains(text);
        if has("permission denied") || has("operation not permitted") {
            format!("{reason}. The user {} has no permission for this.", self.user)
        } else if has("no space left") || has("quota exceeded") {
            format!("{reason}. The disk of the server is full.")
        } else if lower == "failure" || lower == "sftp protocol error" {
            "the server refused without giving a reason".into()
        } else {
            reason.into()
        }
    }

    /// Like `error`, for a call that changes the content of `folder`. ssh2 hides
    /// the reason of some of them. Making a file there fails for the same one.
    pub(super) fn folder_error(&self, what: &str, folder: &str, err: ssh2::Error) -> String {
        const HIDDEN: ErrorCode = ErrorCode::Session(-31);
        if err.code() == HIDDEN && !ssh_auth::connection_lost(&self.session) {
            let probe = format!("{folder}/.badami-{:016x}", rand::random::<u64>());
            match self.create_empty(&probe) {
                Ok(()) => drop(self.sftp.unlink(Path::new(&probe))),
                Err(e) => return self.error(what, e),
            }
        }
        self.error(what, err)
    }

    pub(super) fn create_empty(&self, path: &str) -> Result<(), ssh2::Error> {
        let flags = OpenFlags::WRITE | OpenFlags::EXCLUSIVE;
        let path = Path::new(path);
        self.sftp.open_mode(path, flags, 0o600, OpenType::File).map(drop)
    }

    /// Whether the server still answers.
    pub(super) fn answers(&self) -> bool {
        match self.sftp.stat(Path::new(".")) {
            Err(_) => !ssh_auth::connection_lost(&self.session),
            Ok(_) => true,
        }
    }

    fn answers_quickly(&self) -> bool {
        let limit = self.session.timeout();
        self.session.set_timeout(PROBE_TIMEOUT_MS);
        let answers = self.answers();
        self.session.set_timeout(limit);
        answers
    }

    /// Whether the call that just failed left this connection unusable.
    fn is_dead(&self, err: &str) -> bool {
        is_lost(err) || ssh_auth::connection_lost(&self.session)
    }

    /// Remove a temporary file, if need be over another connection.
    fn discard(&self, temp: &str) {
        if self.sftp.unlink(Path::new(temp)).is_err() && ssh_auth::connection_lost(&self.session) {
            self.leftovers.borrow_mut().push(Leftover::File(temp.into()));
        }
    }
    fn read_path(&self, path: &Path, link: bool) -> Result<PathBuf, ssh2::Error> {
        #[cfg(windows)]
        {
            wire::read_path(self, path, link)
        }
        #[cfg(not(windows))]
        {
            if link { self.sftp.readlink(path) } else { self.sftp.realpath(path) }
        }
    }

    /// Entries with the names as the server sent them.
    pub(super) fn list(&self, dir: &Path) -> Result<Vec<(PathBuf, FileStat)>, ssh2::Error> {
        self.list_up_to(dir, usize::MAX).map(Option::unwrap_or_default)
    }

    /// Like `list`, but `None` when there are more than `max`.
    /// `Sftp::readdir` joins names to the folder, where Windows takes a
    /// backslash for a separator.
    #[cfg(windows)]
    fn list_up_to(&self, dir: &Path, max: usize) -> Result<Option<Vec<(PathBuf, FileStat)>>, ssh2::Error> {
        wire::list(self, dir, max)
    }

    #[cfg(not(windows))]
    fn list_up_to(
        &self,
        dir: &Path,
        max: usize,
    ) -> Result<Option<Vec<(PathBuf, FileStat)>>, ssh2::Error> {
        // libssh2 ends a listing with "file error".
        const END: ErrorCode = ErrorCode::Session(-16);
        let mut handle = self.sftp.opendir(dir)?;
        let mut entries = Vec::new();
        loop {
            match handle.readdir() {
                Ok((name, _)) if name == Path::new(".") || name == Path::new("..") => {}
                Ok(_) if entries.len() == max => return Ok(None),
                Ok((mut name, stat)) => {
                    // Each comes in a buffer of 4 KB.
                    name.shrink_to_fit();
                    entries.push((name, stat));
                }
                Err(e) if e.code() == END => return Ok(Some(entries)),
                Err(e) => return Err(e),
            }
        }
    }
}

/// Names of the server's users and groups. SFTP only tells the numbers.
#[derive(Default)]
struct Accounts {
    users: HashMap<u32, String>,
    groups: HashMap<u32, String>,
}

/// From the format of `/etc/passwd` and `/etc/group`.
fn parse_accounts(text: &str) -> HashMap<u32, String> {
    let mut names = HashMap::new();
    for line in text.lines() {
        let mut fields = line.split(':');
        if let (Some(name), Some(id)) = (fields.next(), fields.nth(1)) {
            if let Ok(id) = id.parse() {
                // Of several names for one id, tools show the first.
                names.entry(id).or_insert_with(|| name.to_string());
            }
        }
    }
    names
}

impl SftpConn {
    /// Names of the owner and group.
    pub(super) fn owner(&self, stat: &FileStat) -> (String, String) {
        let mut accounts = self.accounts.borrow_mut();
        let accounts = accounts.get_or_insert_with(|| {
            let read = |path: &str| {
                let mut text = Vec::new();
                // Both are missing where SFTP is locked into a folder.
                if let Ok(file) = self.sftp.open(path) {
                    let _ = file.take(MAX_TEXT_FILE).read_to_end(&mut text);
                }
                parse_accounts(&String::from_utf8_lossy(&text))
            };
            Accounts {
                users: read("/etc/passwd"),
                groups: read("/etc/group"),
            }
        });
        let name = |names: &HashMap<u32, String>, id: Option<u32>| match id {
            Some(id) => names.get(&id).cloned().unwrap_or_else(|| id.to_string()),
            None => String::new(),
        };
        (name(&accounts.users, stat.uid), name(&accounts.groups, stat.gid))
    }

    pub(super) fn entry(&self, path: String, stat: &FileStat) -> FileEntry {
        let (owner, group) = self.owner(stat);
        file_entry(path, stat, owner, group)
    }
}

/// A remote path to pass to `ssh2`, which on Windows turns each backslash into
/// a slash and would so reach another file.
pub(super) fn remote(path: &str) -> Result<&Path, String> {
    if cfg!(windows) && path.contains('\\') {
        return Err(format!(
            "{} has a backslash in its path, which isn't supported on Windows.",
            file_name(path)
        ));
    }
    // A nul is never a real path byte. Listings tag unaddressable names
    // with it so they cannot accidentally address a genuine U+FFFD name.
    if path.contains('\0') {
        return Err(format!(
            "{} has characters in its path that aren't UTF-8. Rename it in the terminal first.",
            file_name(path).trim_end_matches('\0')
        ));
    }
    Ok(Path::new(path))
}

pub(super) fn is_lost(err: &str) -> bool {
    err.starts_with(SESSION_LOST)
}

/// For work that must not run again after reconnecting.
pub(super) fn without_lost(err: String) -> String {
    err.trim_start_matches(SESSION_LOST).trim().to_string()
}

pub(super) fn is_missing(err: &ssh2::Error) -> bool {
    // No such file, no such path.
    matches!(err.code(), ErrorCode::SFTP(2 | 10))
}

type Open = dyn Fn() -> Result<SftpConn, String> + Send + Sync;

pub(super) struct SftpSession {
    /// Opens another connection with the same login.
    open: Arc<Open>,
    /// For browsing and small files: nothing that takes long.
    conn: Mutex<SftpConn>,
    /// `conn` is dead. Whoever waits for it can stop.
    lost: AtomicBool,
    /// Unused connections for long work, with when they became so.
    idle: Mutex<Vec<(SftpConn, Instant)>>,
    /// Held by the running transfer. The others wait their turn.
    transfers: Mutex<()>,
}

impl SftpSession {
    pub(super) fn connect(open: Arc<Open>) -> Result<Self, String> {
        let conn = open()?;
        conn.session.set_timeout(BROWSE_TIMEOUT_MS);
        Ok(Self {
            open,
            conn: Mutex::new(conn),
            lost: AtomicBool::new(false),
            idle: Mutex::new(Vec::new()),
            transfers: Mutex::new(()),
        })
    }

    fn open_another(&self) -> Result<SftpConn, String> {
        (self.open)()
    }

    fn is_lost(&self) -> bool {
        self.lost.load(Ordering::Relaxed)
    }

    /// Run `work` on the browsing connection.
    pub(super) fn browse<T>(
        &self,
        work: impl FnOnce(&SftpConn) -> Result<T, String>,
    ) -> Result<T, String> {
        self.browse_locked(lock(&self.conn), work)
    }

    fn browse_locked<T>(
        &self,
        conn: MutexGuard<SftpConn>,
        work: impl FnOnce(&SftpConn) -> Result<T, String>,
    ) -> Result<T, String> {
        if self.is_lost() {
            return Err(conn.lost_error());
        }
        let result = work(&conn);
        if result.as_ref().is_err_and(|e| conn.is_dead(e)) {
            self.lost.store(true, Ordering::Relaxed);
            self.clean_up(conn.leftovers.take());
        }
        if self.is_lost() {
            Err(conn.lost_error())
        } else {
            result
        }
    }

    /// Run long `work` on a connection of its own, so browsing keeps working.
    /// Only fails with `SESSION_LOST` when the whole session is lost.
    pub(super) fn side<T>(
        &self,
        transfer: &Transfer,
        work: impl FnOnce(&SftpConn) -> Result<T, String>,
    ) -> Result<T, String> {
        transfer.check()?;
        if self.is_lost() {
            return Err(format!("{SESSION_LOST} The connection to the server was lost."));
        }
        let conn = self.take_idle().map_or_else(|| self.open_another(), Ok)?;
        transfer.check()?;
        let result = work(&conn);
        if !result.as_ref().is_err_and(|e| conn.is_dead(e)) {
            let mut idle = lock(&self.idle);
            if idle.len() < MAX_SIDE_IDLE {
                idle.push((conn, Instant::now()));
            }
            return result;
        }
        self.clean_up(conn.leftovers.take());
        if self.still_answers() {
            return result.map_err(without_lost);
        }
        // Preserve a recovery path if publication had already started.
        result.map_err(|err| if is_lost(&err) { conn.lost_error() } else { err })
    }

    /// Like `side`, but one after another.
    fn transfer<T>(
        &self,
        transfer: &Transfer,
        work: impl FnOnce(&SftpConn) -> Result<T, String>,
    ) -> Result<T, String> {
        let _turn = transfer.wait_for(&self.transfers)?;
        self.side(transfer, work)
    }

    fn take_idle(&self) -> Option<SftpConn> {
        loop {
            let (conn, since) = lock(&self.idle).pop()?;
            if since.elapsed() < SIDE_FRESH || conn.answers_quickly() {
                return Some(conn);
            }
            conn.session.set_timeout(1);
        }
    }

    /// Check the browsing connection after another one was lost.
    fn still_answers(&self) -> bool {
        // When it is in use, its user finds out.
        if let Ok(conn) = self.conn.try_lock() {
            if !self.is_lost() && !conn.answers_quickly() {
                conn.session.set_timeout(1);
                self.lost.store(true, Ordering::Relaxed);
            }
        }
        !self.is_lost()
    }

    /// Remove private upload staging files once the server is reachable.
    fn clean_up(&self, leftovers: Vec<Leftover>) {
        if leftovers.is_empty() {
            return;
        }
        let open = Arc::clone(&self.open);
        thread::spawn(move || {
            let mut remaining = leftovers;
            for wait in CLEAN_UP_WAITS {
                thread::sleep(Duration::from_secs(wait));
                if let Ok(conn) = open() {
                    remaining.retain(|leftover| !conn.remove(leftover));
                    if remaining.is_empty() {
                        return;
                    }
                }
            }
        });
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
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
    app.state::<TransferState>().cancel_session(session_id);
    emit_status(app, session_id, Some("The connection to the server was lost."));
}

/// Run `work` with a session, on a blocking thread.
async fn with_session<T: Send + 'static>(
    app: AppHandle,
    session_id: String,
    work: impl FnOnce(&SftpSession) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let session = get_session(&app, &session_id)?;
    tokio::task::spawn_blocking(move || {
        let result = work(&session);
        if session.is_lost() {
            mark_lost(&app, &session_id, &session);
        }
        result
    })
    .await
    .map_err(|e| format!("Task error: {e}"))?
}

/// Run `work` on the session's browsing connection.
async fn with_conn<T: Send + 'static>(
    app: AppHandle,
    session_id: String,
    work: impl FnOnce(&SftpConn) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    with_session(app, session_id, move |session| session.browse(work)).await
}

/// Run long `work` on another connection. `cancel_transfer` stops it.
pub(super) async fn with_side<T: Send + 'static>(
    app: AppHandle,
    session_id: String,
    task_id: Option<String>,
    work: impl FnOnce(&SftpConn, &Transfer) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    // Registered right away, so that it can be canceled from the start.
    let id = task_id.unwrap_or_else(|| format!("work-{:032x}", rand::random::<u128>()));
    let transfer = Transfer::begin(&app, id, &session_id);
    with_session(app, session_id, move |session| {
        session.side(&transfer, |conn| work(conn, &transfer))
    })
    .await
}
/// Connect and periodically check the browsing connection.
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
    let session = tokio::task::spawn_blocking(move || {
        let open = move || {
            SftpConn::open(&login, |session| {
                super::ssh_host_key::verify(&task_app, session, &login.host, login.port)
            })
        };
        SftpSession::connect(Arc::new(open)).map(Arc::new)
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

            if let Ok(mut idle) = session.idle.try_lock() {
                idle.retain(|(_, used)| used.elapsed() <= SIDE_IDLE);
            }

            if last_check.elapsed() >= interval {
                // A real request: SSH keepalives go unanswered on a dead
                // connection without anyone noticing.
                if !session.still_answers() {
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
        let special = mode & (1 << (9 + shift / 3)) != 0;
        s.push(match (special, bits & 1 != 0, shift == 0) {
            (true, true, true) => 't',
            (true, false, true) => 'T',
            (true, true, false) => 's',
            (true, false, false) => 'S',
            (false, true, _) => 'x',
            (false, false, _) => '-',
        });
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

fn parent_dir(path: &str) -> &str {
    path.rsplit_once('/').map_or(".", |(dir, _)| if dir.is_empty() { "/" } else { dir })
}

fn file_entry(path: String, stat: &FileStat, owner: String, group: String) -> FileEntry {
    let name = file_name(&path).trim_end_matches('\0').to_owned();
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
        owner,
        group,
        mode: stat.perm.map(|m| m & 0o7777),
        modified: stat.mtime.unwrap_or(0),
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
    let id = format!("list-{:032x}", rand::random::<u128>());
    let transfer = Transfer::begin(&app, id, &session_id);
    with_session(app, session_id, move |session| list_entries(session, &path, &transfer)).await
}

fn list_entries(session: &SftpSession, path: &str, transfer: &Transfer) -> Result<Vec<FileEntry>, String> {
    let list = |conn: &SftpConn, max| -> Result<Option<Vec<FileEntry>>, String> {
        let Some(entries) = conn.list_up_to(remote(path)?, max)
            .map_err(|e| conn.error(&format!("Couldn't open {path}"), e))? else {
            return Ok(None);
        };
        let base = path.trim_end_matches('/');
        entries.into_iter().map(|(name, stat)| {
            transfer.check()?;
            let display = name.to_string_lossy();
            if display.is_empty() || display.contains('/') {
                return Err("The server returned an invalid file name.".into());
            }
            let mut entry = conn.entry(format!("{base}/{display}"), &stat);
            if name.to_str().is_none() {
                entry.path.push('\0');
            }
            Ok(entry)
        }).collect::<Result<Vec<_>, String>>().map(Some)
    };
    // Bound time holding the browsing connection even over a slow WAN.
    let mut result = match session.browse(|conn| list(conn, 512))? {
        Some(entries) => entries,
        None => session.side(transfer, |conn| list(conn, usize::MAX))?.unwrap_or_default(),
    };
    result.sort_by_cached_key(|e| (e.kind != "directory", e.name.to_lowercase()));
    Ok(result)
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
            .map_err(|e| conn.folder_error("Couldn't delete the file", parent_dir(&path), e))
    })
    .await
}

/// Delete a remote directory (must be empty).
#[tauri::command]
pub async fn sftp_rmdir(app: AppHandle, session_id: String, path: String) -> Result<(), String> {
    with_conn(app, session_id, move |conn| {
        let err = match conn.sftp.rmdir(remote(&path)?) {
            Ok(()) => return Ok(()),
            Err(e) => conn.folder_error("Couldn't delete the folder", parent_dir(&path), e),
        };
        if is_lost(&err) {
            return Err(err);
        }
        match conn.list_up_to(Path::new(&path), 0) {
            Ok(None) => {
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
    with_side(app, session_id, None, move |conn, transfer| conn.delete_recursive(&path, transfer)).await
}

/// Read a remote text file.
#[tauri::command]
pub async fn sftp_read_file(
    app: AppHandle,
    session_id: String,
    path: String,
) -> Result<RemoteFile, String> {
    with_side(app, session_id, None, move |conn, _| conn.read_text(&path)).await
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
    with_side(app, session_id, None, move |conn, transfer| {
        let mut source = std::io::Cursor::new(content.as_bytes());
        conn.replace_file(&path, &mut source, expected_mtime, &mut |_| transfer.check())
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
    with_side(app, session_id, None, move |conn, _| {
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
        Ok(conn.entry(path, &stat))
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
    task_id: Option<String>,
) -> Result<Vec<FileEntry>, String> {
    with_side(app, session_id, task_id, move |conn, transfer| {
        let depth = if recursive { "" } else { "-maxdepth 1" };
        let max = max_results.unwrap_or(200).min(20_000) as usize;
        remote(&base_path)?;
        let body = format!(
            "find -H {} -mindepth 1 {depth} -iname {} -print0",
            sftp_script::path_arg(&base_path),
            shell_quote(&format!("*{}*", escape_glob(&query))),
        );
        let script = sftp_script::Script { body: &body, limit: Some((0, max)) };
        let out = conn.script(&script, transfer)?
            .ok_or("Searching needs shell access, which this server doesn't allow.")?;
        if !out.limited && out.code != 0 && out.stdout.is_empty() {
            return Err(conn.script_error("Couldn't search", &out));
        }
        let mut entries = Vec::new();
        for bytes in out.stdout.split_inclusive(|b| *b == 0).take(max) {
            transfer.check()?;
            let Some(bytes) = bytes.strip_suffix(&[0]) else { break };
            let path = String::from_utf8_lossy(bytes);
            #[cfg(unix)]
            let raw = Path::new(<std::ffi::OsStr as std::os::unix::ffi::OsStrExt>::from_bytes(bytes));
            #[cfg(not(unix))]
            if matches!(path, std::borrow::Cow::Owned(_)) || path.contains('\\') {
                // The Windows ssh2 path API cannot inspect these bytes.
                continue;
            }
            #[cfg(not(unix))]
            let raw = remote(&path)?;
            match conn.sftp.lstat(raw) {
                Ok(stat) => {
                    let invalid = matches!(path, std::borrow::Cow::Owned(_));
                    let mut entry = conn.entry(path.into_owned(), &stat);
                    if invalid {
                        entry.path.push('\0');
                    }
                    entries.push(entry);
                }
                Err(e) if is_missing(&e) => {}
                Err(e) => return Err(conn.error("Couldn't inspect the search result", e)),
            }
        }
        Ok(entries)
    })
    .await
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

    fn regular(&self, path: &str, what: &str) -> Result<(), String> {
        let stat = self.sftp.stat(remote(path)?).map_err(|e| self.error(what, e))?;
        if stat.is_dir() {
            Err(format!("{} is a folder.", file_name(path)))
        } else if !stat.is_file() {
            Err(format!("{} isn't a regular file.", file_name(path)))
        } else {
            Ok(())
        }
    }

    fn read_text(&self, path: &str) -> Result<RemoteFile, String> {
        let name = file_name(path);
        let what = format!("Couldn't open {name}");
        self.regular(path, &what)?;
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

    fn delete_recursive(&self, path: &str, transfer: &Transfer) -> Result<(), String> {
        let path = path.trim_end_matches('/');
        if matches!(path.rsplit('/').next(), None | Some("" | "." | "..")) {
            return Err(format!("Refusing to delete {path}."));
        }
        let what = format!("Couldn't delete {}", file_name(path));
        let target = remote(path)?;
        let stat = self.sftp.lstat(target).map_err(|e| self.error(&what, e))?;
        if !stat.is_dir() {
            // A link: what it points to stays.
            return self.sftp.unlink(target).map_err(|e| self.folder_error(&what, parent_dir(path), e));
        }

        let body = format!("rm -rf -- {}", sftp_script::path_arg(path));
        let script = sftp_script::Script { body: &body, limit: None };
        match self.script(&script, transfer)? {
            Some(out) if out.code == 0 => Ok(()),
            Some(out) => Err(self.script_error(&what, &out)),
            None => self.delete_tree(target, &what, transfer),
        }
    }

    /// Slow, one request per file: for when the shell can't be used.
    fn delete_tree(&self, dir: &Path, what: &str, transfer: &Transfer) -> Result<(), String> {
        for (name, stat) in self.list(dir).map_err(|e| self.error(what, e))? {
            transfer.check()?;
            if name.components().count() != 1 || name.file_name() != Some(name.as_os_str()) {
                return Err("The server returned an invalid file name.".into());
            }
            if let Some(name) = name.to_str() {
                remote(name)?;
            }
            // Not `join`, which lets a name such as "C:x" replace the folder.
            let mut path = dir.as_os_str().to_owned();
            path.push("/");
            path.push(&name);
            let path = Path::new(&path);
            if stat.is_dir() {
                self.delete_tree(path, what, transfer)?;
            } else {
                self.sftp.unlink(path).map_err(|e| self.error(what, e))?;
            }
        }
        self.sftp.rmdir(dir).map_err(|e| self.error(what, e))
    }

    /// Replace the content of a file, or create it.
    ///
    /// Stage the whole upload before writing the existing inode. Renaming over
    /// it would detach hard links and bind mounts and lose its ACLs and owner.
    ///
    /// `on_progress` gets the bytes sent so far and stops the upload by failing.
    fn replace_file(
        &self,
        path: &str,
        source: &mut impl Read,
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
        let in_place = existing.is_some() || match self.sftp.lstat(target) {
            Ok(s) => s.file_type().is_symlink(),
            Err(e) if is_missing(&e) => false,
            Err(e) => return Err(self.error(&what, e)),
        };
        let temp = self.upload_temp(path, in_place, source, on_progress)?;
        let staged = Path::new(&temp);
        let mut copying = false;
        let result = (|| {
            if !in_place {
                return self.sftp
                    .rename(staged, target, Some(ssh2::RenameFlags::empty()))
                    .map_err(|e| self.error(&what, e));
            }
            let size = self.sftp.stat(staged)
                .map_err(|e| self.error(&what, e))?.size.unwrap_or(0);
            let shell = self.has_shell()?;
            on_progress(size)?;
            if existing.is_some() {
                let mut handle = self.sftp
                    .open_mode(target, OpenFlags::WRITE, 0, OpenType::File)
                    .map_err(|e| {
                        if expected_mtime.is_some() && is_missing(&e) {
                            format!("{FILE_CHANGED} {name} was deleted during the upload.")
                        } else {
                            self.error(&what, e)
                        }
                    })?;
                if let Ok(space) = handle.statvfs() {
                    if space.f_bavail.saturating_mul(space.f_frsize) < size {
                        return Err(format!("{what}: the disk of the server is full."));
                    }
                }
                let stat = handle.stat().map_err(|e| self.error(&what, e))?;
                if !stat.is_file() || expected_mtime.is_some_and(|time| stat.mtime != Some(time)) {
                    return Err(format!("{FILE_CHANGED} {name} changed during the upload."));
                }
            }
            if shell {
                let body = format!("exec cat < {} > {}", shell_quote(&temp), shell_quote(path));
                let script = sftp_script::Script { body: &body, limit: None };
                copying = true;
                let out = self.script_while(&script, || on_progress(size))?;
                if out.code != 0 {
                    return Err(self.script_error(&what, &out));
                }
            } else {
                // Forced internal-sftp: copy from the complete staging file.
                let mut from = self.sftp.open(staged).map_err(|e| self.error(&what, e))?;
                copying = true;
                let mut to = self.sftp.create(target).map_err(|e| self.error(&what, e))?;
                copy_chunks(
                    &mut from, &mut to,
                    |e| self.error(&what, e), |e| self.error(&what, e),
                    &mut |_| on_progress(size),
                )?;
                to.close().map_err(|e| self.error(&what, e))?;
            }
            Ok(())
        })();
        if let Err(reason) = result {
            if copying {
                let prefix = if reason.starts_with(CANCELED) { "CANCELED: " } else { "" };
                let reason = reason.trim_start_matches(SESSION_LOST).trim_start_matches(CANCELED).trim();
                return Err(format!("{prefix}{name} may be incomplete ({reason}). The full new version is at {temp}."));
            }
            self.discard(&temp);
            return Err(reason);
        }
        if in_place {
            self.discard(&temp);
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
        let open = |p: &str| self.sftp.open_mode(Path::new(p), flags, mode, OpenType::File);
        let mut opened = open(&temp);
        let denied = opened.as_ref().is_err_and(|e| {
            matches!(e.code(), ErrorCode::SFTP(3 | 4) | ErrorCode::Session(-31))
        });
        if private && denied
            && !ssh_auth::connection_lost(&self.session)
        {
            // A group-writable file can live in a directory we cannot modify.
            for dir in ["/tmp", "."] {
                temp = format!("{dir}/{temp_name}");
                opened = open(&temp);
                if opened.is_ok() || ssh_auth::connection_lost(&self.session) {
                    break;
                }
            }
        }
        let mut file = opened.map_err(|e| self.error(&what, e))?;
        if let Err(e) = self.copy_to(source, &mut file, &what, on_progress) {
            let full = !is_lost(&e) && file.statvfs().is_ok_and(|s| s.f_bavail == 0 || s.f_favail == 0);
            drop(file);
            self.discard(&temp);
            return Err(if full { format!("{what}: the disk of the server is full.") } else { e });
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
        self.regular(remote_path, &what)?;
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
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&part).map_err(failed)?;
    let result = write(&mut file).and_then(|()| {
        let old = match fs::metadata(path) {
            Ok(meta) => Some(meta),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(failed(e)),
        };
        if let Some(old) = old {
            #[cfg(unix)]
            {
                use std::os::unix::fs::{fchown, MetadataExt};
                let new = file.metadata().map_err(failed)?;
                if old.uid() != new.uid() || old.gid() != new.gid() {
                    fchown(&file, Some(old.uid()), Some(old.gid())).map_err(failed)?;
                }
            }
            file.set_permissions(old.permissions()).map_err(failed)?;
        }
        file.sync_all().map_err(failed)?;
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
    app: Option<AppHandle>,
    id: String,
    cancel: Arc<AtomicBool>,
    percent: Cell<u64>,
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
            app: Some(app.clone()),
            id,
            cancel,
            percent: Cell::new(0),
        }
    }

    #[cfg(test)]
    fn testing(cancel: Arc<AtomicBool>) -> Self {
        Self { app: None, id: String::new(), cancel, percent: Cell::new(0) }
    }

    fn wait_for<'a, T>(&self, slot: &'a Mutex<T>) -> Result<MutexGuard<'a, T>, String> {
        loop {
            self.check()?;
            match slot.try_lock() {
                Ok(guard) => return Ok(guard),
                Err(TryLockError::Poisoned(e)) => return Ok(e.into_inner()),
                Err(TryLockError::WouldBlock) => thread::sleep(Duration::from_millis(30)),
            }
        }
    }

    /// Fails once the transfer is canceled.
    pub fn check(&self) -> Result<(), String> {
        if self.cancel.load(Ordering::Relaxed) {
            return Err(format!("{CANCELED} The transfer was canceled."));
        }
        Ok(())
    }

    pub fn progress(&self, done: u64, total: u64) -> Result<(), String> {
        self.check()?;
        let percent = done.saturating_mul(100).checked_div(total).unwrap_or(0).min(100);
        if percent != self.percent.replace(percent) {
            let Some(app) = &self.app else { return Ok(()) };
            let _ = app.emit(
                &format!("transfer-progress-{}", self.id),
                serde_json::json!({ "progress": percent }),
            );
        }
        Ok(())
    }
}

impl Drop for Transfer {
    fn drop(&mut self) {
        let Some(app) = &self.app else { return };
        let state = app.state::<TransferState>();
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
    work: impl FnOnce(&SftpConn, &Transfer) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let transfer = Transfer::begin(&app, transfer_id, &session_id);
    with_session(app, session_id, move |session| {
        session.transfer(&transfer, |conn| work(conn, &transfer))
    })
    .await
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
    if !fs::metadata(path).map_err(failed)?.is_file() {
        return Err("Choose a regular file to upload.".into());
    }
    let file = fs::File::open(path).map_err(failed)?;
    let meta = file.metadata().map_err(failed)?;
    Ok((file, meta.len()))
}

#[derive(Serialize)]
pub struct LocalPath {
    path: String,
    name: String,
    is_dir: bool,
    exists: bool,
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
                exists: local.symlink_metadata().is_ok(),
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

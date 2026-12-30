use bytesize::ByteSize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use suppaftp::{FtpError, FtpStream, NativeTlsConnector, NativeTlsFtpStream, Status};
use tauri::{AppHandle, Manager};

use super::sftp::{copy_chunks, open_upload, save_local, FileEntry, Transfer, TransferState};
use super::ssh_auth::{connect_tcp, SESSION_LOST};

// FTP read/write timeout — prevents hanging on a dead connection.
const FTP_TIMEOUT: Duration = Duration::from_secs(30);
// How long to wait for a server's greeting before assuming it expects TLS.
const GREETING_TIMEOUT: Duration = Duration::from_secs(5);
const IMPLICIT_TLS_PORT: u16 = 990;

#[derive(Clone)]
pub struct FtpLogin {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
    pub use_tls: bool,
}

/// Wrapper for plain vs TLS FTP connections.
pub enum FtpConn {
    Plain(FtpStream),
    Tls(NativeTlsFtpStream),
}

// SAFETY: a connection is only used by one thread at a time. The compiler
// can't see it because of the boxed TLS connector.
unsafe impl Send for FtpConn {}

/// Run an expression on whichever variant is active.
macro_rules! on_conn {
    ($conn:expr, $ftp:ident => $body:expr) => {
        match $conn {
            FtpConn::Plain($ftp) => $body,
            FtpConn::Tls($ftp) => $body,
        }
    };
}

impl FtpConn {
    /// Replace a lost connection.
    fn reconnect(&mut self, login: &FtpLogin) -> bool {
        match connect(login) {
            Ok(conn) => {
                *self = conn;
                true
            }
            Err(_) => false,
        }
    }

    fn size(&mut self, path: &str) -> Option<u64> {
        on_conn!(self, ftp => ftp.size(path)).ok().map(|size| size as u64)
    }

    pub fn quit(&mut self) {
        let _ = on_conn!(self, ftp => ftp.quit());
    }
}

struct FtpSession {
    login: FtpLogin,
    conn: Mutex<FtpConn>,
}

impl FtpSession {
    fn lock(&self) -> MutexGuard<'_, FtpConn> {
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// Lock `sessions` only for lookups, never while waiting for a connection.
pub struct FtpState {
    sessions: Mutex<HashMap<String, Arc<FtpSession>>>,
}

impl FtpState {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
        }
    }
}

impl Default for FtpState {
    fn default() -> Self {
        Self::new()
    }
}

/// Describe a failed command.
fn ftp_error(what: &str, err: FtpError) -> String {
    match err {
        FtpError::UnexpectedResponse(r) if r.status != Status::NotAvailable => {
            // The body repeats the status code, as in "550 Permission denied."
            let body = r.as_string().unwrap_or_default();
            format!("{what}: {}", body.trim_start_matches(|c: char| c.is_ascii_digit()).trim())
        }
        // The server hung up, or replies no longer match the commands.
        FtpError::UnexpectedResponse(_) | FtpError::BadResponse => {
            format!("{SESSION_LOST} The server closed the connection.")
        }
        err => format!("{SESSION_LOST} The connection to the server was lost ({err})."),
    }
}

/// Connect and log in.
pub fn connect(login: &FtpLogin) -> Result<FtpConn, String> {
    let timeout = Some(FTP_TIMEOUT);
    let tcp = connect_tcp(&login.host, login.port)?;
    tcp.set_read_timeout(timeout).ok();
    tcp.set_write_timeout(timeout).ok();

    let failed = |e: FtpError| format!("FTP connection failed: {e}");
    let mut conn = if login.use_tls {
        let tls = suppaftp::native_tls::TlsConnector::new()
            .map_err(|e| format!("TLS init failed: {e}"))?;
        let tls = NativeTlsConnector::from(tls);
        // A server that greets first upgrades to TLS on request. One that
        // stays silent expects TLS from the first byte.
        tcp.set_read_timeout(Some(GREETING_TIMEOUT)).ok();
        let implicit =
            login.port == IMPLICIT_TLS_PORT || !matches!(tcp.peek(&mut [0]), Ok(n) if n > 0);
        tcp.set_read_timeout(timeout).ok();
        FtpConn::Tls(if implicit {
            let addr = tcp.peer_addr().map_err(|e| format!("Connection failed: {e}"))?;
            drop(tcp);
            NativeTlsFtpStream::connect_secure_implicit(addr, tls, &login.host).map_err(failed)?
        } else {
            NativeTlsFtpStream::connect_with_stream(tcp)
                .and_then(|ftp| ftp.into_secure(tls, &login.host))
                .map_err(failed)?
        })
    } else {
        FtpConn::Plain(FtpStream::connect_with_stream(tcp).map_err(failed)?)
    };

    on_conn!(&mut conn, ftp => {
        ftp.get_ref().set_read_timeout(timeout).ok();
        ftp.get_ref().set_write_timeout(timeout).ok();
        ftp.login(&login.username, &login.password)
            .map_err(|e| format!("Auth failed: {e}"))?;
        ftp.transfer_type(suppaftp::types::FileType::Binary).map_err(failed)?;
    });

    // Listings and transfers use a second connection, which needs limits too.
    let open_data = move |addr| {
        let tcp = std::net::TcpStream::connect_timeout(&addr, FTP_TIMEOUT)
            .map_err(FtpError::ConnectionError)?;
        tcp.set_read_timeout(timeout).ok();
        tcp.set_write_timeout(timeout).ok();
        Ok(tcp)
    };
    Ok(match conn {
        FtpConn::Plain(ftp) => FtpConn::Plain(ftp.passive_stream_builder(open_data)),
        FtpConn::Tls(ftp) => FtpConn::Tls(ftp.passive_stream_builder(open_data)),
    })
}

fn get_session(app: &AppHandle, session_id: &str) -> Result<Arc<FtpSession>, String> {
    app.state::<FtpState>()
        .sessions
        .lock()
        .unwrap()
        .get(session_id)
        .cloned()
        .ok_or_else(|| format!("{SESSION_LOST} Not connected to the server."))
}

/// Run `work` on the session's connection, on a blocking thread.
async fn with_conn<T: Send + 'static>(
    app: AppHandle,
    session_id: String,
    work: impl FnOnce(&mut FtpConn) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let session = get_session(&app, &session_id)?;
    tokio::task::spawn_blocking(move || work(&mut session.lock()))
        .await
        .map_err(|e| format!("Task error: {e}"))?
}

/// Close a session's connection in the background: it may be busy or dead.
fn close(session: Option<Arc<FtpSession>>) {
    if let Some(session) = session {
        tokio::task::spawn_blocking(move || session.lock().quit());
    }
}

/// Connect to an FTP/FTPS server.
#[tauri::command]
pub async fn ftp_connect(
    app: AppHandle,
    session_id: String,
    host: String,
    port: u16,
    username: String,
    password: Option<String>,
    use_tls: bool,
) -> Result<String, String> {
    let login = FtpLogin {
        host,
        port,
        username,
        password: password.unwrap_or_default(),
        use_tls,
    };
    let session = tokio::task::spawn_blocking(move || {
        connect(&login).map(|conn| {
            Arc::new(FtpSession {
                login,
                conn: Mutex::new(conn),
            })
        })
    })
    .await
    .map_err(|e| format!("Task error: {e}"))??;

    let previous = app
        .state::<FtpState>()
        .sessions
        .lock()
        .unwrap()
        .insert(session_id.clone(), session);
    close(previous);
    Ok(session_id)
}

/// Disconnect an FTP session and cancel its transfers.
#[tauri::command]
pub async fn ftp_disconnect(app: AppHandle, session_id: String) -> Result<(), String> {
    app.state::<TransferState>().cancel_session(&session_id);
    let removed = app
        .state::<FtpState>()
        .sessions
        .lock()
        .unwrap()
        .remove(&session_id);
    close(removed);
    Ok(())
}

/// List directory contents via FTP.
#[tauri::command]
pub async fn ftp_list_dir(
    app: AppHandle,
    session_id: String,
    path: String,
) -> Result<Vec<FileEntry>, String> {
    with_conn(app, session_id, move |conn| {
        let what = format!("Couldn't open {path}");
        let (list, pwd) = on_conn!(conn, ftp => {
            ftp.cwd(&path).map_err(|e| ftp_error(&what, e))?;
            let list = ftp.list(None).map_err(|e| ftp_error(&what, e))?;
            (list, ftp.pwd().unwrap_or(path))
        });
        let mut entries: Vec<FileEntry> = list
            .iter()
            .filter_map(|line| parse_ftp_list_line(line, &pwd))
            .collect();
        entries.sort_by_cached_key(|e| (e.kind != "directory", e.name.to_lowercase()));
        Ok(entries)
    })
    .await
}

/// Create a remote directory via FTP.
#[tauri::command]
pub async fn ftp_mkdir(app: AppHandle, session_id: String, path: String) -> Result<(), String> {
    with_conn(app, session_id, move |conn| {
        on_conn!(conn, ftp => ftp.mkdir(&path))
            .map_err(|e| ftp_error("Couldn't create the folder", e))
    })
    .await
}

/// Rename/move a remote file via FTP.
#[tauri::command]
pub async fn ftp_rename(
    app: AppHandle,
    session_id: String,
    old_path: String,
    new_path: String,
) -> Result<(), String> {
    with_conn(app, session_id, move |conn| {
        on_conn!(conn, ftp => ftp.rename(&old_path, &new_path))
            .map_err(|e| ftp_error("Couldn't rename", e))
    })
    .await
}

/// Delete a remote file via FTP.
#[tauri::command]
pub async fn ftp_delete_file(
    app: AppHandle,
    session_id: String,
    path: String,
) -> Result<(), String> {
    with_conn(app, session_id, move |conn| {
        on_conn!(conn, ftp => ftp.rm(&path)).map_err(|e| ftp_error("Couldn't delete the file", e))
    })
    .await
}

/// Remove a remote directory via FTP.
#[tauri::command]
pub async fn ftp_rmdir(app: AppHandle, session_id: String, path: String) -> Result<(), String> {
    with_conn(app, session_id, move |conn| {
        on_conn!(conn, ftp => ftp.rmdir(&path))
            .map_err(|e| ftp_error("Couldn't delete the folder", e))
    })
    .await
}

/// Run `work` on a connection of its own, so browsing keeps working.
async fn with_transfer(
    app: AppHandle,
    session_id: String,
    transfer_id: String,
    work: impl FnOnce(&FtpLogin, &mut FtpConn, &mut Transfer) -> Result<(), String> + Send + 'static,
) -> Result<(), String> {
    let session = get_session(&app, &session_id)?;
    tokio::task::spawn_blocking(move || {
        let mut transfer = Transfer::begin(&app, transfer_id, &session_id);
        transfer.check()?;
        match connect(&session.login) {
            Ok(mut conn) => {
                let result = work(&session.login, &mut conn, &mut transfer);
                conn.quit();
                // Only this connection is known to be lost, not the session.
                result.map_err(|e| e.trim_start_matches(SESSION_LOST).trim().to_string())
            }
            // Some servers allow one connection per user: share it.
            Err(_) => work(&session.login, &mut session.lock(), &mut transfer),
        }
    })
    .await
    .map_err(|e| format!("Task error: {e}"))?
}

/// Download a file from FTP with progress events.
#[tauri::command]
pub async fn ftp_download(
    app: AppHandle,
    session_id: String,
    remote_path: String,
    local_path: String,
    transfer_id: String,
) -> Result<(), String> {
    with_transfer(app, session_id, transfer_id, move |login, conn, transfer| {
        const FAILED: &str = "Couldn't download the file";
        let size = conn.size(&remote_path);
        save_local(&local_path, |local| {
            let mut received = 0;
            let (copied, finished) = on_conn!(conn, ftp => {
                let mut remote = ftp
                    .retr_as_stream(&remote_path)
                    .map_err(|e| ftp_error(FAILED, e))?;
                let copied = copy_chunks(
                    &mut remote,
                    local,
                    |e| format!("{FAILED}: {e}"),
                    |e| format!("Couldn't write the local file: {e}"),
                    &mut |done| {
                        received = done;
                        transfer.progress(done, size.unwrap_or(0))
                    },
                );
                // Reports a transfer the server cut short.
                (copied, ftp.finalize_retr_stream(remote).map_err(|e| ftp_error(FAILED, e)))
            });
            if finished.as_ref().is_err_and(|e| e.starts_with(SESSION_LOST)) {
                conn.reconnect(login);
                // Only the confirmation is missing, not the file.
                if copied.is_ok() && size == Some(received) {
                    return Ok(());
                }
            }
            copied.and(finished)
        })
    })
    .await
}

/// Upload a file to FTP with progress events.
#[tauri::command]
pub async fn ftp_upload(
    app: AppHandle,
    session_id: String,
    local_path: String,
    remote_path: String,
    transfer_id: String,
) -> Result<(), String> {
    with_transfer(app, session_id, transfer_id, move |login, conn, transfer| {
        const FAILED: &str = "Couldn't upload the file";
        let (mut local, total) = open_upload(&local_path)?;
        let (is_new, copied, finished) = on_conn!(conn, ftp => {
            let is_new = matches!(
                ftp.size(&remote_path),
                Err(FtpError::UnexpectedResponse(r)) if r.status == Status::FileUnavailable
            );
            let mut remote = ftp
                .put_with_stream(&remote_path)
                .map_err(|e| ftp_error(FAILED, e))?;
            let copied = copy_chunks(
                &mut local,
                &mut remote,
                |e| format!("Couldn't read the local file: {e}"),
                |e| format!("{FAILED}: {e}"),
                &mut |done| transfer.progress(done, total),
            );
            let finished = ftp.finalize_put_stream(remote).map_err(|e| ftp_error(FAILED, e));
            (is_new, copied, finished)
        });

        let all_sent = copied.is_ok();
        // Commands on a lost connection would get late replies to earlier ones.
        let lost = finished.as_ref().is_err_and(|e| e.starts_with(SESSION_LOST));
        let Err(e) = copied.and(finished) else {
            return Ok(());
        };
        let usable = !lost || conn.reconnect(login);
        if lost && all_sent {
            // Only the confirmation is missing. Ask before deleting anything.
            match if usable { conn.size(&remote_path) } else { None } {
                Some(size) if size == total => return Ok(()),
                Some(_) => {}
                None => {
                    return Err(format!(
                        "{} The server didn't confirm the upload. Check the file on the server.",
                        with_period(&e)
                    ))
                }
            }
        }
        if usable && is_new && on_conn!(conn, ftp => ftp.rm(&remote_path)).is_ok() {
            Err(e)
        } else {
            // FTP can't replace a file in one step.
            Err(format!(
                "{} The file on the server is incomplete. Upload it again.",
                with_period(&e)
            ))
        }
    })
    .await
}

// ── Helpers ──────────────────────────────────────────────────────────

fn with_period(text: &str) -> String {
    format!("{}.", text.trim_end_matches('.'))
}

/// Parse a Unix-style FTP LIST line into a FileEntry.
fn parse_ftp_list_line(line: &str, parent_path: &str) -> Option<FileEntry> {
    // Unix format: drwxr-xr-x  2 owner group  4096 Jan  1 12:00 filename
    let mut parts = [""; 8];
    let mut rest = line;
    for part in &mut parts {
        rest = rest.trim_start();
        (*part, rest) = rest.split_at(rest.find(char::is_whitespace)?);
    }

    let perms = parts[0];
    let owner = parts[2].to_string();
    let size: u64 = parts[4].parse().unwrap_or(0);

    // One space separates the date from the name, which may contain spaces.
    let name = rest.strip_prefix(' ').unwrap_or(rest);
    if name.is_empty() || name == "." || name == ".." {
        return None;
    }

    // Handle symlinks: "name -> target"
    let display_name = if perms.starts_with('l') {
        name.split_once(" -> ").map_or(name, |(n, _)| n)
    } else {
        name
    }.to_owned();

    let kind = match perms.chars().next()? {
        'd' => "directory",
        'l' => "symlink",
        _ => "file",
    };

    let full_path = if parent_path.ends_with('/') {
        format!("{}{}", parent_path, display_name)
    } else {
        format!("{}/{}", parent_path, display_name)
    };

    // Date part: parts[5..8] e.g. "Jan  1 12:00" or "Jan  1  2024"
    let date_str = format!("{} {} {}", parts[5], parts[6], parts[7]);
    use chrono::{Datelike, NaiveDate, NaiveDateTime, Utc};
    let now = Utc::now();
    let modified = if parts[7].contains(':') {
        let parse = |year| {
            NaiveDateTime::parse_from_str(&format!("{date_str} {year}"), "%b %e %H:%M %Y").ok()
        };
        parse(now.year()).and_then(|d| {
            if d.and_utc() > now + chrono::Duration::days(1) {
                parse(now.year() - 1)
            } else {
                Some(d)
            }
        })
    } else {
        NaiveDate::parse_from_str(&date_str, "%b %e %Y").ok().and_then(|d| d.and_hms_opt(0, 0, 0))
    }.map(|d| d.and_utc().timestamp().max(0) as u64).unwrap_or(0);
    let mode = perms.as_bytes().get(1..10).and_then(|bits| {
        let mut mode = 0;
        for (i, &c) in bits.iter().enumerate() {
            match c {
                b'-' => {}
                b'r' if i % 3 == 0 => mode |= 1 << (8 - i),
                b'w' if i % 3 == 1 => mode |= 1 << (8 - i),
                b'x' | b's' | b'S' | b't' | b'T' if i % 3 == 2 => {
                    if c.is_ascii_lowercase() { mode |= 1 << (8 - i); }
                    if c != b'x' { mode |= 1 << (11 - i / 3); }
                }
                _ => return None,
            }
        }
        Some(mode)
    });

    Some(FileEntry {
        name: display_name.clone(),
        path: full_path,
        size,
        size_formatted: ByteSize(size).to_string(),
        kind: kind.to_string(),
        permissions: perms.to_string(),
        owner,
        group: parts[3].to_owned(),
        modified,
        mode,
        modified_at: date_str,
        is_hidden: display_name.starts_with('.'),
    })
}

#[cfg(test)]
mod tests {
    use super::parse_ftp_list_line;

    #[test]
    fn list_line_keeps_the_exact_name() {
        let line = "-rw-r--r--   1 joe  staff     2 Dec 25 03:07 a  b.txt";
        let entry = parse_ftp_list_line(line, "/srv").unwrap();
        assert_eq!((entry.path.as_str(), entry.size), ("/srv/a  b.txt", 2));
        assert_eq!((entry.group.as_str(), entry.mode), ("staff", Some(0o644)));
        assert!(entry.modified > 0);

        let link = parse_ftp_list_line("lrwxrwxrwx 1 joe staff 4 Jan  1  2024 l -> /etc", "/");
        let link = link.unwrap();
        assert_eq!((link.path.as_str(), link.kind.as_str()), ("/l", "symlink"));

        assert!(parse_ftp_list_line("total 12", "/").is_none());
        assert!(parse_ftp_list_line("drwxr-xr-x 2 joe staff 64 Dec 25 03:07 ..", "/").is_none());
    }
}

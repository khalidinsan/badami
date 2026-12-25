use super::ssh_auth::{self, SshLogin, SESSION_LOST};
use serde::Serialize;
use ssh2::{Channel, ErrorCode, Session};
use std::collections::HashMap;
use std::io::{ErrorKind, Read, Write};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex, MutexGuard,
};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

// Default SSH keepalive interval (seconds of inactivity).
const SSH_KEEPALIVE_SECS: u32 = 15;
// How often the read loop polls when idle. 1ms keeps typing echo snappy
// without burning a full core (we only spin this hard while the session lives).
const READ_POLL_MS: u64 = 1;
// Max bytes drained/emitted per read-loop wake to bound event size.
const READ_BUF_SIZE: usize = 32 * 1024;
// How long a non-blocking write may retry on WouldBlock before giving up.
const WRITE_RETRY_TIMEOUT: Duration = Duration::from_secs(5);
// How long reads may keep failing before the connection counts as lost.
const READ_ERROR_GRACE: Duration = Duration::from_secs(2);
// How much of each output stream of a command is kept.
const EXEC_OUTPUT_LIMIT: usize = 1024 * 1024;
// How long a command may stay silent, and run at all, before we stop waiting.
const EXEC_SILENCE_LIMIT: Duration = Duration::from_secs(5 * 60);
const EXEC_TOTAL_LIMIT: Duration = Duration::from_secs(30 * 60);
pub(super) const EXEC_POLL: Duration = Duration::from_millis(5);

/// A live SSH shell session with a PTY channel.
struct LiveSshSession {
    session: Session,
    channel: Channel,
}

struct SshSession {
    /// Tells the read thread and running commands to stop.
    cancel: AtomicBool,
    live: Mutex<LiveSshSession>,
}

impl SshSession {
    fn lock(&self) -> MutexGuard<'_, LiveSshSession> {
        self.live.lock().unwrap_or_else(|e| e.into_inner())
    }
}

type SessionMap = Arc<Mutex<HashMap<String, Arc<SshSession>>>>;

pub struct SshState {
    sessions: SessionMap,
}

impl SshState {
    pub fn new() -> Self {
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
        }
    }
}

impl Default for SshState {
    fn default() -> Self {
        Self::new()
    }
}

/// libssh2 `LIBSSH2_ERROR_EAGAIN` (-37) — operation would block in non-blocking mode.
fn is_again(err: &ssh2::Error) -> bool {
    // Prefer the typed code; fall back to message for older bindings.
    match err.code() {
        ErrorCode::Session(-37) => true,
        _ => {
            let msg = err.message();
            msg.contains("would block") || msg.contains("EAGAIN")
        }
    }
}

/// True when an I/O error is the non-blocking "try again" signal.
fn io_would_block(err: &std::io::Error) -> bool {
    err.kind() == ErrorKind::WouldBlock
        || err.kind() == ErrorKind::TimedOut
        || err.to_string().contains("would block")
}

fn get_session(app: &AppHandle, session_id: &str) -> Result<Arc<SshSession>, String> {
    app.state::<SshState>()
        .sessions
        .lock()
        .unwrap()
        .get(session_id)
        .cloned()
        .ok_or_else(|| format!("{SESSION_LOST} The SSH session is not connected."))
}

/// Forget a session, unless a newer one has taken over its ID.
fn forget(sessions: &SessionMap, session_id: &str, session: &Arc<SshSession>) {
    let mut sessions = sessions.lock().unwrap();
    if sessions.get(session_id).is_some_and(|s| Arc::ptr_eq(s, session)) {
        sessions.remove(session_id);
    }
}

/// Connect to an SSH server, open a PTY, and start streaming output back
/// to the frontend via Tauri events.
#[tauri::command]
pub async fn ssh_connect(
    app: AppHandle,
    session_id: String,
    host: String,
    port: u16,
    username: String,
    auth_type: String,
    password: Option<String>,
    pem_content: Option<String>,
    passphrase: Option<String>,
    cols: u32,
    rows: u32,
    keepalive_secs: Option<u32>,
) -> Result<String, String> {
    // Clamp to a sane range; treat None/0 as the default.
    let keepalive_interval = match keepalive_secs {
        Some(s) if s > 0 => s.clamp(5, 300),
        _ => SSH_KEEPALIVE_SECS,
    };

    // Stop any existing session with the same ID before starting a new one.
    let state = app.state::<SshState>();
    let previous = state.sessions.lock().unwrap().remove(&session_id);
    if let Some(previous) = previous {
        previous.cancel.store(true, Ordering::SeqCst);
    }

    let login = SshLogin {
        host,
        port,
        username,
        auth_type,
        password,
        pem_content,
        passphrase,
    };
    let verify_app = app.clone();
    let live = tokio::task::spawn_blocking(move || -> Result<LiveSshSession, String> {
        let session = ssh_auth::open_session(&login, |session| {
            crate::commands::ssh_host_key::verify(&verify_app, session, &login.host, login.port)
        })?;

        // want_reply=false: we only need to keep NAT/firewall mappings warm.
        // want_reply=true in non-blocking mode returns EAGAIN mid-flight and
        // previously killed sessions when we treated any Err as fatal.
        session.set_keepalive(false, keepalive_interval);

        // Open a PTY channel
        let mut channel = session
            .channel_session()
            .map_err(|e| format!("Channel error: {}", e))?;

        channel
            .request_pty("xterm-256color", None, Some((cols, rows, 0, 0)))
            .map_err(|e| format!("PTY request failed: {}", e))?;

        channel
            .shell()
            .map_err(|e| format!("Shell request failed: {}", e))?;

        // The interactive path stays non-blocking for the lifetime of the
        // session. Flipping modes races the reader and was a source of
        // spurious "Connection lost".
        session.set_blocking(false);

        Ok(LiveSshSession { session, channel })
    })
    .await
    .map_err(|e| format!("Task error: {}", e))??;

    let sid = session_id;
    let session = Arc::new(SshSession {
        cancel: AtomicBool::new(false),
        live: Mutex::new(live),
    });
    let previous = state
        .sessions
        .lock()
        .unwrap()
        .insert(sid.clone(), Arc::clone(&session));
    if let Some(previous) = previous {
        previous.cancel.store(true, Ordering::SeqCst);
    }

    // Spawn a background thread to read output from the channel and emit events
    let read_sid = sid.clone();
    let read_sessions = Arc::clone(&state.sessions);
    let app_handle = app.clone();
    let keepalive_secs = keepalive_interval;
    thread::spawn(move || {
        let event_name = format!("ssh-output-{}", read_sid);
        let mut buf = vec![0u8; READ_BUF_SIZE];
        // First keepalive check soon after connect, then honor returned seconds.
        let mut next_keepalive = Instant::now() + Duration::from_secs(keepalive_secs.max(5) as u64);

        let mut failing_since: Option<Instant> = None;

        enum Tick {
            /// Coalesced payload ready to emit (may be empty if only keepalive ran).
            Chunk(String),
            Eof,
            Idle,
            Dead(&'static str),
        }

        loop {
            if session.cancel.load(Ordering::SeqCst) {
                break;
            }

            let tick = {
                let mut live = session.lock();

                // Keepalive on a timer — NEVER every poll tick. In non-blocking
                // mode keepalive_send returns EAGAIN when a packet is in flight;
                // that is normal and must not kill the session.
                if Instant::now() >= next_keepalive {
                    match live.session.keepalive_send() {
                        Ok(secs_until_next) => {
                            let wait = (secs_until_next as u64).clamp(1, keepalive_secs.max(5) as u64);
                            next_keepalive = Instant::now() + Duration::from_secs(wait);
                        }
                        Err(ref e) if is_again(e) => {
                            // Packet in flight — retry shortly.
                            next_keepalive = Instant::now() + Duration::from_secs(1);
                        }
                        Err(_) => {
                            // Real failure (socket dead, etc.)
                            // Fall through only if channel also looks dead; a
                            // lone keepalive error while the channel still
                            // reads is rare — treat as soft and back off.
                            next_keepalive = Instant::now() + Duration::from_secs(5);
                        }
                    }
                }

                // Drain as much as is immediately available so a burst of
                // shell output becomes one IPC event instead of dozens.
                let mut acc = Vec::new();
                let mut saw_eof = false;
                let mut fatal: Option<&'static str> = None;

                loop {
                    match live.channel.read(&mut buf) {
                        Ok(0) => {
                            // libssh2 reports EOF as Ok(0) only when channel.eof().
                            saw_eof = true;
                            break;
                        }
                        Ok(n) => {
                            failing_since = None;
                            acc.extend_from_slice(&buf[..n]);
                            // Cap one emit so we release the lock & emit promptly.
                            if acc.len() >= READ_BUF_SIZE {
                                break;
                            }
                        }
                        Err(ref e) if io_would_block(e) => {
                            failing_since = None;
                            break;
                        }
                        Err(ref e)
                            if e.kind() == ErrorKind::ConnectionReset
                                || e.kind() == ErrorKind::BrokenPipe
                                || e.kind() == ErrorKind::ConnectionAborted =>
                        {
                            fatal = Some("Connection reset by peer");
                            break;
                        }
                        Err(_) => {
                            // libssh2 reports a dropped socket as Other, the
                            // same as a transient fault. A fault clears up;
                            // a dropped socket fails every read from now on.
                            if live.channel.eof() {
                                saw_eof = true;
                            } else if failing_since.get_or_insert_with(Instant::now).elapsed()
                                >= READ_ERROR_GRACE
                            {
                                fatal = Some("Connection lost");
                            }
                            break;
                        }
                    }
                }

                if let Some(reason) = fatal {
                    Tick::Dead(reason)
                } else if saw_eof && acc.is_empty() {
                    Tick::Eof
                } else if acc.is_empty() {
                    Tick::Idle
                } else {
                    Tick::Chunk(String::from_utf8_lossy(&acc).into_owned())
                }
            };

            match tick {
                Tick::Eof => {
                    forget(&read_sessions, &read_sid, &session);
                    let _ = app_handle.emit(&event_name, "\r\n[Session ended]\r\n");
                    // Not "disconnected": the shell ended, so don't reconnect.
                    let _ = app_handle.emit(&format!("ssh-status-{}", read_sid), "closed");
                    break;
                }
                Tick::Chunk(data) => {
                    let _ = app_handle.emit(&event_name, &data);
                    // Hot path: don't sleep — immediately try to read more.
                }
                Tick::Idle => {
                    thread::sleep(Duration::from_millis(READ_POLL_MS));
                }
                Tick::Dead(reason) => {
                    forget(&read_sessions, &read_sid, &session);
                    let _ = app_handle.emit(
                        &event_name,
                        &format!("\r\n[{}]\r\n", reason),
                    );
                    let _ = app_handle.emit(
                        &format!("ssh-status-{}", read_sid),
                        "disconnected",
                    );
                    break;
                }
            }
        }
    });

    // Emit initial connected status
    let _ = app.emit(&format!("ssh-status-{}", sid), "connected");

    Ok(sid)
}

/// Write user input to the SSH channel.
///
/// Stays in non-blocking mode for the whole call. Flipping to blocking on
/// every keystroke raced the reader and added multi-ms latency per char.
#[tauri::command]
pub async fn ssh_write(app: AppHandle, session_id: String, data: String) -> Result<(), String> {
    let session = get_session(&app, &session_id)?;
    tokio::task::spawn_blocking(move || {
        let bytes = data.as_bytes();
        let deadline = Instant::now() + WRITE_RETRY_TIMEOUT;
        let mut offset = 0usize;

        while offset < bytes.len() {
            // Lock per attempt, so the reader can run in between: it frees the
            // SSH window space the write may be waiting on.
            let written = session.lock().channel.write(&bytes[offset..]);
            match written {
                Ok(0) => return Err("Write returned 0 bytes".into()),
                Ok(n) => offset += n,
                Err(ref e) if io_would_block(e) => {
                    if Instant::now() >= deadline {
                        return Err("Write timed out".into());
                    }
                    thread::sleep(Duration::from_micros(200));
                }
                Err(e) => return Err(format!("Write failed: {}", e)),
            }
        }

        // Do NOT flush on every keystroke — libssh2 already pushes data on write
        // for interactive channels, and flush is a full round-trip that made
        // typing feel lagged.
        Ok(())
    })
    .await
    .map_err(|e| format!("Task error: {e}"))?
}

/// Resize the PTY window.
#[tauri::command]
pub async fn ssh_resize(
    app: AppHandle,
    session_id: String,
    cols: u32,
    rows: u32,
) -> Result<(), String> {
    let session = get_session(&app, &session_id)?;
    tokio::task::spawn_blocking(move || {
        // Non-blocking resize with a short retry — avoids the blocking-mode flip.
        let mut live = session.lock();
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            match live.channel.request_pty_size(cols, rows, None, None) {
                Ok(()) => return Ok(()),
                Err(ref e) if is_again(e) => {
                    if Instant::now() >= deadline {
                        return Err("Resize timed out".into());
                    }
                    thread::sleep(Duration::from_millis(5));
                }
                Err(e) => return Err(format!("Resize failed: {}", e)),
            }
        }
    })
    .await
    .map_err(|e| format!("Task error: {e}"))?
}

/// Disconnect an SSH session.
#[tauri::command]
pub async fn ssh_disconnect(app: AppHandle, session_id: String) -> Result<(), String> {
    let removed = app
        .state::<SshState>()
        .sessions
        .lock()
        .unwrap()
        .remove(&session_id);
    if let Some(session) = removed {
        session.cancel.store(true, Ordering::SeqCst);
        // Say goodbye without making the caller wait for a slow connection.
        tokio::task::spawn_blocking(move || {
            let mut live = session.lock();
            let _ = live.channel.send_eof();
            let _ = live.channel.close();
        });
    }
    let _ = app.emit(&format!("ssh-status-{}", session_id), "disconnected");
    Ok(())
}

#[derive(Debug, Default, Serialize)]
pub struct CommandResult {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
    /// Output was longer than `EXEC_OUTPUT_LIMIT`; the rest was dropped.
    pub truncated: bool,
}

pub(super) enum ExecPoll {
    Data,
    Idle,
    Ended,
}

/// A command running on its own channel, separate from the PTY shell.
pub(super) struct Exec {
    channel: Channel,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    truncated: bool,
}

impl Exec {
    /// The session must be in blocking mode.
    pub fn start(session: &Session, command: &str) -> Result<Self, ssh2::Error> {
        let mut channel = session.channel_session()?;
        channel.exec(command)?;
        // No input follows. A command that reads it ends instead of hanging.
        channel.send_eof()?;
        Ok(Self {
            channel,
            stdout: Vec::new(),
            stderr: Vec::new(),
            truncated: false,
        })
    }

    /// Take what has arrived. The session must be in non-blocking mode.
    ///
    /// Both streams share one flow-control window, so reading one to its end
    /// before the other deadlocks once the other fills the window.
    pub fn poll(&mut self) -> std::io::Result<ExecPoll> {
        let mut out = self.channel.stream(0);
        let mut err = self.channel.stderr();
        let got_out = Self::take(&mut out, &mut self.stdout, &mut self.truncated)?;
        let got_err = Self::take(&mut err, &mut self.stderr, &mut self.truncated)?;
        if got_out || got_err {
            return Ok(ExecPoll::Data);
        }
        if !self.channel.eof() {
            return Ok(ExecPoll::Idle);
        }
        // The exit status arrives between the end of the output and the close.
        match self.channel.wait_close() {
            Err(ref e) if is_again(e) => Ok(ExecPoll::Idle),
            _ => Ok(ExecPoll::Ended),
        }
    }

    fn take(from: &mut impl Read, into: &mut Vec<u8>, truncated: &mut bool) -> std::io::Result<bool> {
        let mut buf = [0u8; 16 * 1024];
        match from.read(&mut buf) {
            Ok(0) => Ok(false),
            Ok(n) => {
                let keep = n.min(EXEC_OUTPUT_LIMIT - into.len());
                into.extend_from_slice(&buf[..keep]);
                *truncated |= keep < n;
                Ok(true)
            }
            Err(ref e) if io_would_block(e) => Ok(false),
            Err(e) => Err(e),
        }
    }

    pub fn result(&mut self) -> CommandResult {
        let mut stderr = String::from_utf8_lossy(&self.stderr).into_owned();
        let mut exit_code = self.channel.exit_status().unwrap_or(-1);
        // A killed command has no exit status, which reads as success.
        if let Some(signal) = self.channel.exit_signal().ok().and_then(|s| s.exit_signal) {
            exit_code = -1;
            stderr.push_str(&format!("Killed by signal {signal}\n"));
        }
        CommandResult {
            stdout: String::from_utf8_lossy(&self.stdout).into_owned(),
            stderr,
            exit_code,
            truncated: self.truncated,
        }
    }
}

/// Run a command on an existing SSH session and wait for it to end.
#[tauri::command]
pub async fn ssh_exec_command(
    app: AppHandle,
    session_id: String,
    command: String,
) -> Result<CommandResult, String> {
    let session = get_session(&app, &session_id)?;
    tokio::task::spawn_blocking(move || {
        let mut exec = {
            let live = session.lock();
            // Starting needs blocking semantics; isolate it and always restore.
            live.session.set_blocking(true);
            let started = Exec::start(&live.session, &command);
            let lost = started.is_err() && ssh_auth::connection_lost(&live.session);
            live.session.set_blocking(false);
            started.map_err(|e| {
                let prefix = if lost { SESSION_LOST } else { "" };
                format!("{prefix} The server didn't run the command: {}", e.message())
                    .trim_start()
                    .to_string()
            })?
        };

        let started = Instant::now();
        let mut last_data = started;
        let result = loop {
            if session.cancel.load(Ordering::SeqCst) {
                break Err(format!("{SESSION_LOST} The SSH session was closed."));
            }
            // Lock per poll, so the terminal keeps working meanwhile.
            let polled = {
                let _live = session.lock();
                exec.poll()
            };
            match polled {
                Ok(ExecPoll::Data) => last_data = Instant::now(),
                Ok(ExecPoll::Idle) => thread::sleep(EXEC_POLL),
                Ok(ExecPoll::Ended) => break Ok(()),
                Err(e) => break Err(format!("{SESSION_LOST} The connection was lost: {e}")),
            }
            if last_data.elapsed() > EXEC_SILENCE_LIMIT {
                break Err("Stopped waiting for the command after 5 minutes without output. It may still be running on the server.".into());
            }
            if started.elapsed() > EXEC_TOTAL_LIMIT {
                break Err("Stopped waiting for the command after 30 minutes. It may still be running on the server.".into());
            }
        };

        // Freeing a channel touches the session, so it needs the lock too.
        let _live = session.lock();
        let result = result.map(|()| exec.result());
        drop(exec);
        result
    })
    .await
    .map_err(|e| format!("Task error: {e}"))?
}

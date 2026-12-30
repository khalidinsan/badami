//! Terminals over SSH, and commands that run beside them.
//!
//! Each session belongs to one thread, and everything else sends it requests.
//! libssh2 does one thing at a time: after "would block" it wants the same call
//! again before it sends any other packet. With one owner that is easy to keep,
//! and nobody waits for a lock while the network is slow.

use super::ssh_auth::{self, SshLogin, SESSION_LOST};
use polling::{Event, Events, Poller};
use serde::Serialize;
use ssh2::{BlockDirections, Channel, ErrorCode, Session};
use std::collections::{HashMap, VecDeque};
use std::io::{ErrorKind, Read, Write};
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::webview::{PageLoadEvent, PageLoadPayload};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

// Default SSH keepalive interval (seconds of inactivity).
const SSH_KEEPALIVE_SECS: u32 = 15;
/// Most bytes in one output event.
const READ_SIZE: usize = 32 * 1024;
/// Output that follows within this time goes into one event.
const OUTPUT_FRAME: Duration = Duration::from_millis(4);
/// How much a terminal may still have to show before reading stops. After it,
/// the server can send one more `SHELL_WINDOW` and then has to wait. Together
/// they are what still scrolls by after Ctrl+C.
const UNSEEN_LIMIT: usize = 256 * 1024;
const SHELL_WINDOW: u32 = 256 * 1024;
/// Ask the server for a sign of life after this much silence, or this long
/// after input that got no reaction.
const QUIET_LIMIT: Duration = Duration::from_secs(15);
const INPUT_LIMIT: Duration = Duration::from_secs(3);
/// Without an answer: when to tell the user, and when to give up. A server
/// that is very busy can take a while.
const SILENT_AFTER: Duration = Duration::from_secs(5);
const ANSWER_LIMIT: Duration = Duration::from_secs(25);
/// How long closing may take.
const CLOSE_LIMIT: Duration = Duration::from_secs(2);
/// How much of each output stream of a command is kept.
const EXEC_OUTPUT_LIMIT: usize = 1024 * 1024;
/// How long a command may take to start, stay silent, and run at all, before we
/// stop waiting.
const EXEC_START_LIMIT: Duration = Duration::from_secs(30);
const EXEC_SILENCE_LIMIT: Duration = Duration::from_secs(5 * 60);
const EXEC_TOTAL_LIMIT: Duration = Duration::from_secs(30 * 60);
pub(super) const EXEC_POLL: Duration = Duration::from_millis(5);

type Reply<T> = oneshot::Sender<Result<T, String>>;

enum Request {
    Write(Vec<u8>, Reply<()>),
    Resize(u32, u32),
    /// The terminal has shown this much, in UTF-16 units as JavaScript counts.
    Acknowledge(usize),
    Exec(String, Reply<CommandResult>),
    Close,
}

/// Reaches the thread that owns a session.
#[derive(Clone)]
struct SshSession {
    requests: Sender<Request>,
    /// Wakes the thread. Also tells one session from another with the same ID.
    poller: Arc<Poller>,
}

impl SshSession {
    fn send(&self, request: Request) -> Result<(), String> {
        self.requests.send(request).map_err(|_| connection_lost())?;
        self.poller
            .notify()
            .map_err(|e| format!("Couldn't reach the SSH session: {e}"))
    }

    async fn ask<T>(&self, request: impl FnOnce(Reply<T>) -> Request) -> Result<T, String> {
        let (reply, answer) = oneshot::channel();
        self.send(request(reply))?;
        // No answer: the session ended first.
        answer.await.unwrap_or_else(|_| Err(connection_lost()))
    }
}

fn connection_lost() -> String {
    format!("{SESSION_LOST} The connection to the server was lost.")
}

type SessionMap = Arc<Mutex<HashMap<String, SshSession>>>;

#[derive(Default)]
pub struct SshState {
    sessions: SessionMap,
}

impl SshState {
    pub fn new() -> Self {
        Self::default()
    }
}

/// `LIBSSH2_ERROR_CHANNEL_REQUEST_DENIED`
const REQUEST_DENIED: ErrorCode = ErrorCode::Session(-22);

/// libssh2 `LIBSSH2_ERROR_EAGAIN`: the operation would block.
fn is_again(err: &ssh2::Error) -> bool {
    err.code() == ErrorCode::Session(-37)
}

fn get_session(app: &AppHandle, session_id: &str) -> Result<SshSession, String> {
    app.state::<SshState>()
        .sessions
        .lock()
        .unwrap()
        .get(session_id)
        .cloned()
        .ok_or_else(|| format!("{SESSION_LOST} The SSH session is not connected."))
}

/// Connect to an SSH server, open a PTY, and start streaming output back
/// to the frontend via Tauri events.
///
/// `interactive` is for a terminal that somebody looks at. It has to report what
/// it has shown with `ssh_acknowledge`, and hears when the server goes silent.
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
    interactive: Option<bool>,
) -> Result<String, String> {
    // Clamp to a sane range; treat None/0 as the default.
    let keepalive = match keepalive_secs {
        Some(s) if s > 0 => s.clamp(5, 300),
        _ => SSH_KEEPALIVE_SECS,
    };
    let interactive = interactive.unwrap_or(false);

    // Stop any existing session with the same ID before starting a new one.
    let sessions = Arc::clone(&app.state::<SshState>().sessions);
    let previous = sessions.lock().unwrap().remove(&session_id);
    if let Some(previous) = previous {
        let _ = previous.send(Request::Close);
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
    let (session, shell) = tokio::task::spawn_blocking(move || {
        let session = ssh_auth::open_session(&login, |session| {
            crate::commands::ssh_host_key::verify(&verify_app, session, &login.host, login.port)
        })?;
        let shell = open_shell(&session, cols, rows)?;
        Ok::<_, String>((session, shell))
    })
    .await
    .map_err(|e| format!("Task error: {e}"))??;

    let output_event = format!("ssh-output-{session_id}");
    let status_event = format!("ssh-status-{session_id}");
    let (handle, worker) = Worker::new(session, shell, keepalive, interactive)?;
    let poller = Arc::clone(&handle.poller);
    let previous = sessions.lock().unwrap().insert(session_id.clone(), handle);
    if let Some(previous) = previous {
        let _ = previous.send(Request::Close);
    }
    let _ = app.emit(&status_event, "connected");

    let id = session_id.clone();
    thread::spawn(move || {
        worker.run(|report| match report {
            Report::Output(text) => {
                let _ = app.emit(&output_event, text);
            }
            Report::Silent(silent) => {
                let _ = app.emit(&status_event, if silent { "silent" } else { "answering" });
            }
            Report::Ended(end) => {
                {
                    // Unless a newer session has taken over the ID.
                    let mut sessions = sessions.lock().unwrap();
                    if sessions.get(&id).is_some_and(|s| Arc::ptr_eq(&s.poller, &poller)) {
                        sessions.remove(&id);
                    }
                }
                let status = match end {
                    // Not "disconnected": the shell ended, so don't reconnect.
                    End::Shell => "closed",
                    End::Lost => "disconnected",
                };
                let _ = app.emit(&status_event, status);
            }
        });
    });

    Ok(session_id)
}

/// Write user input to the SSH channel. Resolves when all of it has been sent.
/// Rejects with `SESSION_LOST:` when it can't be.
#[tauri::command]
pub async fn ssh_write(app: AppHandle, session_id: String, data: String) -> Result<(), String> {
    get_session(&app, &session_id)?
        .ask(|reply| Request::Write(data.into_bytes(), reply))
        .await
}

/// Resize the PTY window.
#[tauri::command]
pub async fn ssh_resize(
    app: AppHandle,
    session_id: String,
    cols: u32,
    rows: u32,
) -> Result<(), String> {
    get_session(&app, &session_id)?.send(Request::Resize(cols, rows))
}

/// An interactive terminal has shown this many characters of output.
#[tauri::command]
pub async fn ssh_acknowledge(app: AppHandle, session_id: String, chars: usize) -> Result<(), String> {
    get_session(&app, &session_id)?.send(Request::Acknowledge(chars))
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
        let _ = session.send(Request::Close);
    }
    let _ = app.emit(&format!("ssh-status-{session_id}"), "disconnected");
    Ok(())
}

/// Run a command on an existing SSH session and wait for it to end.
#[tauri::command]
pub async fn ssh_exec_command(
    app: AppHandle,
    session_id: String,
    command: String,
) -> Result<CommandResult, String> {
    get_session(&app, &session_id)?
        .ask(|reply| Request::Exec(command, reply))
        .await
}

/// Close everything when the main window loads its page again, as after a crash
/// of the UI. The new page doesn't know the sessions of the old one.
pub fn close_on_page_load(webview: &tauri::Webview, payload: &PageLoadPayload<'_>) {
    if webview.label() != "main" || payload.event() != PageLoadEvent::Started {
        return;
    }
    let sessions = std::mem::take(&mut *webview.state::<SshState>().sessions.lock().unwrap());
    for session in sessions.into_values() {
        let _ = session.send(Request::Close);
    }
}

/// The text on the clipboard, for the Paste menu item of the terminal. Reading
/// it from the webview makes macOS ask for permission each time.
#[tauri::command]
pub async fn read_clipboard_text() -> Result<String, String> {
    match arboard::Clipboard::new().and_then(|mut clipboard| clipboard.get_text()) {
        Ok(text) => Ok(text),
        Err(arboard::Error::ContentNotAvailable) => Ok(String::new()),
        Err(e) => Err(format!("Couldn't read the clipboard: {e}")),
    }
}

/// The session must be in blocking mode.
fn open_shell(session: &Session, cols: u32, rows: u32) -> Result<Channel, String> {
    let mut channel = session
        .channel_open("session", SHELL_WINDOW, READ_SIZE as u32, None)
        .map_err(|e| format!("Channel error: {e}"))?;
    channel
        .request_pty("xterm-256color", None, Some((cols, rows, 0, 0)))
        .map_err(|e| format!("PTY request failed: {e}"))?;
    channel
        .shell()
        .map_err(|e| format!("Shell request failed: {e}"))?;
    Ok(channel)
}

// ── The thread of a session ──────────────────────────────────────────

/// What a session tells the rest of the app.
#[derive(Debug, PartialEq)]
enum Report {
    Output(String),
    /// The server stopped answering, or answers again
    Silent(bool),
    Ended(End),
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum End {
    /// The shell ended by itself, as after `exit`
    Shell,
    Lost,
}

struct Input {
    data: Vec<u8>,
    sent: usize,
    reply: Reply<()>,
}

struct Worker {
    session: Session,
    shell: Channel,
    requests: Receiver<Request>,
    poller: Arc<Poller>,
    interactive: bool,

    buffer: Box<[u8]>,
    /// Received and not reported yet. Can end in the middle of a character.
    output: Vec<u8>,
    reported_at: Instant,
    /// Reported to an interactive terminal, which hasn't shown it yet
    unseen: usize,
    /// When the shell ended. Its exit status can still follow.
    eof_at: Option<Instant>,

    input: VecDeque<Input>,
    resize: Option<(u32, u32)>,
    /// libssh2 finishes the size it has started with, so a newer one waits.
    resizing: Option<(u32, u32)>,
    commands: Vec<Command>,

    keepalive: Duration,
    next_keepalive: Instant,
    /// The socket takes data right now
    writable: bool,

    heard_at: Instant,
    /// The first input since then
    input_at: Option<Instant>,
    /// Waiting for a sign of life since
    asked_at: Option<Instant>,
    /// This server is known to answer, so silence means something.
    answers: bool,
    silent: bool,
}

impl Worker {
    fn new(
        session: Session,
        shell: Channel,
        keepalive: u32,
        interactive: bool,
    ) -> Result<(SshSession, Self), String> {
        // For good. Switching back would let one slow call stop everything else.
        session.set_blocking(false);
        // Without asking for an answer: this only keeps routers and firewalls
        // from forgetting the connection.
        session.set_keepalive(false, keepalive);

        let poller = Poller::new()
            .and_then(|poller| {
                // SAFETY: `run` removes the socket before the session closes it.
                unsafe { poller.add(&session, Event::none(0))? };
                Ok(Arc::new(poller))
            })
            .map_err(|e| format!("SSH session error: {e}"))?;
        let (requests, receiver) = mpsc::channel();
        let handle = SshSession {
            requests,
            poller: Arc::clone(&poller),
        };
        let now = Instant::now();
        let keepalive = Duration::from_secs(keepalive.into());
        let worker = Self {
            session,
            shell,
            requests: receiver,
            poller,
            interactive,
            buffer: vec![0; READ_SIZE].into(),
            output: Vec::new(),
            reported_at: now - OUTPUT_FRAME,
            unseen: 0,
            eof_at: None,
            input: VecDeque::new(),
            resize: None,
            resizing: None,
            commands: Vec::new(),
            keepalive,
            next_keepalive: now + keepalive,
            writable: false,
            heard_at: now,
            input_at: None,
            // Find out whether this server answers.
            asked_at: Some(now),
            answers: false,
            silent: false,
        };
        Ok((handle, worker))
    }

    fn run(mut self, mut report: impl FnMut(Report)) {
        let end = self.serve(&mut report);
        if let Some(end) = end {
            report(Report::Ended(end));
        }
        if end == Some(End::Shell) {
            self.finish_commands();
        }
        let _ = self.poller.delete(socket(&self.session));

        // Say goodbye, with a limit. Nobody waits for this thread anymore.
        let limit = if end == Some(End::Lost) { 1 } else { CLOSE_LIMIT.as_millis() as u32 };
        self.session.set_timeout(limit);
        self.session.set_blocking(true);
        let _ = self.shell.close();
        let _ = self.session.disconnect(None, "Closed", None);
    }

    /// Until the shell ends or the connection is lost. `None` when asked to close.
    fn serve(&mut self, report: &mut impl FnMut(Report)) -> Option<End> {
        let mut events = Events::new();
        loop {
            loop {
                match self.requests.try_recv() {
                    Ok(Request::Close) | Err(TryRecvError::Disconnected) => return None,
                    Ok(request) => self.accept(request),
                    Err(TryRecvError::Empty) => break,
                }
            }
            // Input first, so that Ctrl+C gets through a flood of output.
            let mut busy = self.send_input();
            self.send_resize();
            self.send_keepalive();
            busy |= self.run_commands();
            let result = self.check_answer(report).and_then(|()| self.read_output());
            self.report_output(report, result.is_err());
            match result {
                Ok(more) => busy |= more,
                Err(end) => return Some(end),
            }
            if !busy && self.wait(&mut events).is_err() {
                return Some(End::Lost);
            }
        }
    }

    fn accept(&mut self, request: Request) {
        match request {
            Request::Write(data, reply) if data.is_empty() => drop(reply.send(Ok(()))),
            Request::Write(data, reply) => self.input.push_back(Input { data, sent: 0, reply }),
            // A hidden terminal has no size.
            Request::Resize(0, _) | Request::Resize(_, 0) => {}
            Request::Resize(cols, rows) => self.resize = Some((cols, rows)),
            Request::Acknowledge(chars) => self.unseen = self.unseen.saturating_sub(chars),
            Request::Exec(text, reply) => self.commands.push(Command::new(text, reply)),
            Request::Close => unreachable!("handled by the caller"),
        }
    }

    /// Sleep until the server sends something, a request comes in, or it is
    /// time for something.
    fn wait(&mut self, events: &mut Events) -> std::io::Result<()> {
        let now = Instant::now();
        // A packet is stuck until the socket takes more. libssh2 may not read
        // before that is sent, and waiting for a socket that is already
        // readable would keep the processor busy. So look again after a moment.
        let stuck = matches!(
            self.session.block_directions(),
            BlockDirections::Outbound | BlockDirections::Both
        );
        let keepalive_due = now >= self.next_keepalive;
        let interest = Event::new(0, !stuck, stuck || keepalive_due);

        let watching = self.asked_at.is_some()
            || self.input_at.is_some()
            || self.eof_at.is_some()
            || !self.commands.is_empty();
        let mut until = if watching || keepalive_due {
            now + Duration::from_secs(1)
        } else {
            self.next_keepalive.min(self.heard_at + QUIET_LIMIT)
        };
        if stuck {
            until = until.min(now + Duration::from_millis(20));
        }
        if self.output.len() > unfinished_character(&self.output) {
            until = until.min(self.reported_at + OUTPUT_FRAME);
        }

        self.poller.modify(socket(&self.session), interest)?;
        events.clear();
        self.poller.wait_deadline(events, until)?;
        self.writable = events.iter().any(|e| e.writable);
        if events.iter().any(|e| e.readable) {
            self.heard();
        }
        Ok(())
    }

    fn heard(&mut self) {
        self.heard_at = Instant::now();
        self.input_at = None;
    }

    /// True when there may be more to do at once.
    fn send_input(&mut self) -> bool {
        let Some(input) = self.input.front_mut() else {
            return false;
        };
        match self.shell.write(&input.data[input.sent..]) {
            Err(e) if e.kind() == ErrorKind::WouldBlock => false,
            // The server has no room for more yet.
            Ok(0) => false,
            Ok(n) => {
                input.sent += n;
                self.input_at.get_or_insert_with(Instant::now);
                if input.sent == input.data.len() {
                    if let Some(input) = self.input.pop_front() {
                        let _ = input.reply.send(Ok(()));
                    }
                }
                true
            }
            Err(e) => {
                let error = if ssh_auth::connection_lost(&self.session) {
                    connection_lost()
                } else {
                    format!("Write failed: {e}")
                };
                // What follows would arrive without its beginning.
                for input in self.input.drain(..) {
                    let _ = input.reply.send(Err(error.clone()));
                }
                false
            }
        }
    }

    fn send_resize(&mut self) {
        if self.resizing.is_none() {
            self.resizing = self.resize.take();
        }
        if let Some((cols, rows)) = self.resizing {
            match self.shell.request_pty_size(cols, rows, None, None) {
                Err(ref e) if is_again(e) => {}
                // A lost connection shows up when reading.
                _ => self.resizing = None,
            }
        }
    }

    fn send_keepalive(&mut self) {
        // Only when the socket has room. libssh2 forgets about a keepalive that
        // it could send only a part of, and then no other packet gets out.
        if !self.writable || Instant::now() < self.next_keepalive {
            return;
        }
        let wait = match self.session.keepalive_send() {
            Ok(secs) => Duration::from_secs(secs.max(1).into()),
            // A lost connection shows up when reading.
            Err(_) => self.keepalive,
        };
        self.next_keepalive = Instant::now() + wait;
    }

    /// Find out whether the server is still there. The system does this for the
    /// connection itself, but a VPN or proxy in between can keep that alive.
    fn check_answer(&mut self, report: &mut impl FnMut(Report)) -> Result<(), End> {
        let now = Instant::now();
        let Some(asked_at) = self.asked_at else {
            let quiet = now >= self.heard_at + QUIET_LIMIT;
            if quiet || self.input_at.is_some_and(|at| now >= at + INPUT_LIMIT) {
                self.asked_at = Some(now);
                return self.check_answer(report);
            }
            return Ok(());
        };

        // The server refuses this for a shell that already runs, and has to say so.
        let silent = match self.shell.setenv("BADAMI_PING", "1") {
            Err(ref e) if is_again(e) => {
                let waited = now.saturating_duration_since(asked_at.max(self.heard_at));
                if self.answers && waited >= ANSWER_LIMIT {
                    return Err(End::Lost);
                }
                self.answers && waited >= SILENT_AFTER
            }
            result => {
                // Any other error is no answer, such as libssh2 giving up.
                self.answers |= match result {
                    Ok(()) => true,
                    Err(e) => e.code() == REQUEST_DENIED,
                };
                self.asked_at = None;
                self.heard();
                false
            }
        };
        if self.interactive && silent != self.silent {
            self.silent = silent;
            report(Report::Silent(silent));
        }
        Ok(())
    }

    /// True when there may be more to read at once.
    fn read_output(&mut self) -> Result<bool, End> {
        if self.unseen >= UNSEEN_LIMIT {
            // Leave the output where it is: once the window is full, the server
            // waits. Reading nothing still takes care of everything else that
            // comes in, such as a server that asks whether we are alive.
            return match self.shell.read(&mut []) {
                Err(e) if e.kind() != ErrorKind::WouldBlock => Err(End::Lost),
                _ => Ok(false),
            };
        }
        match self.shell.read(&mut self.buffer) {
            Err(e) if e.kind() == ErrorKind::WouldBlock => Ok(false),
            Err(_) => Err(End::Lost),
            Ok(0) if self.shell.eof() => self.shell_ended(),
            Ok(0) => Ok(false),
            Ok(n) => {
                self.output.extend_from_slice(&self.buffer[..n]);
                self.heard();
                Ok(true)
            }
        }
    }

    fn shell_ended(&mut self) -> Result<bool, End> {
        let eof_at = *self.eof_at.get_or_insert_with(Instant::now);
        match self.shell.wait_close() {
            Err(ref e) if is_again(e) && eof_at.elapsed() < CLOSE_LIMIT => Ok(false),
            _ => {
                // A shell that was killed, as when the server restarts, didn't
                // end because the user left.
                let killed = self.shell.exit_signal().is_ok_and(|s| s.exit_signal.is_some());
                Err(if killed { End::Lost } else { End::Shell })
            }
        }
    }

    fn report_output(&mut self, report: &mut impl FnMut(Report), last: bool) {
        // The first output after a pause goes out at once, so typing feels instant.
        let due = self.output.len() >= READ_SIZE || self.reported_at.elapsed() >= OUTPUT_FRAME;
        if !due && !last {
            return;
        }
        let text = take_text(&mut self.output, last);
        if text.is_empty() {
            return;
        }
        if self.interactive {
            self.unseen += text.encode_utf16().count();
        }
        self.reported_at = Instant::now();
        report(Report::Output(text));
    }

    /// True when there may be more to do at once.
    fn run_commands(&mut self) -> bool {
        let session = &self.session;
        let mut busy = false;
        let mut starting = false;
        self.commands.retain_mut(|command| {
            // libssh2 opens one channel at a time.
            if command.exec.is_none() && std::mem::replace(&mut starting, true) {
                return true;
            }
            match command.step(session) {
                Step::Moved => {
                    busy = true;
                    true
                }
                Step::Waiting => true,
                Step::Done => false,
            }
        });
        busy
    }

    /// The shell has ended, but the connection still serves these.
    fn finish_commands(&mut self) {
        let mut events = Events::new();
        while !self.commands.is_empty() {
            match self.requests.try_recv() {
                Ok(Request::Close) | Err(TryRecvError::Disconnected) => return,
                // Dropping a request answers it.
                Ok(_) | Err(TryRecvError::Empty) => {}
            }
            if !self.run_commands() && self.wait(&mut events).is_err() {
                return;
            }
        }
    }
}

#[cfg(unix)]
fn socket(session: &Session) -> std::os::fd::BorrowedFd<'_> {
    use std::os::fd::{AsRawFd, BorrowedFd};
    // SAFETY: the session keeps its socket open for as long as it lives.
    unsafe { BorrowedFd::borrow_raw(session.as_raw_fd()) }
}

#[cfg(windows)]
fn socket(session: &Session) -> std::os::windows::io::BorrowedSocket<'_> {
    use std::os::windows::io::{AsRawSocket, BorrowedSocket};
    // SAFETY: the session keeps its socket open for as long as it lives.
    unsafe { BorrowedSocket::borrow_raw(session.as_raw_socket()) }
}

/// Take the text out of `bytes`, and leave a character at its end that has not
/// fully arrived, unless nothing follows. Invalid bytes become U+FFFD.
fn take_text(bytes: &mut Vec<u8>, last: bool) -> String {
    let keep = if last { 0 } else { unfinished_character(bytes) };
    let rest = bytes.split_off(bytes.len() - keep);
    String::from_utf8(std::mem::replace(bytes, rest))
        .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned())
}

/// How many bytes at the end are the start of a character.
fn unfinished_character(bytes: &[u8]) -> usize {
    (1..=bytes.len().min(3))
        .find(|n| {
            std::str::from_utf8(&bytes[bytes.len() - n..])
                .is_err_and(|e| e.valid_up_to() == 0 && e.error_len().is_none())
        })
        .unwrap_or(0)
}

// ── Commands ─────────────────────────────────────────────────────────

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
        Ok(Self::new(channel))
    }

    fn new(channel: Channel) -> Self {
        Self {
            channel,
            stdout: Vec::new(),
            stderr: Vec::new(),
            truncated: false,
        }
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
            Err(e) if e.kind() == ErrorKind::WouldBlock => Ok(false),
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

enum Step {
    /// Try again at once
    Moved,
    Waiting,
    Done,
}

/// A command beside the shell, from opening its channel to closing it. Each step
/// goes on where libssh2 said "would block".
struct Command {
    text: String,
    channel: Option<Channel>,
    requested: bool,
    exec: Option<Exec>,
    /// `None` after the answer, while the channel closes
    reply: Option<Reply<CommandResult>>,
    /// Start of the current stage. `None` while other commands are before it.
    since: Option<Instant>,
    last_data: Instant,
}

impl Command {
    fn new(text: String, reply: Reply<CommandResult>) -> Self {
        Self {
            text,
            channel: None,
            requested: false,
            exec: None,
            reply: Some(reply),
            since: None,
            last_data: Instant::now(),
        }
    }

    fn step(&mut self, session: &Session) -> Step {
        let elapsed = self.since.get_or_insert_with(Instant::now).elapsed();
        if self.reply.is_none() {
            let channel = self.channel.as_mut().or(self.exec.as_mut().map(|e| &mut e.channel));
            return match channel.map(Channel::close) {
                Some(Err(ref e)) if is_again(e) && elapsed < CLOSE_LIMIT => Step::Waiting,
                _ => Step::Done,
            };
        }

        let Some(exec) = &mut self.exec else {
            return match self.start(session) {
                Ok(exec) => {
                    self.exec = Some(exec);
                    self.since = None;
                    self.last_data = Instant::now();
                    Step::Moved
                }
                Err(e) if !is_again(&e) => {
                    let lost = ssh_auth::connection_lost(session);
                    self.answer(Err(if lost {
                        connection_lost()
                    } else {
                        format!("The server didn't run the command: {}", e.message())
                    }))
                }
                Err(_) if elapsed > EXEC_START_LIMIT => {
                    self.answer(Err("The server didn't start the command within 30 seconds.".into()))
                }
                Err(_) => Step::Waiting,
            };
        };
        match exec.poll() {
            Ok(ExecPoll::Data) => {
                self.last_data = Instant::now();
                Step::Moved
            }
            Ok(ExecPoll::Ended) => {
                let result = exec.result();
                self.answer(Ok(result))
            }
            Err(_) => self.answer(Err(connection_lost())),
            Ok(ExecPoll::Idle) if self.last_data.elapsed() > EXEC_SILENCE_LIMIT => self.answer(Err(
                "Stopped waiting for the command after 5 minutes without output. It may still be running on the server.".into(),
            )),
            Ok(ExecPoll::Idle) if elapsed > EXEC_TOTAL_LIMIT => self.answer(Err(
                "Stopped waiting for the command after 30 minutes. It may still be running on the server.".into(),
            )),
            Ok(ExecPoll::Idle) => Step::Waiting,
        }
    }

    fn start(&mut self, session: &Session) -> Result<Exec, ssh2::Error> {
        let mut channel = match self.channel.take() {
            Some(channel) => channel,
            None => session.channel_session()?,
        };
        let sent = (|| {
            if !self.requested {
                channel.exec(&self.text)?;
                self.requested = true;
            }
            // No input follows. A command that reads it ends instead of hanging.
            channel.send_eof()
        })();
        match sent {
            Ok(()) => Ok(Exec::new(channel)),
            Err(e) => {
                self.channel = Some(channel);
                Err(e)
            }
        }
    }

    fn answer(&mut self, result: Result<CommandResult, String>) -> Step {
        if let Some(reply) = self.reply.take() {
            let _ = reply.send(result);
        }
        self.since = None;
        Step::Moved
    }
}

#[cfg(test)]
#[path = "ssh_tests.rs"]
mod tests;

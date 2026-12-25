//! Local TCP port forwarding over SSH (`ssh -L`), used by the database client.

use serde::Deserialize;
use ssh2::{Channel, ErrorCode, Session};
use std::collections::VecDeque;
use std::io::{ErrorKind, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream, ToSocketAddrs};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::thread;
use std::time::{Duration, Instant};
use tauri::AppHandle;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const KEEPALIVE_SECS: u32 = 15;
const BUF_SIZE: usize = 32 * 1024;
// Poll fast while traffic flows, back off once the tunnel has gone quiet.
const ACTIVE_POLL: Duration = Duration::from_millis(1);
const IDLE_POLL: Duration = Duration::from_millis(10);
const ACTIVE_WINDOW: Duration = Duration::from_secs(1);

#[derive(Deserialize)]
pub struct SshTunnelParams {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_type: String,
    pub password: Option<String>,
    pub pem_content: Option<String>,
    pub passphrase: Option<String>,
    /// Preferred local port. A free one is used when unset or already taken.
    pub local_port: Option<u16>,
}

/// A running tunnel. Dropping it stops the forwarding thread.
pub struct SshTunnel {
    pub local_port: u16,
    cancel: Arc<AtomicBool>,
    last_error: Arc<Mutex<Option<String>>>,
}

impl SshTunnel {
    /// Connect to the SSH server and forward a loopback port to
    /// `remote_host:remote_port`, as resolved from that server.
    pub async fn open(
        app: AppHandle,
        params: SshTunnelParams,
        remote_host: String,
        remote_port: u16,
    ) -> Result<Self, String> {
        tokio::task::spawn_blocking(move || {
            let session = connect_session(&app, &params)?;
            let listener = bind_local(params.local_port)
                .map_err(|e| format!("cannot open a local port: {e}"))?;
            let local_port = listener.local_addr().map_err(|e| e.to_string())?.port();
            listener.set_nonblocking(true).map_err(|e| e.to_string())?;
            session.set_blocking(false);

            let tunnel = SshTunnel {
                local_port,
                cancel: Arc::default(),
                last_error: Arc::default(),
            };
            let cancel = Arc::clone(&tunnel.cancel);
            let last_error = Arc::clone(&tunnel.last_error);
            thread::spawn(move || {
                forward(&session, &listener, &remote_host, remote_port, &cancel, &last_error)
            });
            Ok(tunnel)
        })
        .await
        .map_err(|e| format!("task error: {e}"))?
        .map_err(|e: String| format!("SSH tunnel failed: {e}"))
    }

    /// Why forwarding last failed. The database driver only sees a dropped socket.
    pub fn last_error(&self) -> Option<String> {
        self.last_error.lock().unwrap().clone()
    }
}

impl Drop for SshTunnel {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Relaxed);
    }
}

fn connect_session(app: &AppHandle, params: &SshTunnelParams) -> Result<Session, String> {
    let tcp = connect_tcp(&params.host, params.port)
        .map_err(|e| format!("cannot reach {}:{}: {e}", params.host, params.port))?;
    tcp.set_nodelay(true).ok();

    let mut session = Session::new().map_err(|e| e.to_string())?;
    session.set_timeout(CONNECT_TIMEOUT.as_millis() as u32);
    session.set_tcp_stream(tcp);
    session
        .handshake()
        .map_err(|e| format!("handshake failed: {e}"))?;
    super::ssh_host_key::verify(app, &session, &params.host, params.port)?;

    match params.auth_type.as_str() {
        "password" => session
            .userauth_password(
                &params.username,
                params.password.as_deref().ok_or("password required")?,
            )
            .map_err(|e| format!("Auth failed: {e}"))?,
        "pem_file" | "pem_saved" | "pem_passphrase" => super::ssh_auth::userauth_pubkey_pem(
            &session,
            &params.username,
            params.pem_content.as_deref().ok_or("PEM key content required")?,
            params.passphrase.as_deref(),
        )?,
        other => return Err(format!("unknown auth type: {other}")),
    }
    session.set_keepalive(false, KEEPALIVE_SECS);
    Ok(session)
}

fn connect_tcp(host: &str, port: u16) -> std::io::Result<TcpStream> {
    let mut last = std::io::Error::new(ErrorKind::NotFound, "host has no address");
    for addr in (host, port).to_socket_addrs()? {
        match TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT) {
            Ok(tcp) => return Ok(tcp),
            Err(e) => last = e,
        }
    }
    Err(last)
}

fn bind_local(preferred: Option<u16>) -> std::io::Result<TcpListener> {
    TcpListener::bind((Ipv4Addr::LOCALHOST, preferred.unwrap_or(0)))
        .or_else(|_| TcpListener::bind((Ipv4Addr::LOCALHOST, 0)))
}

/// libssh2 `LIBSSH2_ERROR_EAGAIN`.
fn is_again(err: &ssh2::Error) -> bool {
    err.code() == ErrorCode::Session(-37)
}

/// Drives every forwarded connection from one thread: a libssh2 session must
/// not be used concurrently, and a blocking read would starve other channels.
fn forward(
    session: &Session,
    listener: &TcpListener,
    remote_host: &str,
    remote_port: u16,
    cancel: &AtomicBool,
    last_error: &Mutex<Option<String>>,
) {
    let fail = |msg: String| *last_error.lock().unwrap() = Some(msg);
    let mut waiting: VecDeque<TcpStream> = VecDeque::new();
    let mut links: Vec<Link> = Vec::new();
    let mut last_active = Instant::now();

    while !cancel.load(Ordering::Relaxed) {
        let mut progressed = false;

        if let Ok((tcp, _)) = listener.accept() {
            tcp.set_nodelay(true).ok();
            if tcp.set_nonblocking(true).is_ok() {
                waiting.push_back(tcp);
                progressed = true;
            }
        }

        // libssh2 opens one channel at a time; EAGAIN means "call again".
        if !waiting.is_empty() {
            match session.channel_direct_tcpip(remote_host, remote_port, None) {
                Ok(channel) => {
                    *last_error.lock().unwrap() = None;
                    links.extend(waiting.pop_front().map(|tcp| Link::new(tcp, channel)));
                    progressed = true;
                }
                Err(e) if is_again(&e) => {}
                Err(e) => {
                    fail(format!(
                        "SSH server could not reach {remote_host}:{remote_port}: {e}"
                    ));
                    waiting.pop_front();
                }
            }
        }

        links.retain_mut(|link| {
            let (alive, moved) = link.pump();
            progressed |= moved;
            alive
        });

        if progressed {
            last_active = Instant::now();
            continue;
        }
        if let Err(e) = session.keepalive_send() {
            if !is_again(&e) {
                fail(format!("SSH connection lost: {e}"));
                return;
            }
        }
        thread::sleep(if last_active.elapsed() < ACTIVE_WINDOW {
            ACTIVE_POLL
        } else {
            IDLE_POLL
        });
    }
}

/// One accepted local socket paired with its SSH channel.
struct Link {
    tcp: TcpStream,
    channel: Channel,
    up: Pipe,
    down: Pipe,
}

impl Link {
    fn new(tcp: TcpStream, channel: Channel) -> Self {
        Self {
            tcp,
            channel,
            up: Pipe::new(),
            down: Pipe::new(),
        }
    }

    /// Returns `(still alive, moved any bytes)`.
    fn pump(&mut self) -> (bool, bool) {
        if !self.up.done && !self.down.done {
            let up = self.up.step(&mut self.tcp, &mut self.channel);
            let down = self.down.step(&mut self.channel, &mut self.tcp);
            return (true, up | down);
        }
        // Either side hung up: finish the close handshake, then drop the link.
        let closing = matches!(self.channel.close(), Err(e) if is_again(&e));
        (closing, false)
    }
}

/// One direction of a link, with a buffer for partial writes.
struct Pipe {
    buf: Box<[u8]>,
    start: usize,
    end: usize,
    done: bool,
}

impl Pipe {
    fn new() -> Self {
        Self {
            buf: vec![0; BUF_SIZE].into_boxed_slice(),
            start: 0,
            end: 0,
            done: false,
        }
    }

    fn step(&mut self, from: &mut impl Read, to: &mut impl Write) -> bool {
        let mut moved = false;
        if self.start == self.end {
            match from.read(&mut self.buf) {
                Ok(0) => self.done = true,
                Ok(n) => {
                    (self.start, self.end) = (0, n);
                    moved = true;
                }
                Err(e) => self.done = !is_transient(&e),
            }
        }
        if self.start < self.end {
            match to.write(&self.buf[self.start..self.end]) {
                Ok(n) => {
                    self.start += n;
                    moved |= n > 0;
                }
                Err(e) => self.done = !is_transient(&e),
            }
        }
        moved
    }
}

fn is_transient(e: &std::io::Error) -> bool {
    matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted)
}

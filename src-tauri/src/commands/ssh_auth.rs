//! Opening an authenticated SSH session.
//!
//! `ssh2::Session::userauth_pubkey_memory` is only available on Unix. On
//! Windows we stage the PEM to a temp file and call `userauth_pubkey_file`.

use ssh2::{ErrorCode, Session};
use std::io::ErrorKind;
use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;
#[cfg(windows)]
use std::fs;
#[cfg(windows)]
use std::path::PathBuf;

/// Prefix of errors after which the session is gone: connect again.
pub const SESSION_LOST: &str = "SESSION_LOST:";

/// Limit for connecting to one address.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// Limit for each blocking SSH call.
const SSH_TIMEOUT_MS: u32 = 30_000;

#[derive(Clone)]
pub struct SshLogin {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_type: String,
    pub password: Option<String>,
    pub pem_content: Option<String>,
    pub passphrase: Option<String>,
}

/// Connect to a host name or IP address, trying each address it has.
pub fn connect_tcp(host: &str, port: u16) -> Result<TcpStream, String> {
    let mut last = std::io::Error::new(ErrorKind::NotFound, "no such host");
    let addrs = (host, port)
        .to_socket_addrs()
        .map_err(|e| format!("Connection failed: {e}"))?;
    for addr in addrs {
        match TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT) {
            Ok(tcp) => {
                tcp.set_nodelay(true).ok();
                return Ok(tcp);
            }
            Err(e) => last = e,
        }
    }
    Err(format!("Connection failed: {last}"))
}

/// Connect and log in. `verify` checks the server's host key before any
/// secret is sent. The session is in blocking mode.
pub fn open_session(
    login: &SshLogin,
    verify: impl FnOnce(&Session) -> Result<(), String>,
) -> Result<Session, String> {
    let tcp = connect_tcp(&login.host, login.port)?;
    let mut session = Session::new().map_err(|e| format!("SSH session error: {e}"))?;
    session.set_timeout(SSH_TIMEOUT_MS);
    session.set_tcp_stream(tcp);
    session
        .handshake()
        .map_err(|e| format!("SSH handshake failed: {e}"))?;
    verify(&session)?;

    match login.auth_type.as_str() {
        "password" => {
            let password = login.password.as_deref().ok_or("Password required")?;
            session
                .userauth_password(&login.username, password)
                .map_err(|e| format!("Auth failed: {e}"))?;
        }
        "pem_file" | "pem_saved" | "pem_passphrase" => {
            let pem = login
                .pem_content
                .as_deref()
                .ok_or("PEM key content required")?;
            userauth_pubkey_pem(&session, &login.username, pem, login.passphrase.as_deref())?;
        }
        other => return Err(format!("Unknown auth type: {other}")),
    }
    if !session.authenticated() {
        return Err("Authentication failed".into());
    }
    Ok(session)
}

/// Whether the call that just failed did so because the connection is dead.
/// Only meaningful right after a failure.
pub fn connection_lost(session: &Session) -> bool {
    // Socket send, timeout, disconnect, socket timeout, socket recv, bad socket.
    ssh2::Error::last_session_error(session).is_some_and(|e| {
        matches!(
            e.code(),
            ErrorCode::Session(-7 | -9 | -13 | -30 | -43 | -45)
        )
    })
}

/// Authenticate with an in-memory PEM private key (and optional passphrase).
pub fn userauth_pubkey_pem(
    session: &Session,
    username: &str,
    pem: &str,
    passphrase: Option<&str>,
) -> Result<(), String> {
    #[cfg(unix)]
    {
        session
            .userauth_pubkey_memory(username, None, pem, passphrase)
            .map_err(|e| format!("Auth failed: {e}"))
    }

    #[cfg(windows)]
    {
        let dir = std::env::temp_dir().join("badami-ssh-keys");
        fs::create_dir_all(&dir).map_err(|e| format!("Temp dir error: {e}"))?;
        // Unique name so concurrent connects don't clobber each other.
        let path: PathBuf = dir.join(format!(
            "key-{}-{}.pem",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        fs::write(&path, pem).map_err(|e| format!("Write temp key failed: {e}"))?;
        let result = session
            .userauth_pubkey_file(username, None, &path, passphrase)
            .map_err(|e| format!("Auth failed: {e}"));
        let _ = fs::remove_file(&path);
        result
    }
}

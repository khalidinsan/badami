//! Opening an authenticated SSH session.
//!
//! `ssh2::Session::userauth_pubkey_memory` is only available on Unix. On
//! Windows we stage the PEM to a temp file and call `userauth_pubkey_file`.

use socket2::{SockRef, TcpKeepalive};
use ssh2::{ErrorCode, KeyboardInteractivePrompt, Prompt, Session};
use std::io::ErrorKind;
use std::net::{Shutdown, TcpStream, ToSocketAddrs};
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
/// A quiet connection is probed after this long, this often, this many times.
/// Without an answer it ends after 35 seconds.
const PROBE_AFTER: Duration = Duration::from_secs(15);
const PROBE_EVERY: Duration = Duration::from_secs(5);
const PROBES: u32 = 4;
/// How long sent data may stay unacknowledged before the connection ends.
const UNACKNOWLEDGED_LIMIT: Duration = Duration::from_secs(20);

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
                end_when_dead(&tcp);
                return Ok(tcp);
            }
            Err(e) => last = e,
        }
    }
    Err(format!("Connection failed: {last}"))
}

/// Let the system end a connection whose other side is gone, as after sleep,
/// a dropped VPN, or a pulled cable. Otherwise reads wait for it forever.
fn end_when_dead(tcp: &TcpStream) {
    let socket = SockRef::from(tcp);
    let probes = TcpKeepalive::new()
        .with_time(PROBE_AFTER)
        .with_interval(PROBE_EVERY)
        .with_retries(PROBES);
    socket.set_tcp_keepalive(&probes).ok();

    // Probes stop while data is on its way. This covers that case.
    #[cfg(target_os = "linux")]
    socket.set_tcp_user_timeout(Some(UNACKNOWLEDGED_LIMIT)).ok();
    #[cfg(target_os = "macos")]
    {
        use std::os::fd::AsRawFd;
        // netinet/tcp.h. The libc crate doesn't have it.
        const TCP_RXT_CONNDROPTIME: libc::c_int = 0x80;
        let seconds = UNACKNOWLEDGED_LIMIT.as_secs() as libc::c_int;
        // SAFETY: the socket is open, and the value is an int of the given size.
        unsafe {
            libc::setsockopt(
                tcp.as_raw_fd(),
                libc::IPPROTO_TCP,
                TCP_RXT_CONNDROPTIME,
                (&raw const seconds).cast(),
                size_of_val(&seconds) as libc::socklen_t,
            );
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawSocket;
        use windows_sys::Win32::Networking::WinSock::{setsockopt, IPPROTO_TCP, SOCKET, TCP_MAXRT};
        let seconds = UNACKNOWLEDGED_LIMIT.as_secs() as i32;
        // SAFETY: the socket is open, and the value is a DWORD of the given size.
        unsafe {
            setsockopt(
                tcp.as_raw_socket() as SOCKET,
                IPPROTO_TCP,
                TCP_MAXRT,
                (&raw const seconds).cast(),
                size_of_val(&seconds) as i32,
            );
        }
    }
}

/// Connect and log in. `verify` checks the server's host key before any
/// secret is sent. The session is in blocking mode.
pub fn open_session(
    login: &SshLogin,
    verify: impl FnOnce(&Session) -> Result<(), String>,
) -> Result<Session, String> {
    let tcp = connect_tcp(&login.host, login.port)?;
    let socket = tcp.try_clone().map_err(|e| format!("Connection failed: {e}"))?;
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
            userauth_password(&session, socket, &login.username, password)?;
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

/// Log in with a password. Many servers only take it as the answer to a prompt.
fn userauth_password(
    session: &Session,
    socket: TcpStream,
    username: &str,
    password: &str,
) -> Result<(), String> {
    let failed = |e: ssh2::Error| format!("Auth failed: {e}");
    // Also asks the server to let us in without a password.
    let methods = match session.auth_methods(username) {
        Ok(methods) => methods.to_string(),
        Err(_) if session.authenticated() => return Ok(()),
        Err(e) => return Err(failed(e)),
    };
    let offers = |method| methods.split(',').any(|m| m == method);
    let prompts = offers("keyboard-interactive");
    if !prompts && !offers("password") {
        return Err(format!(
            "Auth failed: the server doesn't accept passwords, only {}",
            methods.replace(',', ", ")
        ));
    }

    if offers("password") {
        match session.userauth_password(username, password) {
            Err(_) if prompts && !connection_lost(session) => {}
            result => return result.map_err(failed),
        }
    }
    let mut prompt = PasswordPrompt {
        password: Some(password),
        socket,
        problem: None,
    };
    let result = session.userauth_keyboard_interactive(username, &mut prompt);
    match prompt.problem {
        Some(problem) => Err(format!("Auth failed: {problem}")),
        None => result.map_err(failed),
    }
}

/// Answers the password prompt of a server, and nothing else.
struct PasswordPrompt<'a> {
    /// Taken by the first prompt
    password: Option<&'a str>,
    socket: TcpStream,
    problem: Option<String>,
}

impl KeyboardInteractivePrompt for PasswordPrompt<'_> {
    fn prompt(&mut self, _username: &str, _instructions: &str, prompts: &[Prompt]) -> Vec<String> {
        let mut answers = Vec::new();
        for prompt in prompts {
            let answer = self.password.filter(|_| asks_for_password(&prompt.text));
            let Some(password) = answer else {
                self.problem = Some(if asks_for_password(&prompt.text) {
                    "the server asked for the password again".into()
                } else {
                    format!(
                        "the server asks for \"{}\", and Badami can only answer a password prompt",
                        prompt.text.trim().trim_end_matches(':')
                    )
                });
                // libssh2 always sends an answer. An empty one could lock the
                // account after a few times, so end the connection instead.
                self.socket.shutdown(Shutdown::Both).ok();
                return Vec::new();
            };
            self.password = None;
            answers.push(password.to_string());
        }
        answers
    }
}

/// Whether a prompt wants the password of the account, in the languages that
/// servers are likely to use.
fn asks_for_password(prompt: &str) -> bool {
    const PASSWORD: [&str; 12] = [
        "password", "passwd", "kata sandi", "passwort", "mot de passe", "contraseña", "senha",
        "wachtwoord", "пароль", "密码", "密碼", "パスワード",
    ];
    const SOMETHING_ELSE: [&str; 6] = ["one-time", "one time", "otp", "code", "token", "new"];
    let prompt = prompt.to_lowercase();
    // The name of the account can follow, as in "Password for decoder@web:".
    let wanted = prompt.split(" for ").next().unwrap_or_default();
    PASSWORD.iter().any(|w| wanted.contains(w)) && !SOMETHING_ELSE.iter().any(|w| wanted.contains(w))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_answers_prompts_for_the_account_password() {
        for prompt in ["Password: ", "Password for decoder@otp.test:", "Kata sandi:", "Mot de passe :"] {
            assert!(asks_for_password(prompt), "{prompt}");
        }
        for prompt in [
            "Verification code: ",
            "One-time password (OATH) for `tester': ",
            "New password: ",
            "Passcode or option (1-3): ",
            "",
        ] {
            assert!(!asks_for_password(prompt), "{prompt}");
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_new_connection_ends_by_itself_when_the_other_side_is_gone() {
        use std::os::fd::AsRawFd;
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let tcp = connect_tcp("127.0.0.1", listener.local_addr().unwrap().port()).unwrap();
        let option = |name| {
            let mut value: libc::c_int = 0;
            let mut size = size_of_val(&value) as libc::socklen_t;
            // SAFETY: the value is an int of the given size.
            let result = unsafe {
                libc::getsockopt(tcp.as_raw_fd(), libc::IPPROTO_TCP, name, (&raw mut value).cast(), &mut size)
            };
            assert_eq!(result, 0);
            value
        };
        assert!(SockRef::from(&tcp).keepalive().unwrap());
        assert_eq!(option(libc::TCP_KEEPALIVE), 15);
        assert_eq!(option(libc::TCP_KEEPINTVL), 5);
        assert_eq!(option(libc::TCP_KEEPCNT), 4);
        assert_eq!(option(0x80), 20);
    }
}

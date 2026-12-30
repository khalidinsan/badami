//! The ignored tests need the Linux test server: `source env.sh`, then
//! `cargo test --lib ssh -- --ignored --test-threads 1`.

use super::*;
use sha2::{Digest, Sha256};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::mpsc::RecvTimeoutError;

#[test]
fn a_split_character_waits_for_its_rest() {
    for text in ["é", "€", "😀", "a😀é€b"] {
        let bytes = text.as_bytes();
        for split in 1..bytes.len() {
            let mut buffer = bytes[..split].to_vec();
            let mut shown = take_text(&mut buffer, false);
            assert!(buffer.len() < 4);
            buffer.extend_from_slice(&bytes[split..]);
            shown.push_str(&take_text(&mut buffer, false));
            assert_eq!(shown, text, "split at {split}");
            assert!(buffer.is_empty());
        }
    }
}

#[test]
fn invalid_bytes_do_not_hold_up_what_follows() {
    let mut buffer = b"a\xffb\x80\xbf".to_vec();
    assert_eq!(take_text(&mut buffer, false), "a\u{fffd}b\u{fffd}\u{fffd}");
    assert!(buffer.is_empty());

    // The start of a character, followed by something else.
    let mut buffer = b"caf\xe9".to_vec();
    assert_eq!(take_text(&mut buffer, false), "caf");
    buffer.extend_from_slice(b" ok");
    assert_eq!(take_text(&mut buffer, false), "\u{fffd} ok");
}

#[test]
fn the_end_of_the_output_includes_half_a_character() {
    let mut buffer = b"end\xf0\x9f".to_vec();
    assert_eq!(take_text(&mut buffer, true), "end\u{fffd}");
    assert!(buffer.is_empty());
}

// ── Against the test server ──────────────────────────────────────────

fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set; source env.sh of the test server"))
}

fn login(port: u16) -> SshLogin {
    SshLogin {
        host: env("BADAMI_TEST_SSH_HOST"),
        port,
        username: env("BADAMI_TEST_SSH_USER"),
        auth_type: "password".into(),
        password: Some(env("BADAMI_TEST_SSH_PASSWORD")),
        pem_content: None,
        passphrase: None,
    }
}

fn port() -> u16 {
    env("BADAMI_TEST_SSH_PORT").parse().unwrap()
}

struct Terminal {
    session: SshSession,
    reports: mpsc::Receiver<Report>,
}

impl Terminal {
    fn open(port: u16) -> Self {
        let session = ssh_auth::open_session(&login(port), |_| Ok(())).unwrap();
        let shell = open_shell(&session, 80, 24).unwrap();
        let (handle, worker) = Worker::new(session, shell, 30, true).unwrap();
        let (sender, reports) = mpsc::channel();
        thread::spawn(move || worker.run(|report| drop(sender.send(report))));
        let terminal = Self { session: handle, reports };
        // Without line editing and echo, so only commands print.
        terminal.enter("PS1=; stty -echo; bind 'set enable-bracketed-paste off'; echo rea''dy");
        terminal.until("ready");
        terminal
    }

    fn ask<T>(&self, request: impl FnOnce(Reply<T>) -> Request) -> Result<T, String> {
        let (reply, answer) = oneshot::channel();
        self.session.send(request(reply))?;
        answer.blocking_recv().unwrap_or_else(|_| Err(connection_lost()))
    }

    fn write(&self, data: impl Into<Vec<u8>>) -> Result<(), String> {
        self.ask(|reply| Request::Write(data.into(), reply))
    }

    fn enter(&self, command: &str) {
        self.write(format!("{command}\r")).unwrap();
    }

    fn exec(&self, command: &str) -> Result<CommandResult, String> {
        self.ask(|reply| Request::Exec(command.into(), reply))
    }

    /// Show output until `marker` comes by, and return all of it.
    fn until(&self, marker: &str) -> String {
        let mut text = String::new();
        let deadline = Instant::now() + Duration::from_secs(60);
        while !text.contains(marker) {
            match self.reports.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(Report::Output(more)) => {
                    let _ = self.session.send(Request::Acknowledge(more.encode_utf16().count()));
                    text.push_str(&more);
                }
                Ok(Report::Silent(_)) => {}
                other => panic!("{other:?} while waiting for {marker:?} after {text:?}"),
            }
        }
        text
    }

    /// How the session ends, and how long that took.
    fn end(&self, limit: Duration) -> (End, Duration) {
        let started = Instant::now();
        loop {
            match self.reports.recv_timeout(limit.saturating_sub(started.elapsed())) {
                Ok(Report::Ended(end)) => return (end, started.elapsed()),
                Ok(_) => {}
                Err(e) => panic!("still connected after {:?}: {e}", started.elapsed()),
            }
        }
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        let _ = self.session.send(Request::Close);
    }
}

#[test]
#[ignore = "needs the test server"]
fn shows_characters_that_arrive_in_two_parts() {
    let terminal = Terminal::open(port());
    terminal.enter("printf 'a\\xf0\\x9f'; sleep 0.3; printf '\\x98\\x80b\\xe2'; sleep 0.3; printf '\\x82\\xacc\\n'");
    assert_eq!(terminal.until("c").trim_end(), "a😀b€c");
}

#[test]
#[ignore = "needs the test server"]
fn a_slow_terminal_holds_back_200_mb_and_loses_nothing() {
    const SIZE: usize = 200_000_000;
    let terminal = Terminal::open(port());
    terminal.enter(&format!("stty -onlcr; head -c {SIZE} /dev/zero | tr '\\0' x; echo; echo do''ne"));
    let (mut received, mut waiting) = (0, 0);
    let mut unshown = VecDeque::new();
    loop {
        match terminal.reports.recv_timeout(Duration::from_millis(1)) {
            Ok(Report::Output(text)) => {
                waiting += text.len();
                assert!(waiting <= UNSEEN_LIMIT + READ_SIZE + 4, "{waiting} characters wait");
                unshown.push_back(text);
                continue;
            }
            Err(RecvTimeoutError::Timeout) => {}
            other => panic!("{other:?}"),
        }
        // Nothing comes anymore: show all that waits, and see how it goes on.
        let mut last = String::new();
        let mut shown = 0;
        for text in unshown.drain(..) {
            received += text.bytes().filter(|b| *b == b'x').count();
            shown += text.len();
            last = text;
        }
        waiting = 0;
        if last.contains("done") {
            break;
        }
        terminal.session.send(Request::Acknowledge(shown)).unwrap();
    }
    assert_eq!(received, SIZE);
}

#[test]
#[ignore = "needs the test server"]
fn ctrl_c_stops_a_flood() {
    let terminal = Terminal::open(port());
    terminal.enter("yes");
    // Nothing is shown at all, so the server is held back.
    thread::sleep(Duration::from_secs(2));
    let started = Instant::now();
    terminal.write("\x03").unwrap();
    terminal.enter("echo stop''ped");
    assert!(started.elapsed() < Duration::from_millis(500), "input waited {:?}", started.elapsed());
    let rest = terminal.until("stopped");
    assert!(started.elapsed() < Duration::from_secs(2), "stopped after {:?}", started.elapsed());
    let most = UNSEEN_LIMIT + SHELL_WINDOW as usize + 4 * READ_SIZE;
    assert!(rest.len() < most, "{} more bytes", rest.len());
}

#[test]
#[ignore = "needs the test server"]
fn a_paste_of_1_mb_arrives_whole() {
    let terminal = Terminal::open(port());
    let paste: Vec<u8> = (0..1024 * 1024u32).map(|i| b'!' + (i.wrapping_mul(2_654_435_761) >> 26) as u8).collect();
    // With echo, so as much comes back at the same time.
    terminal.enter("mkdir -p ~/ssh; stty raw echo; echo go; head -c 1048576 > ~/ssh/paste; stty sane -echo; echo; sha256sum < ~/ssh/paste; rm -r ~/ssh; echo do''ne");
    terminal.until("go");
    let session = terminal.session.clone();
    let data = paste.clone();
    let writer = thread::spawn(move || {
        for part in data.chunks(64 * 1024) {
            let (reply, answer) = oneshot::channel();
            session.send(Request::Write(part.to_vec(), reply)).unwrap();
            answer.blocking_recv().unwrap().unwrap();
        }
    });
    let output = terminal.until("done");
    writer.join().unwrap();
    let sum: String = Sha256::digest(&paste).iter().map(|b| format!("{b:02x}")).collect();
    assert!(output.contains(&sum), "{}", &output[output.len() - 200..]);
}

#[test]
#[ignore = "needs the test server"]
fn commands_run_beside_a_busy_shell() {
    let terminal = Terminal::open(port());
    let session = terminal.session.clone();
    let slow = thread::spawn(move || {
        let (reply, answer) = oneshot::channel();
        session.send(Request::Exec("sleep 3; echo slow; exit 3".into(), reply)).unwrap();
        answer.blocking_recv().unwrap().unwrap()
    });
    thread::sleep(Duration::from_millis(500));
    let started = Instant::now();
    terminal.enter("echo typ''ed");
    terminal.until("typed");
    assert!(started.elapsed() < Duration::from_millis(500), "typing waited {:?}", started.elapsed());

    terminal.enter("yes");
    terminal.until("y");
    let result = terminal.exec("head -c 3000000 /dev/zero | tr '\\0' x; echo oops >&2").unwrap();
    assert_eq!((result.stdout.len(), result.truncated), (EXEC_OUTPUT_LIMIT, true));
    assert_eq!((result.stderr.as_str(), result.exit_code), ("oops\n", 0));

    let result = slow.join().unwrap();
    assert_eq!((result.stdout.as_str(), result.exit_code), ("slow\n", 3));
}

#[test]
#[ignore = "needs the test server"]
fn many_commands_at_once_all_get_an_answer() {
    let terminal = Terminal::open(port());
    let answers: Vec<_> = (0..8)
        .map(|i| {
            let (reply, answer) = oneshot::channel();
            terminal.session.send(Request::Exec(format!("sleep 0.2; echo {i}"), reply)).unwrap();
            answer
        })
        .collect();
    for (i, answer) in answers.into_iter().enumerate() {
        assert_eq!(answer.blocking_recv().unwrap().unwrap().stdout, format!("{i}\n"));
    }
    // And their channels are free again: a server allows ten.
    for _ in 0..12 {
        terminal.exec("true").unwrap();
    }
}

#[test]
#[ignore = "needs the test server"]
fn tells_a_shell_that_ended_from_one_that_was_killed() {
    let terminal = Terminal::open(port());
    let session = terminal.session.clone();
    let running = thread::spawn(move || {
        let (reply, answer) = oneshot::channel();
        session.send(Request::Exec("sleep 2; echo finished".into(), reply)).unwrap();
        answer.blocking_recv().unwrap()
    });
    thread::sleep(Duration::from_millis(500));
    terminal.enter("exit");
    assert_eq!(terminal.end(Duration::from_secs(5)).0, End::Shell);
    assert_eq!(running.join().unwrap().unwrap().stdout, "finished\n");
    assert!(terminal.write("x").is_err_and(|e| e.starts_with(SESSION_LOST)));

    let terminal = Terminal::open(port());
    terminal.enter("kill -HUP $$");
    assert_eq!(terminal.end(Duration::from_secs(5)).0, End::Lost);
}

#[test]
#[ignore = "needs the test server"]
fn closing_ends_the_shell_on_the_server() {
    let watcher = Terminal::open(port());
    for busy in [false, true] {
        let terminal = Terminal::open(port());
        terminal.enter("echo pid:$$:");
        let pid = terminal.until(":\r\n");
        let pid = pid.split(':').nth(1).unwrap().to_string();
        if busy {
            terminal.enter("yes");
            thread::sleep(Duration::from_secs(1));
        }
        drop(terminal);
        thread::sleep(Duration::from_secs(3));
        let left = watcher.exec(&format!("ps -p {pid} -o pid=")).unwrap();
        assert_eq!(left.stdout, "", "busy: {busy}");
    }
}

#[test]
#[ignore = "needs the test server"]
fn logs_in_to_a_server_that_asks_for_the_password() {
    let port = env("BADAMI_TEST_SSH_KBD_PORT").parse().unwrap();
    let terminal = Terminal::open(port);
    assert_eq!(terminal.exec("whoami").unwrap().stdout.trim(), env("BADAMI_TEST_SSH_USER"));
}

#[test]
#[ignore = "needs the test server"]
fn a_wrong_password_is_reported_as_one() {
    for port in ["BADAMI_TEST_SSH_PORT", "BADAMI_TEST_SSH_KBD_PORT"] {
        let mut login = login(env(port).parse().unwrap());
        login.password = Some("wrong".into());
        let error = ssh_auth::open_session(&login, |_| Ok(())).err().unwrap();
        assert!(error.starts_with("Auth failed:"), "{error}");
        assert!(error.contains("Authentication failed"), "{error}");
    }
}

const PASS: u8 = 0;
/// Keep everything for later
const HOLD: u8 = 1;
/// Throw everything away, but stay connected
const DROP: u8 = 2;

/// Sits before the test server, like a VPN that can lose the other side.
fn proxy() -> (u16, Arc<AtomicU8>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port_here = listener.local_addr().unwrap().port();
    let mode = Arc::new(AtomicU8::new(PASS));
    let passing = Arc::clone(&mode);
    thread::spawn(move || {
        let (here, _) = listener.accept().unwrap();
        let there = TcpStream::connect((env("BADAMI_TEST_SSH_HOST"), port())).unwrap();
        let pass = |mut from: TcpStream, mut to: TcpStream, mode: Arc<AtomicU8>| {
            thread::spawn(move || {
                let mut buffer = [0; 16 * 1024];
                while let Ok(n @ 1..) = from.read(&mut buffer) {
                    while mode.load(Ordering::SeqCst) == HOLD {
                        thread::sleep(Duration::from_millis(20));
                    }
                    if mode.load(Ordering::SeqCst) == PASS && to.write_all(&buffer[..n]).is_err() {
                        break;
                    }
                }
                let _ = to.shutdown(Shutdown::Both);
            });
        };
        pass(here.try_clone().unwrap(), there.try_clone().unwrap(), Arc::clone(&passing));
        pass(there, here, passing);
    });
    (port_here, mode)
}

#[test]
#[ignore = "needs the test server"]
fn notices_a_connection_that_went_silent() {
    let (idle_port, idle_mode) = proxy();
    let (typing_port, typing_mode) = proxy();
    let idle = Terminal::open(idle_port);
    let typing = Terminal::open(typing_port);
    // Until both know that this server answers.
    thread::sleep(Duration::from_secs(1));
    idle_mode.store(DROP, Ordering::SeqCst);
    typing_mode.store(DROP, Ordering::SeqCst);

    typing.write("x").unwrap();
    let (end, took) = typing.end(Duration::from_secs(60));
    assert_eq!(end, End::Lost);
    assert!((25..=31).contains(&took.as_secs()), "after input: {took:?}");
    let (end, rest) = idle.end(Duration::from_secs(60));
    assert_eq!(end, End::Lost);
    assert!((took + rest).as_secs() <= 42, "idle: {:?}", took + rest);
    assert!(idle.write("x").is_err_and(|e| e.starts_with(SESSION_LOST)));
}

#[test]
#[ignore = "needs the test server"]
fn a_connection_that_stalls_goes_on_afterwards() {
    let (port, mode) = proxy();
    let terminal = Terminal::open(port);
    thread::sleep(Duration::from_secs(1));
    mode.store(HOLD, Ordering::SeqCst);
    terminal.enter("echo la''te");
    let report = terminal.reports.recv_timeout(Duration::from_secs(12)).unwrap();
    assert_eq!(report, Report::Silent(true));
    mode.store(PASS, Ordering::SeqCst);
    let mut reports = terminal.reports.iter().take(2).collect::<Vec<_>>();
    reports.sort_by_key(|r| matches!(r, Report::Output(_)));
    assert_eq!(reports, [Report::Silent(false), Report::Output("late\r\n".into())]);
}

#[test]
#[ignore = "needs the test server"]
fn an_idle_terminal_stays_connected() {
    let terminal = Terminal::open(port());
    thread::sleep(Duration::from_secs(50));
    terminal.enter("echo still''here");
    terminal.until("stillhere");
}

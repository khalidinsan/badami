//! Badami as the browser starts it: passes messages between the extension and
//! the running Badami, and ends with the browser. It knows no secrets of its own.

use super::protocol::{failure, id_of};
use super::transport::{self, Lines, Message};
use super::{browsers, store, HOST_NAME};
use serde_json::{json, Value};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt};
use tokio::sync::mpsc;

/// How soon a browser notices that Badami was started
const RETRY: Duration = Duration::from_millis(500);

/// Chromium passes the extension's origin, Firefox the path of our manifest.
pub fn is_host_call(first_argument: Option<&str>) -> bool {
    first_argument.is_some_and(|argument| {
        argument.starts_with("chrome-extension://")
            || Path::new(argument).file_name().is_some_and(|name| {
                name == format!("{HOST_NAME}.json").as_str() || name == browsers::FIREFOX_MANIFEST
            })
    })
}

/// Runs until the browser closes the pipe.
pub fn run() {
    let Some(dir) = folder() else { return };
    let Ok(runtime) = tokio::runtime::Builder::new_current_thread().enable_all().build() else {
        return;
    };
    let (sender, input) = mpsc::channel(16);
    // Reading stdin can't be cancelled, so it has a thread that ends with the process
    std::thread::spawn(move || {
        let mut stdin = std::io::stdin().lock();
        while let Ok(Some(message)) = transport::read_frame(&mut stdin) {
            if sender.blocking_send(message).is_err() {
                break;
            }
        }
    });
    let _ = runtime.block_on(relay(&dir, input, &mut std::io::stdout().lock()));
}

fn folder() -> Option<PathBuf> {
    // For tests with a real host process
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("BADAMI_BROWSER_FOLDER") {
        return Some(dir.into());
    }
    Some(super::folder(&dirs::data_dir()?.join("com.khalid.badami")))
}

struct Link {
    lines: Lines<Pin<Box<dyn AsyncRead>>>,
    output: Pin<Box<dyn AsyncWrite>>,
}

impl Link {
    async fn open(dir: &Path, browser: Option<&str>) -> Option<Self> {
        let (input, output) = tokio::io::split(transport::connect(dir).await.ok()?);
        let mut link = Link { lines: Lines::new(Box::pin(input)), output: Box::pin(output) };
        let introduction = json!({ "id": null, "type": "host", "browser": browser }).to_string();
        link.send(introduction.as_bytes()).await.ok()?;
        Some(link)
    }

    async fn send(&mut self, message: &[u8]) -> std::io::Result<()> {
        self.output.write_all(message).await?;
        self.output.write_all(b"\n").await?;
        self.output.flush().await
    }
}

fn refusal(dir: &Path, id: &Value) -> Vec<u8> {
    let (code, message) = if store::is_turned_off(dir) {
        ("denied", "Turned off in Badami.")
    } else {
        ("not_running", "Badami isn't running. Open it and try again.")
    };
    failure(id, code, message)
}

async fn relay(
    dir: &Path,
    mut input: mpsc::Receiver<Message>,
    output: &mut impl Write,
) -> std::io::Result<()> {
    let browser = browsers::calling_browser();
    let mut link = Link::open(dir, browser).await;
    // Requests that Badami has not answered yet
    let mut open: Vec<Value> = Vec::new();
    let mut retry = tokio::time::interval(RETRY);
    retry.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        let has_link = link.is_some();
        let next_line = async {
            match &mut link {
                Some(link) => link.lines.next().await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            message = input.recv() => {
                let Some(mut message) = message else { return Ok(()) };
                let id = id_of(&message);
                if id.is_null() {
                    let answer = failure(&Value::Null, "bad_request", "This isn't a request.");
                    transport::write_frame(output, &answer)?;
                    continue;
                };
                // Between tokens only: JSON has no line breaks inside strings
                message.iter_mut().filter(|byte| **byte == b'\n').for_each(|byte| *byte = b' ');
                if link.is_none() {
                    link = Link::open(dir, browser).await;
                }
                let sent = match &mut link {
                    Some(link) => link.send(&message).await.is_ok(),
                    None => false,
                };
                if sent {
                    open.push(id);
                } else {
                    link = None;
                    transport::write_frame(output, &refusal(dir, &id))?;
                }
            }
            line = next_line => match line {
                Ok(Some(line)) => {
                    let id = id_of(&line);
                    open.retain(|waiting| *waiting != id);
                    transport::write_frame(output, &line)?;
                }
                _ => link = None,
            },
            _ = retry.tick(), if !has_link => link = Link::open(dir, browser).await,
        }
        if link.is_none() {
            for id in open.drain(..) {
                transport::write_frame(output, &refusal(dir, &id))?;
            }
        }
    }
}

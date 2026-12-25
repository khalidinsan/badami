//! HTTP transport for AI providers.
//!
//! Requests go through Rust because custom and local endpoints rarely send the
//! CORS headers a webview would need.

use serde::Serialize;
use std::collections::HashMap;
use std::error::Error;
use std::sync::Mutex;
use std::time::Duration;
use tauri::ipc::Channel;
use tokio::sync::oneshot;

pub struct AiState {
    client: reqwest::Client,
    /// Dropping or firing a sender stops the request with that id.
    running: Mutex<HashMap<String, oneshot::Sender<()>>>,
}

impl AiState {
    pub fn new() -> Self {
        Self {
            client: reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(15))
                // Reasoning models can stay silent for minutes.
                .read_timeout(Duration::from_secs(300))
                .build()
                .expect("static HTTP client configuration"),
            running: Mutex::default(),
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", content = "data", rename_all = "lowercase")]
pub enum AiEvent {
    /// The payload of one server-sent `data:` line.
    Data(String),
    /// The stream is complete. The command may return before the last events
    /// reach the webview, so this marks the end.
    End,
}

#[derive(Debug, Serialize)]
pub struct AiResponse {
    pub status: u16,
    /// `None` when the body was streamed as events.
    pub body: Option<String>,
}

/// Send a request. With `stream`, a successful response arrives as events.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn ai_request(
    state: tauri::State<'_, AiState>,
    request_id: String,
    method: String,
    url: String,
    headers: HashMap<String, String>,
    body: Option<String>,
    stream: bool,
    on_event: Channel<AiEvent>,
) -> Result<AiResponse, String> {
    let method = method
        .parse::<reqwest::Method>()
        .map_err(|_| format!("Invalid HTTP method: {method}"))?;
    let mut request = state.client.request(method, &url);
    for (name, value) in headers {
        request = request.header(name, value);
    }
    if let Some(body) = body {
        request = request.body(body);
    }

    let (stop, stopped) = oneshot::channel();
    state
        .running
        .lock()
        .unwrap()
        .insert(request_id.clone(), stop);
    let result = tokio::select! {
        result = send(request, stream, &on_event) => result,
        _ = stopped => Err("cancelled".into()),
    };
    state.running.lock().unwrap().remove(&request_id);
    result
}

#[tauri::command]
pub fn ai_cancel(state: tauri::State<'_, AiState>, request_id: String) {
    state.running.lock().unwrap().remove(&request_id);
}

async fn send(
    request: reqwest::RequestBuilder,
    stream: bool,
    on_event: &Channel<AiEvent>,
) -> Result<AiResponse, String> {
    let mut response = request.send().await.map_err(describe)?;
    let status = response.status();
    if !stream || !status.is_success() {
        return Ok(AiResponse {
            status: status.as_u16(),
            body: Some(response.text().await.map_err(describe)?),
        });
    }

    let emit = |line: &[u8]| -> Result<(), String> {
        match line.strip_prefix(b"data:") {
            // Decode whole lines: a chunk can end in the middle of a character.
            Some(data) => on_event
                .send(AiEvent::Data(
                    String::from_utf8_lossy(data).trim().to_string(),
                ))
                .map_err(|e| e.to_string()),
            None => Ok(()),
        }
    };
    let mut pending: Vec<u8> = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(describe)? {
        pending.extend_from_slice(&chunk);
        let mut start = 0;
        while let Some(len) = pending[start..].iter().position(|b| *b == b'\n') {
            emit(&pending[start..start + len])?;
            start += len + 1;
        }
        pending.drain(..start);
    }
    emit(&pending)?;
    on_event.send(AiEvent::End).map_err(|e| e.to_string())?;
    Ok(AiResponse {
        status: status.as_u16(),
        body: None,
    })
}

/// The innermost cause, such as "connection refused". reqwest's own message
/// only says that sending failed.
fn describe(error: reqwest::Error) -> String {
    let error = error.without_url();
    let mut cause: &dyn Error = &error;
    while let Some(source) = cause.source() {
        cause = source;
    }
    if error.is_timeout() {
        "the request timed out".into()
    } else {
        cause.to_string()
    }
}

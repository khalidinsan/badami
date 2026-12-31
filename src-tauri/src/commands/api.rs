use reqwest::header::{HeaderMap, HeaderName, HeaderValue, CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::error::Error;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;
use tokio::sync::Notify;

/// Longest part of a response body sent to the UI. The rest goes to a file.
const PREVIEW_LIMIT: usize = 5 * 1024 * 1024;

pub struct ApiState {
    /// Runs in progress. Notifying one cancels it. A cancel that arrives before
    /// its run started leaves a stored permit, so it still works.
    running: Mutex<HashMap<String, Arc<Notify>>>,
    /// Full bodies of responses the UI can only show partly, one file per run
    dir: PathBuf,
}

impl ApiState {
    pub fn new() -> Self {
        let dir = std::env::temp_dir().join("badami-api");
        // Left over from the previous launch
        let _ = std::fs::remove_dir_all(&dir);
        Self {
            running: Mutex::default(),
            dir,
        }
    }

    fn run(&self, run_id: &str) -> Arc<Notify> {
        self.running
            .lock()
            .unwrap()
            .entry(run_id.to_string())
            .or_default()
            .clone()
    }

    fn body_file(&self, run_id: &str) -> Result<PathBuf, String> {
        if run_id.is_empty()
            || !run_id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-')
        {
            return Err("Invalid run id".into());
        }
        Ok(self.dir.join(run_id))
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct KV {
    pub key: String,
    pub value: String,
}

#[derive(Debug, Deserialize)]
pub struct RequestBody {
    pub body_type: String,
    pub content: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct AuthPayload {
    pub auth_type: String,
    pub config: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
pub struct RequestPayload {
    pub method: String,
    pub url: String,
    pub headers: Vec<KV>,
    pub params: Vec<KV>,
    pub body: Option<RequestBody>,
    pub auth: AuthPayload,
    pub disable_ssl_verify: bool,
    pub timeout_seconds: u64,
}

#[derive(Debug, Serialize)]
pub struct CookieEntry {
    pub name: String,
    pub value: String,
    pub domain: String,
}

#[derive(Debug, Serialize)]
pub struct RequestResponse {
    pub status: u16,
    pub status_text: String,
    pub headers: Vec<KV>,
    /// Decoded text, at most `PREVIEW_LIMIT` bytes of it. Empty when `is_binary`.
    pub body: String,
    pub body_size: usize,
    /// `body` is only the start. `api_save_response` writes all of it.
    pub truncated: bool,
    pub is_binary: bool,
    pub elapsed_ms: u64,
    pub cookies: Vec<CookieEntry>,
}

fn build_auth_headers(auth: &AuthPayload) -> Vec<(String, String)> {
    let mut headers = Vec::new();
    match auth.auth_type.as_str() {
        "bearer" => {
            if let Some(cfg) = &auth.config {
                let token = cfg.get("token").and_then(|v| v.as_str()).unwrap_or("");
                if !token.is_empty() {
                    headers.push(("Authorization".to_string(), format!("Bearer {}", token)));
                }
            }
        }
        "basic" => {
            if let Some(cfg) = &auth.config {
                let username = cfg.get("username").and_then(|v| v.as_str()).unwrap_or("");
                let password = cfg.get("password").and_then(|v| v.as_str()).unwrap_or("");
                use base64::Engine;
                let encoded = base64::engine::general_purpose::STANDARD
                    .encode(format!("{}:{}", username, password));
                headers.push(("Authorization".to_string(), format!("Basic {}", encoded)));
            }
        }
        "api_key" => {
            if let Some(cfg) = &auth.config {
                let key = cfg.get("key").and_then(|v| v.as_str()).unwrap_or("");
                let value = cfg.get("value").and_then(|v| v.as_str()).unwrap_or("");
                let add_to = cfg
                    .get("add_to")
                    .and_then(|v| v.as_str())
                    .unwrap_or("header");
                if add_to == "header" && !key.is_empty() {
                    headers.push((key.to_string(), value.to_string()));
                }
                // "query" is handled by api_key_query
            }
        }
        "oauth2" => {
            // OAuth2: the frontend should have already fetched the token
            // and placed it in config.cached_token
            if let Some(cfg) = &auth.config {
                let token = cfg
                    .get("cached_token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if !token.is_empty() {
                    headers.push(("Authorization".to_string(), format!("Bearer {}", token)));
                }
            }
        }
        _ => {} // "none" or unknown
    }
    headers
}

/// The `(name, value)` of an API key configured to go in the query string.
fn api_key_query(auth: &AuthPayload) -> Option<(&str, &str)> {
    let cfg = auth
        .config
        .as_ref()
        .filter(|_| auth.auth_type == "api_key")?;
    let get = |name| cfg.get(name).and_then(|v| v.as_str()).unwrap_or("");
    (get("add_to") == "query" && !get("key").is_empty()).then(|| (get("key"), get("value")))
}

/// Send a request. `previous_run_id` is the run this one replaces in the UI.
#[tauri::command]
pub async fn api_send_request(
    state: tauri::State<'_, ApiState>,
    run_id: String,
    previous_run_id: Option<String>,
    payload: RequestPayload,
) -> Result<RequestResponse, String> {
    if let Some(previous) = previous_run_id {
        let _ = tokio::fs::remove_file(state.body_file(&previous)?).await;
    }
    run_request(&state, &run_id, &payload).await
}

/// Stop a request. Dropping it closes the connection.
#[tauri::command]
pub fn api_cancel_request(state: tauri::State<'_, ApiState>, run_id: String) {
    state.run(&run_id).notify_one();
}

/// Write the whole response of a run to `path`.
#[tauri::command]
pub async fn api_save_response(
    state: tauri::State<'_, ApiState>,
    run_id: String,
    path: String,
) -> Result<(), String> {
    let source = state.body_file(&run_id)?;
    if !source.exists() {
        return Err("The full response is no longer available. Send the request again.".into());
    }
    tokio::fs::copy(source, path)
        .await
        .map(|_| ())
        .map_err(|e| format!("Couldn't write the file: {e}"))
}

async fn run_request(
    state: &ApiState,
    run_id: &str,
    payload: &RequestPayload,
) -> Result<RequestResponse, String> {
    let file = state.body_file(run_id)?;
    let cancel = state.run(run_id);
    let result = tokio::select! {
        result = send(payload, &file) => result,
        _ = cancel.notified() => Err("Request cancelled".into()),
    };
    state.running.lock().unwrap().remove(run_id);
    if result.is_err() {
        let _ = tokio::fs::remove_file(&file).await;
    }
    result
}

async fn send(payload: &RequestPayload, file: &Path) -> Result<RequestResponse, String> {
    let request = build_request(payload)?;

    let start = Instant::now();
    let mut response = request
        .send()
        .await
        .map_err(|e| describe("Couldn't get a response", e, payload))?;

    let status = response.status();
    let host = response.url().host_str().unwrap_or("").to_string();
    let cookies = response
        .cookies()
        .map(|c| CookieEntry {
            name: c.name().to_string(),
            value: c.value().to_string(),
            domain: c.domain().unwrap_or(&host).to_string(),
        })
        .collect();
    let headers = response
        .headers()
        .iter()
        .map(|(k, v)| KV {
            key: k.to_string(),
            value: String::from_utf8_lossy(v.as_bytes()).into_owned(),
        })
        .collect();
    let content_type = response.headers().get(CONTENT_TYPE).cloned();

    let mut preview: Vec<u8> = Vec::new();
    let mut body_size = 0;
    let mut out: Option<tokio::fs::File> = None;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| describe("Connection closed while reading the response", e, payload))?
    {
        body_size += chunk.len();
        if out.is_none() && body_size > PREVIEW_LIMIT {
            out = Some(create_body_file(file, &preview).await?);
        }
        if let Some(out) = &mut out {
            out.write_all(&chunk).await.map_err(write_error)?;
        }
        let room = PREVIEW_LIMIT - preview.len();
        preview.extend_from_slice(&chunk[..chunk.len().min(room)]);
    }
    let elapsed_ms = start.elapsed().as_millis() as u64;

    let is_binary = looks_binary(content_type.as_ref(), &preview);
    if is_binary && out.is_none() {
        out = Some(create_body_file(file, &preview).await?);
    }
    if let Some(out) = &mut out {
        out.flush().await.map_err(write_error)?;
    }
    let truncated = body_size > preview.len();
    let mut body = if is_binary {
        String::new()
    } else {
        decode(content_type, preview).await?
    };
    if truncated {
        // The cut can fall in the middle of a character.
        body.truncate(body.trim_end_matches('\u{FFFD}').len());
    }

    Ok(RequestResponse {
        status: status.as_u16(),
        status_text: status.canonical_reason().unwrap_or("Unknown").to_string(),
        headers,
        body,
        body_size,
        truncated,
        is_binary,
        elapsed_ms,
        cookies,
    })
}

fn build_request(payload: &RequestPayload) -> Result<reqwest::RequestBuilder, String> {
    let client = reqwest::Client::builder()
        .danger_accept_invalid_certs(payload.disable_ssl_verify)
        .timeout(Duration::from_secs(payload.timeout_seconds))
        .cookie_store(true)
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;

    let method: reqwest::Method = payload
        .method
        .parse()
        .map_err(|_| format!("Invalid HTTP method: {}", payload.method))?;

    let mut url = reqwest::Url::parse(&payload.url).map_err(|e| format!("Invalid URL: {e}"))?;
    for p in &payload.params {
        url.query_pairs_mut().append_pair(&p.key, &p.value);
    }
    if let Some((key, value)) = api_key_query(&payload.auth) {
        url.query_pairs_mut().append_pair(key, value);
    }

    let mut headers = HeaderMap::new();
    for h in &payload.headers {
        let (name, value) = parse_header(&h.key, &h.value)?;
        headers.append(name, value);
    }
    for (key, value) in build_auth_headers(&payload.auth) {
        let (name, value) = parse_header(&key, &value)?;
        headers.insert(name, value);
    }

    let content = payload
        .body
        .as_ref()
        .and_then(|b| Some((b.body_type.as_str(), b.content.as_deref()?)));
    match content {
        Some(("json", _)) => {
            headers
                .entry(CONTENT_TYPE)
                .or_insert(HeaderValue::from_static("application/json"));
        }
        // The generated header carries the boundary of the parts.
        Some(("form_data", _)) => {
            headers.remove(CONTENT_TYPE);
        }
        _ => {}
    }

    let request = client.request(method, url).headers(headers);
    Ok(match content {
        Some(("json" | "raw", content)) => request.body(content.to_string()),
        Some(("urlencoded", content)) => {
            let fields: Vec<_> = parse_form(content)?
                .into_iter()
                .map(|f| (f.key, f.value))
                .collect();
            request.form(&fields)
        }
        Some(("form_data", content)) => request.multipart(
            parse_form(content)?
                .into_iter()
                .fold(reqwest::multipart::Form::new(), |form, f| {
                    form.text(f.key, f.value)
                }),
        ),
        Some((other, _)) => return Err(format!("Unsupported body type: {other}")),
        None => request,
    })
}

/// Errors name the header but not its value, which can be a secret.
fn parse_header(key: &str, value: &str) -> Result<(HeaderName, HeaderValue), String> {
    let name = HeaderName::from_bytes(key.trim().as_bytes()).map_err(|_| {
        format!("\"{key}\" isn't a valid header name. Remove spaces and special characters.")
    })?;
    let value = HeaderValue::from_str(value.trim()).map_err(|_| {
        format!("The value of the \"{key}\" header has characters that can't be sent, such as a line break.")
    })?;
    Ok((name, value))
}

fn parse_form(content: &str) -> Result<Vec<KV>, String> {
    serde_json::from_str(content).map_err(|e| format!("The form body couldn't be read: {e}"))
}

async fn create_body_file(path: &Path, start: &[u8]) -> Result<tokio::fs::File, String> {
    if let Some(dir) = path.parent() {
        tokio::fs::create_dir_all(dir).await.map_err(write_error)?;
    }
    let mut file = tokio::fs::File::create(path).await.map_err(write_error)?;
    file.write_all(start).await.map_err(write_error)?;
    Ok(file)
}

fn write_error(e: std::io::Error) -> String {
    format!("Couldn't store the response: {e}")
}

fn looks_binary(content_type: Option<&HeaderValue>, start: &[u8]) -> bool {
    if start.is_empty() {
        return false;
    }
    let content_type = content_type
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mime = content_type.split(';').next().unwrap_or("").trim();
    let known = ["image/", "audio/", "video/", "font/"]
        .iter()
        .any(|prefix| mime.starts_with(prefix))
        && mime != "image/svg+xml";
    known
        || ["application/pdf", "application/zip", "application/gzip"].contains(&mime)
        // Text has no NUL bytes, except in UTF-16 and UTF-32.
        || (!content_type.contains("charset=utf-16")
            && !content_type.contains("charset=utf-32")
            && !start.starts_with(&[0xFF, 0xFE])
            && !start.starts_with(&[0xFE, 0xFF])
            && start[..start.len().min(8192)].contains(&0))
}

/// Decode with the charset of the response, which reqwest only does for a
/// `Response`.
pub(crate) async fn decode(content_type: Option<HeaderValue>, bytes: Vec<u8>) -> Result<String, String> {
    let mut response = tauri::http::Response::new(bytes);
    if let Some(content_type) = content_type {
        response.headers_mut().insert(CONTENT_TYPE, content_type);
    }
    reqwest::Response::from(response)
        .text()
        .await
        .map_err(|e| format!("Couldn't decode the response: {e}"))
}

/// What failed and its innermost cause, such as "connection refused".
/// The URL may carry an API key, so keep it out.
fn describe(what: &str, error: reqwest::Error, payload: &RequestPayload) -> String {
    let error = error.without_url();
    if error.is_timeout() {
        return format!(
            "{what}: no answer within {} seconds",
            payload.timeout_seconds
        );
    }
    format!("{what}: {}", root_cause(&error))
}

fn root_cause(error: &dyn Error) -> String {
    let mut cause = error;
    while let Some(source) = cause.source() {
        cause = source;
    }
    cause.to_string()
}

/// Fetch an OAuth2 token using client_credentials grant
#[tauri::command]
pub async fn api_fetch_oauth2_token(
    token_url: String,
    client_id: String,
    client_secret: String,
    scope: String,
) -> Result<serde_json::Value, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;
    let mut params = vec![
        ("grant_type", "client_credentials".to_string()),
        ("client_id", client_id),
        ("client_secret", client_secret),
    ];
    if !scope.is_empty() {
        params.push(("scope", scope));
    }

    let error = |e: reqwest::Error| {
        let e = e.without_url();
        if e.is_timeout() {
            "The token server didn't answer within 30 seconds".to_string()
        } else {
            format!("Couldn't reach the token server: {}", root_cause(&e))
        }
    };
    let response = client
        .post(token_url.trim())
        .form(&params)
        .send()
        .await
        .map_err(error)?;
    let status = response.status();
    let body = response.text().await.map_err(error)?;
    token_from_response(status, &body)
}

/// Servers report bad credentials with a 4xx, and some with a 200.
fn token_from_response(
    status: reqwest::StatusCode,
    body: &str,
) -> Result<serde_json::Value, String> {
    let json: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
    let has_token = json
        .get("access_token")
        .and_then(|v| v.as_str())
        .is_some_and(|token| !token.is_empty());
    if status.is_success() && has_token {
        return Ok(json);
    }
    let reason = ["error_description", "error"]
        .iter()
        .find_map(|key| json.get(key)?.as_str());
    Err(match reason {
        Some(reason) => format!("The token server refused the request: {reason}"),
        None => format!("The token server answered {status} without an access token"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncReadExt;
    use tokio::net::{TcpListener, TcpStream};

    async fn read_request(stream: &mut TcpStream) -> String {
        let mut data = Vec::new();
        let mut buf = [0; 4096];
        loop {
            let n = stream.read(&mut buf).await.unwrap();
            data.extend_from_slice(&buf[..n]);
            let text = String::from_utf8_lossy(&data).into_owned();
            let Some((head, body)) = text.split_once("\r\n\r\n") else {
                continue;
            };
            let length = head
                .lines()
                .find_map(|l| {
                    l.to_lowercase()
                        .strip_prefix("content-length: ")?
                        .parse()
                        .ok()
                })
                .unwrap_or(0);
            if n == 0 || body.len() >= length {
                return text;
            }
        }
    }

    /// Answer one request with `answer`, close the connection, and return what
    /// was received together with the outcome.
    async fn exchange(
        answer: Vec<u8>,
        edit: impl FnOnce(&mut RequestPayload),
    ) -> (String, Result<RequestResponse, String>, ApiState) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut payload = payload(&listener);
        edit(&mut payload);
        let state = state();
        let server = async {
            let (mut stream, _) = listener.accept().await.unwrap();
            let request = read_request(&mut stream).await;
            stream.write_all(&answer).await.unwrap();
            stream.shutdown().await.unwrap();
            request
        };
        let (request, result) = tokio::join!(server, run_request(&state, "run-1", &payload));
        (request, result, state)
    }

    fn state() -> ApiState {
        ApiState {
            running: Mutex::default(),
            dir: std::env::temp_dir().join(format!("badami-api-test-{}", rand::random::<u64>())),
        }
    }

    fn payload(listener: &TcpListener) -> RequestPayload {
        RequestPayload {
            method: "POST".into(),
            url: format!("http://{}/x", listener.local_addr().unwrap()),
            headers: vec![],
            params: vec![],
            body: None,
            auth: AuthPayload {
                auth_type: "none".into(),
                config: None,
            },
            disable_ssl_verify: false,
            timeout_seconds: 10,
        }
    }

    fn kv(key: &str, value: &str) -> KV {
        KV {
            key: key.into(),
            value: value.into(),
        }
    }

    #[tokio::test]
    async fn cancel_closes_the_connection() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let (payload, state) = (payload(&listener), state());
        let server = async {
            let (mut stream, _) = listener.accept().await.unwrap();
            read_request(&mut stream).await;
            state.run("run-1").notify_one();
            // Reads nothing once the client has gone away.
            tokio::time::timeout(Duration::from_secs(5), stream.read(&mut [0; 16])).await
        };
        let (closed, result) = tokio::join!(server, run_request(&state, "run-1", &payload));
        assert_eq!(result.unwrap_err(), "Request cancelled");
        assert!(matches!(closed, Ok(Ok(0) | Err(_))));
        assert!(state.running.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn cancel_before_the_run_starts_still_stops_it() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let (payload, state) = (payload(&listener), state());
        state.run("run-1").notify_one();
        let run = run_request(&state, "run-1", &payload);
        let result = tokio::time::timeout(Duration::from_secs(5), run);
        assert_eq!(result.await.unwrap().unwrap_err(), "Request cancelled");
    }

    #[tokio::test]
    async fn body_cut_off_midway_is_an_error() {
        let answer = b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\npartial".to_vec();
        let (_, result, _) = exchange(answer, |_| {}).await;
        let error = result.unwrap_err();
        assert!(
            error.starts_with("Connection closed while reading the response"),
            "{error}"
        );
    }

    #[tokio::test]
    async fn returns_cookies() {
        let answer = b"HTTP/1.1 200 OK\r\nSet-Cookie: a=1; Path=/\r\nSet-Cookie: b=2; Domain=example.com\r\nContent-Length: 2\r\n\r\nok".to_vec();
        let (_, result, _) = exchange(answer, |_| {}).await;
        let response = result.unwrap();
        let cookies: Vec<_> = response
            .cookies
            .iter()
            .map(|c| (c.name.as_str(), c.value.as_str(), c.domain.as_str()))
            .collect();
        assert_eq!(
            cookies,
            [("a", "1", "127.0.0.1"), ("b", "2", "example.com")]
        );
        assert_eq!(response.body, "ok");
    }

    #[tokio::test]
    async fn large_and_binary_bodies_keep_every_byte_in_a_file() {
        for (mime, bytes) in [
            ("text/plain", "é".repeat(PREVIEW_LIMIT).into_bytes()),
            ("image/png", vec![0x89, b'P', 0, 0xFF]),
        ] {
            let mut answer = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\n\r\n",
                bytes.len()
            )
            .into_bytes();
            answer.extend_from_slice(&bytes);
            let (_, result, state) = exchange(answer, |_| {}).await;
            let response = result.unwrap();
            assert_eq!(response.body_size, bytes.len());
            assert_eq!(response.is_binary, mime == "image/png");
            assert_eq!(response.truncated, mime == "text/plain");
            assert!(response.body.len() <= PREVIEW_LIMIT && !response.body.contains('\u{FFFD}'));
            assert!(std::fs::read(state.body_file("run-1").unwrap()).unwrap() == bytes);
            std::fs::remove_dir_all(&state.dir).unwrap();
        }
    }

    #[tokio::test]
    async fn content_type_is_sent_once() {
        let ok = || b"HTTP/1.1 204 No Content\r\n\r\n".to_vec();
        let body = |kind: &str, content: &str| {
            Some(RequestBody {
                body_type: kind.into(),
                content: Some(content.into()),
            })
        };
        let types = |request: &str| -> Vec<String> {
            request
                .lines()
                .filter_map(|l| {
                    l.to_lowercase()
                        .strip_prefix("content-type: ")
                        .map(String::from)
                })
                .collect()
        };

        let (request, ..) = exchange(ok(), |p| p.body = body("json", "{}")).await;
        assert_eq!(types(&request), ["application/json"]);

        let (request, ..) = exchange(ok(), |p| {
            p.headers = vec![kv("content-type", "application/vnd.api+json")];
            p.body = body("json", "{}");
        })
        .await;
        assert_eq!(types(&request), ["application/vnd.api+json"]);

        let (request, ..) = exchange(ok(), |p| {
            p.headers = vec![kv("Content-Type", "multipart/form-data")];
            p.body = body("form_data", r#"[{"key":"a","value":"\"1\"\n"}]"#);
        })
        .await;
        assert!(request.contains("multipart/form-data; boundary="));
        assert!(!request.contains("multipart/form-data\r\n"));
    }

    #[tokio::test]
    async fn invalid_header_names_the_header() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut payload = payload(&listener);
        payload.headers = vec![kv("X-Token", "a\nsecret")];
        let error = build_request(&payload).unwrap_err();
        assert!(
            error.contains("X-Token") && !error.contains("secret"),
            "{error}"
        );
    }

    #[test]
    fn token_errors_are_reported() {
        let refused = token_from_response(reqwest::StatusCode::OK, r#"{"error":"invalid_client"}"#);
        assert!(refused.unwrap_err().contains("invalid_client"));
        assert!(token_from_response(reqwest::StatusCode::BAD_GATEWAY, "<html>").is_err());
        assert!(token_from_response(reqwest::StatusCode::OK, r#"{"access_token":"t"}"#).is_ok());
    }
}

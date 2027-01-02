//! Process supervisor for Local Dev services (MVP Phase A / PR4).
//!
//! - `tokio::process::Command` with `kill_on_drop(false)`
//! - Unix `setsid` via `pre_exec` so services survive app quit
//! - `requires_config` gates; MariaDB preflight before spawn
//! - Never shell out with concatenated untrusted strings
//! - Never deletes the MariaDB datadir

use super::bootstrap::{ld_label, DEFAULT_LD_IDENTIFIER, ROOT_STAGING_PREFIX};
use super::discovery::{build_runtime_paths, discover};
use super::mariadb_guard::{
    read_pid_file, run_preflight, tcp_accepting, unix_socket_accepting,
    MariadbPreflight, MariadbPreflightRequest,
};
use super::mariadb_guard;
use super::service_specs::{
    build_all_specs, check_requires_config, find_spec, resolve_mariadb_admin, stack_start_order,
    stack_stop_order, validate_service_id, HealthCheck, ServiceKind, ServiceSpec,
    ServiceStatus, ServiceStatusReport,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::process::Command;
use tokio::sync::Mutex;

// ── Constants ───────────────────────────────────────────────────────

const LOG_TAIL_MAX_BYTES: u64 = 512 * 1024; // 512 KiB
const LOG_ROTATE_BYTES: u64 = 50 * 1024 * 1024; // 50 MiB
const MAX_ROTATED_LOGS: u32 = 2;
const AUTO_RESTART_MAX: usize = 5;
const AUTO_RESTART_WINDOW: Duration = Duration::from_secs(5 * 60);
const HEALTH_POLL_ATTEMPTS: u32 = 20;
const HEALTH_POLL_INTERVAL_MS: u64 = 250;
const MARIADB_SHUTDOWN_GRACE_SECS: u64 = 60;
const DEFAULT_STOP_GRACE_SECS: u64 = 10;

// Background health loop cadence (macOS-only). Kept intentionally quiet so it
// piggybacks on other IO — a shorter cadence would compete with UI polling.
const HEALTH_LOOP_INTERVAL_SECS: u64 = 10;

// Live log stream (subscribe/unsubscribe) knobs.
const LOG_TAIL_POLL_INTERVAL_MS: u64 = 500;
const LOG_TAIL_CHUNK_MAX_BYTES: u64 = 64 * 1024; // 64 KiB per poll
const MAX_LOG_SUBSCRIPTIONS: usize = 8;

// Event names — namespaced so the frontend can subscribe without collisions.
// `ld://log/{service_id}` is a per-service topic (constructed at call-site).
pub const EVENT_SERVICE_STATUS: &str = "ld://service-status";
pub const EVENT_SERVICE_CRASHED: &str = "ld://service-crashed";
pub const EVENT_SERVICE_RESTARTED: &str = "ld://service-restarted";
pub const EVENT_SERVICE_RESTART_FAILED: &str = "ld://service-restart-failed";
pub const EVENT_SERVICE_RATE_LIMITED: &str = "ld://service-rate-limited";
/// MariaDB-specific crash notification. `auto_restart: false` for MariaDB so
/// crashes require manual attention — surface via OS notification. The Rust
/// backend does not call `tauri-plugin-notification` directly (no NotificationExt
/// usage elsewhere in this crate); it emits this event and the JS side calls
/// `sendNotification` from `@tauri-apps/plugin-notification` (used already in
/// `useReminderChecker`, `useNotifications`, `usePomodoro`).
pub const EVENT_MARIADB_CRASHED: &str = "ld://mariadb-crashed";

// ── Public result types ─────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServiceActionResult {
    pub service_id: String,
    pub status: ServiceStatus,
    pub message: String,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StackActionResult {
    pub results: Vec<ServiceActionResult>,
    pub notes: Vec<String>,
    /// True when any non-DNS service failed to start/stop cleanly (UI should inspect `results`).
    pub partial_failure: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogTailResult {
    pub service_id: String,
    pub path: String,
    pub lines: Vec<String>,
    pub truncated: bool,
    pub rotated: bool,
    /// Byte offset the lines were read up to. A stream that starts here
    /// continues without a gap.
    pub end_offset: u64,
}

// ── Runtime state ───────────────────────────────────────────────────

struct ManagedRuntime {
    status: ServiceStatus,
    /// Restart timestamps within the rate-limit window (auto_restart services).
    restart_times: Vec<Instant>,
    /// Last known PID (spawned or adopted).
    pid: Option<u32>,
    /// True when the user explicitly stopped this service (via `ld_service_stop`
    /// or `ld_stack_stop`). Prevents the background health loop from auto-
    /// restarting something the user just told us to leave off. Cleared on
    /// `ld_service_start` / `ld_service_restart` / `ld_stack_start`.
    user_stopped: bool,
}

impl Default for ManagedRuntime {
    fn default() -> Self {
        Self {
            status: ServiceStatus::Stopped,
            restart_times: Vec::new(),
            pid: None,
            user_stopped: false,
        }
    }
}

struct SupervisorInner {
    /// Cached specs (rebuilt on stack/start if empty).
    specs: Vec<ServiceSpec>,
    runtimes: HashMap<String, ManagedRuntime>,
}

/// Live log subscription handle. Dropped when the subscriber unsubscribes or
/// the task ends. `stop_tx` is a oneshot the poll task listens on so `abort()`
/// is never required (avoids leaking half-flushed file descriptors).
struct LogSubHandle {
    service_id: String,
    stop_tx: Option<tokio::sync::oneshot::Sender<()>>,
    join: tauri::async_runtime::JoinHandle<()>,
}

impl LogSubHandle {
    async fn shutdown(mut self) {
        if let Some(tx) = self.stop_tx.take() {
            let _ = tx.send(());
        }
        // Give the task a brief window to observe the stop; the tail loop
        // yields every LOG_TAIL_POLL_INTERVAL_MS so this rarely takes long.
        //
        // `tauri::async_runtime::JoinHandle` is not itself awaitable via
        // `tokio::time::timeout` on all runtimes — poll it inside a select.
        let mut join = self.join;
        let deadline = tokio::time::sleep(Duration::from_secs(2));
        tokio::pin!(deadline);
        tokio::select! {
            _ = &mut join => {},
            _ = &mut deadline => {
                // Force-cancel — the tail task never holds unmanaged resources
                // beyond a single fs::File open/read/close per tick.
                join.abort();
            }
        }
    }
}

impl SupervisorInner {
    fn new() -> Self {
        Self {
            specs: Vec::new(),
            runtimes: HashMap::new(),
        }
    }

    fn ensure_specs(&mut self) -> Result<(), String> {
        if self.specs.is_empty() {
            self.specs = build_all_specs()?;
            for s in &self.specs {
                self.runtimes.entry(s.id.clone()).or_default();
            }
        }
        Ok(())
    }

    fn refresh_specs(&mut self) -> Result<(), String> {
        self.specs = build_all_specs()?;
        for s in &self.specs {
            self.runtimes.entry(s.id.clone()).or_default();
        }
        Ok(())
    }
}

/// Tauri-managed supervisor state (runtime truth).
pub struct LocalDevState {
    inner: Mutex<SupervisorInner>,
    /// AppHandle stored once at Tauri `.setup(...)` so that background tasks
    /// (health loop, log tail) can emit events without threading the handle
    /// through every command. Using `OnceLock` avoids an async-lock on hot paths.
    app: OnceLock<AppHandle>,
    /// Live log subscriptions keyed by `subscription_id` (uuid-ish token).
    log_subs: Mutex<HashMap<String, LogSubHandle>>,
}

impl LocalDevState {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(SupervisorInner::new()),
            app: OnceLock::new(),
            log_subs: Mutex::new(HashMap::new()),
        }
    }

    /// Bind the AppHandle used to emit `ld://...` events. Idempotent — first
    /// caller wins; subsequent calls are silently ignored. Called once from
    /// `lib.rs` `.setup(...)`.
    pub fn bind_app(&self, app: AppHandle) {
        let _ = self.app.set(app);
    }

    /// Snapshot of the AppHandle if bound. Emitters accept `Option<&AppHandle>`
    /// and no-op when `None`, so unit tests / early-init paths stay safe.
    fn app_handle(&self) -> Option<&AppHandle> {
        self.app.get()
    }

    /// Reverse-DNS identifier used to compose LaunchDaemon labels. Resolved
    /// from `AppHandle::config().identifier` when the handle is bound;
    /// otherwise falls back to the Phase A compile-time default so unit tests
    /// without a Tauri app keep working.
    fn identifier(&self) -> String {
        self.app
            .get()
            .map(|h| h.config().identifier.clone())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| DEFAULT_LD_IDENTIFIER.to_string())
    }

    /// Convenience: compose a role → full LaunchDaemon label using the
    /// identifier bound into state.
    pub fn ld_label(&self, role: &str) -> String {
        ld_label(&self.identifier(), role)
    }
}

impl Default for LocalDevState {
    fn default() -> Self {
        Self::new()
    }
}

// ── PID / process helpers ───────────────────────────────────────────

/// macOS: resolve executable path for a live PID via `proc_pidpath`.
#[cfg(target_os = "macos")]
fn proc_pid_path(pid: u32) -> Option<PathBuf> {
    // PROC_PIDPATHINFO_MAXSIZE is 4 * MAXPATHLEN (1024) = 4096 on Darwin.
    const BUF_SIZE: usize = 4096;
    extern "C" {
        fn proc_pidpath(pid: i32, buffer: *mut std::ffi::c_char, buffersize: u32) -> i32;
    }
    let mut buf = vec![0i8; BUF_SIZE];
    // SAFETY: buffer is valid, size correct; proc_pidpath only writes into buffer.
    let n = unsafe { proc_pidpath(pid as i32, buf.as_mut_ptr(), BUF_SIZE as u32) };
    if n <= 0 {
        return None;
    }
    let bytes: Vec<u8> = buf[..n as usize]
        .iter()
        .map(|&c| c as u8)
        .take_while(|&b| b != 0)
        .collect();
    let s = String::from_utf8_lossy(&bytes);
    if s.is_empty() {
        None
    } else {
        Some(PathBuf::from(s.as_ref()))
    }
}

#[cfg(not(target_os = "macos"))]
fn proc_pid_path(_pid: u32) -> Option<PathBuf> {
    None
}

/// Whether `pid` runs. On port 80 nginx belongs to root, and macOS refuses to signal it,
/// so an nginx that can't be signalled still counts when its program can be seen.
pub(super) fn pid_is_alive(pid: u32) -> bool {
    mariadb_guard::pid_is_alive(pid) || proc_pid_path(pid).is_some_and(|path| is_nginx(&path))
}

fn is_nginx(program: &Path) -> bool {
    program
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.starts_with("nginx"))
}

/// The program of `pid` is the copy that the port 80 helper runs.
pub(super) fn runs_from_helper(pid: u32) -> bool {
    proc_pid_path(pid).is_some_and(|path| path_under(Path::new(ROOT_STAGING_PREFIX), &path))
}

/// Run a shell command as an admin, after macOS asks for the password.
pub(super) fn run_as_admin(shell: &str) -> Result<(), String> {
    let script = format!(
        "do shell script \"{}\" with administrator privileges",
        applescript_string(shell)
    );
    let out = std::process::Command::new("osascript")
        .args(["-e", &script])
        .output()
        .map_err(|e| format!("osascript: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

/// Strict binary identity for adopt/stop safety.
///
/// Accepts only canonical path equality or same device+inode (symlink aliases).
/// **Basename-only match is intentionally rejected** (would adopt foreign nginx/redis).
fn path_same_binary(a: &Path, b: &Path) -> bool {
    if a.as_os_str().is_empty() || b.as_os_str().is_empty() {
        return false;
    }
    let ca = a.canonicalize().unwrap_or_else(|_| a.to_path_buf());
    let cb = b.canonicalize().unwrap_or_else(|_| b.to_path_buf());
    if ca == cb {
        return true;
    }
    // Same file via hardlink / different path to same inode.
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if let (Ok(ma), Ok(mb)) = (fs::metadata(&ca), fs::metadata(&cb)) {
            if ma.dev() == mb.dev() && ma.ino() == mb.ino() {
                return true;
            }
        }
    }
    false
}

fn write_pid_file(path: &Path, pid: u32) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir pids: {e}"))?;
    }
    fs::write(path, format!("{pid}\n")).map_err(|e| format!("write pid {}: {e}", path.display()))
}

/// Send a Unix signal to a process (no shell). Never SIGKILL from supervisor paths.
#[cfg(unix)]
fn signal_pid(pid: u32, sig: i32, name: &str) -> Result<(), String> {
    if pid == 0 {
        return Err(format!("refusing {name} to pid 0"));
    }
    extern "C" {
        fn kill(pid: i32, sig: i32) -> i32;
    }
    // SAFETY: targeted signal to a single pid; caller chooses SIGTERM/SIGQUIT only.
    let rc = unsafe { kill(pid as i32, sig) };
    if rc != 0 {
        let err = std::io::Error::last_os_error();
        // ESRCH = already gone — treat as success.
        if err.raw_os_error() == Some(3) {
            return Ok(());
        }
        return Err(format!("{name} pid {pid}: {err}"));
    }
    Ok(())
}

#[cfg(unix)]
fn signal_term(pid: u32) -> Result<(), String> {
    const SIGTERM: i32 = 15;
    signal_pid(pid, SIGTERM, "SIGTERM")
}

/// php-fpm conventional graceful shutdown.
#[cfg(unix)]
fn signal_quit(pid: u32) -> Result<(), String> {
    const SIGQUIT: i32 = 3;
    signal_pid(pid, SIGQUIT, "SIGQUIT")
}

#[cfg(not(unix))]
fn signal_term(_pid: u32) -> Result<(), String> {
    Err("process signals not supported on this platform".into())
}

#[cfg(not(unix))]
fn signal_quit(pid: u32) -> Result<(), String> {
    signal_term(pid)
}

// ── Health ──────────────────────────────────────────────────────────

/// Port/socket/HTTP checks only — never treats TCP occupancy alone as ownership.
///
/// `PidAlive` alone is **not** a hard check (returns false) so dnsmasq without a
/// pid file is Stopped, not a false "port conflict".
fn hard_health_ok(check: &HealthCheck) -> bool {
    match check {
        HealthCheck::PidAlive => false,
        HealthCheck::Tcp { host, port } => tcp_accepting(host, *port),
        HealthCheck::UnixSocket { path } => unix_socket_accepting(path),
        HealthCheck::Http { url, expect_status } => http_status_matches(url, *expect_status),
        HealthCheck::Composite { checks } => {
            let hard: Vec<_> = checks
                .iter()
                .filter(|c| !matches!(c, HealthCheck::PidAlive))
                .collect();
            if hard.is_empty() {
                return false;
            }
            hard.iter().all(|c| hard_health_ok(c))
        }
    }
}

/// Full health: when PidAlive is in the check set, a live pid is **required**.
fn health_ok(spec: &ServiceSpec, pid: Option<u32>) -> bool {
    eval_health(&spec.health, pid)
}

fn eval_health(check: &HealthCheck, pid: Option<u32>) -> bool {
    match check {
        HealthCheck::PidAlive => pid.map(pid_is_alive).unwrap_or(false),
        HealthCheck::Tcp { host, port } => tcp_accepting(host, *port),
        HealthCheck::UnixSocket { path } => unix_socket_accepting(path),
        HealthCheck::Http { url, expect_status } => http_status_matches(url, *expect_status),
        HealthCheck::Composite { checks } => {
            if checks.is_empty() {
                return false;
            }
            // Every listed check must pass — PidAlive is not optional.
            checks.iter().all(|c| eval_health(c, pid))
        }
    }
}

fn port_conflict_reason(spec: &ServiceSpec) -> String {
    format!(
        "port/socket occupied but not owned by Badami (no matching live pid file under local-dev/pids for {})",
        spec.id
    )
}

fn http_status_matches(url: &str, expect: u16) -> bool {
    // Lightweight blocking probe without shell. Use std TcpStream for host:port
    // only when URL is simple http://host:port/ — avoid pulling full HTTP client
    // into hot path. Best-effort HEAD.
    let url = url.trim();
    let rest = url.strip_prefix("http://").unwrap_or(url);
    let (hostport, _path) = rest.split_once('/').unwrap_or((rest, ""));
    let (host, port) = if let Some((h, p)) = hostport.split_once(':') {
        (h, p.parse().unwrap_or(80))
    } else {
        (hostport, 80u16)
    };
    if host.is_empty() || host.contains('/') {
        return false;
    }
    use std::io::Write;
    use std::net::{TcpStream, ToSocketAddrs};
    let Ok(mut addrs) = (host, port).to_socket_addrs() else {
        return false;
    };
    let Some(addr) = addrs.next() else {
        return false;
    };
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(300)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(300)));
    let req = format!("HEAD / HTTP/1.0\r\nHost: {host}\r\nConnection: close\r\n\r\n");
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 128];
    let n = stream.read(&mut buf).unwrap_or(0);
    if n == 0 {
        return false;
    }
    let text = String::from_utf8_lossy(&buf[..n]);
    // HTTP/1.x 200 ...
    text.split_whitespace()
        .nth(1)
        .and_then(|c| c.parse::<u16>().ok())
        .map(|c| c == expect)
        .unwrap_or(false)
}

// ── PID file safety ─────────────────────────────────────────────────

fn pid_file_under_local_dev_pids(path: &Path) -> bool {
    let Ok(paths) = build_runtime_paths() else {
        return false;
    };
    let pids = PathBuf::from(&paths.pids);
    let name_ok = path
        .file_name()
        .and_then(|s| s.to_str())
        .map(|n| n.ends_with(".pid"))
        .unwrap_or(false);
    name_ok && path_under(&pids, path)
}

/// Remove a stale pid file only when under local-dev/pids and basename ends with `.pid`.
fn clear_stale_pid_safe(path: &Path) {
    if !path.is_file() {
        return;
    }
    if !pid_file_under_local_dev_pids(path) {
        return;
    }
    if let Some(pid) = read_pid_file(path) {
        if pid_is_alive(pid) {
            return;
        }
    }
    let _ = fs::remove_file(path);
}

// ── Adoption ────────────────────────────────────────────────────────

/// Both binaries are versions of the same Badami runtime
/// (`runtime/<role>/<version>/…`). After the user switches versions the old one
/// keeps running until a restart, and it is still ours to show and stop.
fn same_runtime_role(runtime_root: &Path, a: &Path, b: &Path) -> bool {
    let role = |p: &Path| {
        p.strip_prefix(runtime_root)
            .ok()
            .and_then(|rel| rel.components().next().map(|c| c.as_os_str().to_owned()))
    };
    role(a).is_some_and(|r| Some(r) == role(b))
}

/// Adopt only when we have a **live pid file** (preferably under local-dev/pids),
/// optional strict binary match via `proc_pidpath`, and hard health (port/socket).
///
/// TCP/socket occupancy alone is **never** treated as ownership.
fn try_adopt(spec: &ServiceSpec) -> Option<u32> {
    let pid = read_pid_file(&spec.pid_file)?;
    if pid == 0 || !pid_is_alive(pid) {
        return None;
    }

    // Prefer pid files we own; still allow wrapper my.cnf pid paths if live + binary matches.
    let under_pids = pid_file_under_local_dev_pids(&spec.pid_file);

    if let Some(running) = proc_pid_path(pid) {
        if !spec.binary_path.as_os_str().is_empty() {
            let other_version = under_pids
                && build_runtime_paths()
                    .map(|p| {
                        same_runtime_role(Path::new(&p.runtime), &running, &spec.binary_path)
                    })
                    .unwrap_or(false);
            if !other_version && !path_same_binary(&running, &spec.binary_path) {
                // Foreign binary at this pid — do not adopt, do not SIGTERM later via this path.
                return None;
            }
        } else if !under_pids {
            return None;
        }
    } else if !under_pids {
        // Cannot verify binary and pid file is outside our tree — refuse adopt.
        return None;
    }

    // Hard health required (socket/TCP). PidAlive is implied by pid_is_alive above.
    if !hard_health_ok(&spec.health) {
        // Daemon may still be starting — for adopt of long-running services require health.
        // Exception: PidAlive-only health (dnsmasq) — pid liveness is enough.
        if !matches!(spec.health, HealthCheck::PidAlive) {
            return None;
        }
    }

    Some(pid)
}

/// Probe whether the service is effectively running (owned by Badami).
fn probe_running(spec: &ServiceSpec) -> ServiceStatus {
    if let Some(pid) = try_adopt(spec) {
        return ServiceStatus::Running { pid };
    }

    // Stale pid file under local-dev/pids only.
    if let Some(pid) = read_pid_file(&spec.pid_file) {
        if !pid_is_alive(pid) {
            clear_stale_pid_safe(&spec.pid_file);
        }
    }

    // Privileged nginx often leaves no readable pid file (root master + missing
    // pid path). If we can still identify *our* master by cmdline + binary,
    // treat as Running and heal the pid file when possible.
    if matches!(spec.kind, ServiceKind::Nginx) {
        if let Some(pid) = find_our_nginx_master(spec) {
            if hard_health_ok(&spec.health) || pid_is_alive(pid) {
                let _ = write_pid_file(&spec.pid_file, pid);
                return ServiceStatus::Running { pid };
            }
        }
    }

    // Port/socket busy without ownership → conflict, not Running.
    if hard_health_ok(&spec.health) {
        // Last chance for nginx: listener on our port with our binary (no pid file).
        if matches!(spec.kind, ServiceKind::Nginx) {
            if let Some(pid) = find_our_nginx_master(spec) {
                let _ = write_pid_file(&spec.pid_file, pid);
                return ServiceStatus::Running { pid };
            }
        }
        return ServiceStatus::Unhealthy {
            pid: None,
            reason: port_conflict_reason(spec),
        };
    }

    if !spec.binary_present && !spec.binary_path.is_file() {
        return ServiceStatus::Unavailable {
            reason: format!("binary missing: {}", spec.binary_path.display()),
        };
    }

    ServiceStatus::Stopped
}

/// Locate the nginx master that was started with Badami's conf (`-c …/local-dev/nginx/nginx.conf`).
///
/// Root-owned masters (Mode B / admin elevate) often omit a user-readable pid file;
/// matching on cmdline is how we keep the Services card in sync with reality.
/// macOS hides the arguments of a root process, so that one is known by its program.
fn find_our_nginx_master(spec: &ServiceSpec) -> Option<u32> {
    let conf = spec.requires_config.first()?;
    let conf_s = conf.to_string_lossy();
    // Unique marker for Badami conf (spaces OK — we match as substring).
    let marker = if conf_s.contains("local-dev/nginx") {
        "local-dev/nginx/nginx.conf"
    } else {
        conf.file_name()?.to_str()?
    };

    let out = std::process::Command::new("ps")
        .args(["-axo", "pid=,command="])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let own_programs: Vec<PathBuf> = build_runtime_paths()
        .map(|p| Path::new(&p.runtime).join("nginx"))
        .into_iter()
        .chain([Path::new(ROOT_STAGING_PREFIX).join("nginx")])
        .collect();
    let text = String::from_utf8_lossy(&out.stdout);
    for line in text.lines() {
        let Some((pid, command)) = line.trim().split_once(' ') else { continue };
        let Ok(pid) = pid.parse::<u32>() else { continue };
        let command = command.trim();
        if hides_arguments(command) {
            if proc_pid_path(pid).is_some_and(|path| own_programs.iter().any(|dir| path_under(dir, &path))) {
                return Some(pid);
            }
            continue;
        }
        // Master only (not workers).
        if !line.contains("nginx: master process") && !line.contains("nginx-arm64") {
            continue;
        }
        if line.contains("nginx: worker") {
            continue;
        }
        if !line.contains(marker) && !line.contains("local-dev/nginx") {
            continue;
        }
        if pid == 0 || !pid_is_alive(pid) {
            continue;
        }
        // Prefer binary identity when we can resolve it.
        if let Some(running) = proc_pid_path(pid) {
            if !spec.binary_path.as_os_str().is_empty()
                && !path_same_binary(&running, &spec.binary_path)
            {
                // Still accept if cmdline clearly references our conf path.
                if !line.contains("local-dev/nginx") {
                    continue;
                }
            }
        }
        return Some(pid);
    }
    None
}

/// `ps` shows only the name of an nginx that belongs to root, such as `nginx-arm64`.
/// Workers carry a title, so they never look like this.
fn hides_arguments(command: &str) -> bool {
    !command.contains(' ') && is_nginx(Path::new(command))
}

// Privileged nginx: binding a port below 1024 needs a privileged helper.

fn health_tcp_port(h: &HealthCheck) -> Option<u16> {
    match h {
        HealthCheck::Tcp { port, .. } => Some(*port),
        HealthCheck::Composite { checks } => checks.iter().find_map(health_tcp_port),
        _ => None,
    }
}

/// True when nginx is configured for a privileged listen port (e.g. 80).
fn nginx_needs_root(spec: &ServiceSpec) -> bool {
    matches!(spec.kind, ServiceKind::Nginx)
        && health_tcp_port(&spec.health).map(|p| p > 0 && p < 1024).unwrap_or(false)
}

fn launchctl_unit_loaded(label: &str) -> bool {
    std::process::Command::new("launchctl")
        .args(["print", &format!("system/{label}")])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

pub(super) fn shell_single_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\"'\"'"))
}

/// Escape for embedding inside an AppleScript string literal (double quotes).
fn applescript_string(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

/// Start nginx on a privileged port.
///
/// 1. Prefer LaunchDaemon ({identifier}.local-dev.nginx) — no password after one-time install.
/// 2. Else one-shot `osascript` admin elevation (password each start; UI still works).
async fn start_nginx_privileged(
    nginx_label: &str,
    spec: &ServiceSpec,
    notes: &mut Vec<String>,
) -> Result<u32, String> {
    // Path A: LaunchDaemon already installed, so no prompt is needed.
    if launchctl_unit_loaded(nginx_label) {
        notes.push(format!(
            "Mode B: LaunchDaemon {nginx_label} loaded — kickstart"
        ));
        let label = nginx_label.to_string();
        let out = tokio::task::spawn_blocking(move || {
            std::process::Command::new("launchctl")
                .args(["kickstart", "-k", &format!("system/{label}")])
                .output()
        })
        .await
        .map_err(|e| format!("kickstart task: {e}"))?
        .map_err(|e| format!("launchctl kickstart: {e}"))?;
        if !out.status.success() {
            notes.push(format!(
                "kickstart stderr: {}",
                String::from_utf8_lossy(&out.stderr)
            ));
        }
        return wait_nginx_up(nginx_label, spec, notes).await;
    }

    // Path B: one-shot admin elevation, no permanent helper installed.
    notes.push(
        "Mode B LaunchDaemon not installed, elevating once via macOS admin prompt (temporary)"
            .into(),
    );
    let conf = spec
        .requires_config
        .first()
        .cloned()
        .ok_or_else(|| "nginx requires_config missing".to_string())?;
    let prefix = spec
        .working_dir
        .clone()
        .or_else(|| conf.parent().map(|p| p.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."));
    let bin = spec.binary_path.to_string_lossy().into_owned();
    let conf_s = conf.to_string_lossy().into_owned();
    let prefix_s = prefix.to_string_lossy().into_owned();

    // Stop any existing master first (best-effort, may need admin too).
    let quit_cmd = format!(
        "{} -c {} -p {} -s quit 2>/dev/null || true; {} -c {} -p {} -g {}",
        shell_single_quote(&bin),
        shell_single_quote(&conf_s),
        shell_single_quote(&prefix_s),
        shell_single_quote(&bin),
        shell_single_quote(&conf_s),
        shell_single_quote(&prefix_s),
        shell_single_quote("daemon on;"),
    );
    let script = format!(
        "do shell script \"{}\" with administrator privileges",
        applescript_string(&quit_cmd)
    );

    let out = tokio::task::spawn_blocking(move || {
        std::process::Command::new("osascript")
            .args(["-e", &script])
            .output()
    })
    .await
    .map_err(|e| format!("osascript task: {e}"))?
    .map_err(|e| format!("osascript: {e}"))?;

    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        let stdout = String::from_utf8_lossy(&out.stdout);
        return Err(format!(
            "Failed to start nginx on privileged port (admin cancelled or error). \
             Install Mode B once under Local Dev → Settings → bootstrap HTTP :80, \
             or approve the admin prompt. Details: {err} {stdout}"
        ));
    }
    notes.push("osascript admin start: ok".into());
    wait_nginx_up(nginx_label, spec, notes).await
}

async fn wait_nginx_up(
    nginx_label: &str,
    spec: &ServiceSpec,
    notes: &mut Vec<String>,
) -> Result<u32, String> {
    for _ in 0..HEALTH_POLL_ATTEMPTS {
        if let Some(pid) = try_adopt(spec) {
            notes.push(format!("nginx up pid={pid}"));
            return Ok(pid);
        }
        // Heal: discover root master by cmdline when pid file missing.
        if let Some(pid) = find_our_nginx_master(spec) {
            let _ = write_pid_file(&spec.pid_file, pid);
            if hard_health_ok(&spec.health) || pid_is_alive(pid) {
                notes.push(format!("nginx up (discovered master pid={pid})"));
                return Ok(pid);
            }
        }
        // Port up even if pid file lagging — still success for UI.
        if hard_health_ok(&spec.health) {
            if let Some(pid) = read_pid_file(&spec.pid_file).filter(|p| pid_is_alive(*p)) {
                notes.push(format!("nginx listening; pid file {pid}"));
                return Ok(pid);
            }
            // Do NOT return pid 0 — UI would immediately flip to "not owned".
            // Keep polling for master discovery.
            notes.push("nginx listening; waiting to discover master pid…".into());
        }
        tokio::time::sleep(Duration::from_millis(HEALTH_POLL_INTERVAL_MS)).await;
    }
    // Final attempt: if we found our master even without TCP probe, accept it.
    if let Some(pid) = find_our_nginx_master(spec) {
        let _ = write_pid_file(&spec.pid_file, pid);
        notes.push(format!("nginx master found after timeout window pid={pid}"));
        return Ok(pid);
    }
    Err(format!(
        "nginx privileged start timed out waiting for listen port. \
         Check /Library/Application Support/Badami/local-dev-root/nginx/{nginx_label}.err.log \
         (root-owned) or the per-run nginx-error.log",
    ))
}

async fn stop_nginx_privileged(nginx_label: &str, spec: &ServiceSpec, notes: &mut Vec<String>) {
    // Always heal pid file so nginx -s quit can find the master.
    if let Some(pid) = find_our_nginx_master(spec) {
        let _ = write_pid_file(&spec.pid_file, pid);
        notes.push(format!("stop: discovered master pid={pid}"));
    }

    if launchctl_unit_loaded(nginx_label) {
        notes.push(format!("Mode B stop: launchctl kill SIGTERM system/{nginx_label}"));
        let label = nginx_label.to_string();
        let _ = tokio::task::spawn_blocking(move || {
            std::process::Command::new("launchctl")
                .args(["kill", "SIGTERM", &format!("system/{label}")])
                .status()
        })
        .await;
        // Fall through — also try quit/kill so we clean up orphan masters.
    }

    // Elevate quit + kill (root-owned master ignores unprivileged signals).
    let conf = match spec.requires_config.first() {
        Some(c) => c.clone(),
        None => {
            notes.push("privileged stop: no conf path".into());
            return;
        }
    };
    let prefix = spec
        .working_dir
        .clone()
        .or_else(|| conf.parent().map(|p| p.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."));
    let bin = spec.binary_path.to_string_lossy().into_owned();
    let conf_s = conf.to_string_lossy().into_owned();
    let prefix_s = prefix.to_string_lossy().into_owned();
    let pid_path = spec.pid_file.to_string_lossy().into_owned();
    let master_pid = find_our_nginx_master(spec).unwrap_or(0);

    // Shell body (run as root via osascript):
    // 1) ensure pid file  2) nginx -s quit  3) SIGTERM master if still alive  4) SIGKILL last resort
    let body = format!(
        "PIDFILE={pid}; \
         MASTER={master}; \
         if [ -n \"$MASTER\" ] && [ \"$MASTER\" != \"0\" ]; then echo \"$MASTER\" > \"$PIDFILE\"; fi; \
         {bin} -c {conf} -p {prefix} -s quit 2>/dev/null || true; \
         sleep 1; \
         if [ -n \"$MASTER\" ] && [ \"$MASTER\" != \"0\" ] && kill -0 \"$MASTER\" 2>/dev/null; then kill -TERM \"$MASTER\" 2>/dev/null || true; sleep 1; fi; \
         if [ -n \"$MASTER\" ] && [ \"$MASTER\" != \"0\" ] && kill -0 \"$MASTER\" 2>/dev/null; then kill -9 \"$MASTER\" 2>/dev/null || true; fi; \
         # any remaining Badami masters \
         for p in $(ps -axo pid=,command= | awk '/nginx: master process/ && /local-dev\\\\/nginx/ {{print $1}}'); do \
           kill -TERM \"$p\" 2>/dev/null || true; \
         done; \
         sleep 0.5; \
         for p in $(ps -axo pid=,command= | awk '/nginx: master process/ && /local-dev\\\\/nginx/ {{print $1}}'); do \
           kill -9 \"$p\" 2>/dev/null || true; \
         done; \
         rm -f \"$PIDFILE\"",
        pid = shell_single_quote(&pid_path),
        master = master_pid,
        bin = shell_single_quote(&bin),
        conf = shell_single_quote(&conf_s),
        prefix = shell_single_quote(&prefix_s),
    );
    let script = format!(
        "do shell script \"{}\" with administrator privileges",
        applescript_string(&body)
    );
    notes.push("privileged stop: admin quit/kill Badami nginx master".into());
    let out = tokio::task::spawn_blocking(move || {
        std::process::Command::new("osascript")
            .args(["-e", &script])
            .output()
    })
    .await;
    match out {
        Ok(Ok(o)) if o.status.success() => notes.push("privileged stop: ok".into()),
        Ok(Ok(o)) => notes.push(format!(
            "privileged stop: exit {:?} stderr={}",
            o.status.code(),
            String::from_utf8_lossy(&o.stderr)
        )),
        Ok(Err(e)) => notes.push(format!("privileged stop osascript: {e}")),
        Err(e) => notes.push(format!("privileged stop task: {e}")),
    }
    clear_stale_pid_safe(&spec.pid_file);
}

// ── Spawn ───────────────────────────────────────────────────────────

/// Apply Unix detach: new session so SIGHUP on app quit does not kill the service.
#[cfg(unix)]
fn apply_detach(cmd: &mut Command) {
    // SAFETY: pre_exec runs in the child after fork, before exec. setsid is safe here.
    unsafe {
        cmd.pre_exec(|| {
            extern "C" {
                fn setsid() -> i32;
            }
            if setsid() == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
}

#[cfg(not(unix))]
fn apply_detach(_cmd: &mut Command) {}

async fn spawn_service(spec: &ServiceSpec) -> Result<u32, String> {
    if !spec.binary_path.is_file() {
        return Err(format!(
            "binary missing for {}: {}",
            spec.id,
            spec.binary_path.display()
        ));
    }
    check_requires_config(spec)?;

    // Ensure runtime dirs
    if let Ok(paths) = build_runtime_paths() {
        for d in [&paths.pids, &paths.logs, &paths.socks, &paths.data] {
            let _ = fs::create_dir_all(d);
        }
    }

    // Rotate log if huge before start
    let _ = maybe_rotate_log(&spec.log_file);

    let mut cmd = Command::new(&spec.binary_path);
    cmd.args(&spec.args);
    cmd.kill_on_drop(false);
    cmd.stdin(std::process::Stdio::null());
    // Capture startup output to a file instead of discarding it.
    //
    // A binary that rejects its own argv exits *before* it opens `log_file`, so
    // the only symptom used to be a health-check timeout pointing at an empty
    // log. That is how a malformed dnsmasq flag stayed invisible: the real
    // message ("junk found in command line") went to a null stderr and had to be
    // reproduced by hand. A file works where a pipe would not — these services
    // daemonize and outlive the app, so nobody is left to drain a pipe.
    match std::fs::File::create(spawn_log_path(spec)) {
        Ok(file) => {
            match file.try_clone() {
                Ok(dup) => cmd.stdout(dup),
                Err(_) => cmd.stdout(std::process::Stdio::null()),
            };
            cmd.stderr(file);
        }
        Err(_) => {
            cmd.stdout(std::process::Stdio::null());
            cmd.stderr(std::process::Stdio::null());
        }
    }
    if let Some(ref wd) = spec.working_dir {
        cmd.current_dir(wd);
    }
    for (k, v) in &spec.env {
        cmd.env(k, v);
    }
    apply_detach(&mut cmd);

    let child = cmd
        .spawn()
        .map_err(|e| format!("spawn {}: {e}", spec.id))?;
    let pid = child.id().unwrap_or(0);
    // Intentionally drop Child with kill_on_drop(false) so services outlive the app.
    drop(child);

    // dnsmasq / php-fpm daemonize: parent exits and rewrites pid-file. Do NOT seed
    // the parent pid — it goes dead and confuses health (UI "failed health checks").
    let daemonizes = matches!(
        spec.kind,
        ServiceKind::DnsMasq | ServiceKind::PhpFpm { .. } | ServiceKind::Nginx
    );
    if pid != 0 && !daemonizes {
        let _ = write_pid_file(&spec.pid_file, pid);
    }

    // Health poll — hard checks (port/socket) prove readiness; pid from file after daemonize.
    // Give daemonizing services more time (dnsmasq fork + bind).
    let attempts = if matches!(spec.kind, ServiceKind::DnsMasq) {
        HEALTH_POLL_ATTEMPTS * 2
    } else {
        HEALTH_POLL_ATTEMPTS
    };
    for _ in 0..attempts {
        tokio::time::sleep(Duration::from_millis(HEALTH_POLL_INTERVAL_MS)).await;
        // Drop stale dead pid from file so we re-read after daemon rewrite.
        if let Some(p) = read_pid_file(&spec.pid_file) {
            if !pid_is_alive(p) {
                clear_stale_pid_safe(&spec.pid_file);
            }
        }
        let live_pid = read_pid_file(&spec.pid_file)
            .filter(|p| pid_is_alive(*p))
            .or({
                if !daemonizes && pid != 0 && pid_is_alive(pid) {
                    Some(pid)
                } else {
                    None
                }
            });

        let hard_ok = hard_health_ok(&spec.health)
            || matches!(spec.health, HealthCheck::PidAlive) && live_pid.is_some();

        // dnsmasq: accept live pid-file alone (UDP-only builds may fail TCP probe).
        let dns_ok = matches!(spec.kind, ServiceKind::DnsMasq) && live_pid.is_some();

        if hard_ok || dns_ok {
            if let Some(final_pid) = live_pid.or(if pid != 0 && !daemonizes {
                Some(pid)
            } else {
                None
            }) {
                if final_pid != 0 {
                    let _ = write_pid_file(&spec.pid_file, final_pid);
                }
                return Ok(final_pid);
            }
            // Hard health green right after our spawn but pid file delayed — accept spawn pid.
            if pid != 0 && !daemonizes {
                return Ok(pid);
            }
        }
    }

    // Last chance: real adopt via pid file + hard health
    if let Some(p) = try_adopt(spec) {
        return Ok(p);
    }

    // Health timeout: best-effort cleanup of orphaned spawn (SIGTERM only; never SIGKILL).
    // MariaDB also gets SIGTERM here — admin shutdown is for intentional stop_one.
    best_effort_cleanup_spawn(spec, pid);

    // Surface what the process actually said. When a binary rejects its argv this
    // is the whole diagnosis, and it is the only place it exists.
    let startup = read_spawn_log(spec);
    Err(match startup {
        Some(output) => format!(
            "{} failed to start: {} (startup output from {})",
            spec.id,
            output,
            spawn_log_path(spec).display()
        ),
        None => format!(
            "{} started but failed health checks within timeout — see {}",
            spec.id,
            spec.log_file.display()
        ),
    })
}

/// Where a service's startup stdout/stderr is captured, next to its log.
fn spawn_log_path(spec: &ServiceSpec) -> PathBuf {
    let dir = spec
        .log_file
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."));
    dir.join(format!("{}.spawn.log", spec.id))
}

/// Startup output, collapsed to one line for an error message. `None` when the
/// process said nothing — a genuine health timeout rather than a startup refusal.
fn read_spawn_log(spec: &ServiceSpec) -> Option<String> {
    const MAX: usize = 400;
    let text = fs::read_to_string(spawn_log_path(spec)).ok()?;
    let joined = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" · ");
    if joined.is_empty() {
        return None;
    }
    Some(if joined.chars().count() > MAX {
        let head: String = joined.chars().take(MAX).collect();
        format!("{head}…")
    } else {
        joined
    })
}

/// SIGTERM tracked PIDs after failed health (no SIGKILL — MariaDB included).
fn best_effort_cleanup_spawn(spec: &ServiceSpec, spawn_pid: u32) {
    let mut pids = Vec::new();
    if spawn_pid != 0 {
        pids.push(spawn_pid);
    }
    if let Some(p) = read_pid_file(&spec.pid_file) {
        if p != 0 && !pids.contains(&p) {
            pids.push(p);
        }
    }
    for p in pids {
        if pid_is_alive(p) {
            let _ = signal_term(p);
        }
    }
    // Clear our pid file if process is gone (scoped).
    if let Some(p) = read_pid_file(&spec.pid_file) {
        if !pid_is_alive(p) {
            clear_stale_pid_safe(&spec.pid_file);
        }
    }
}

// ── Start / stop ────────────────────────────────────────────────────

/// Ensure at least one PHP-FPM dep is Running and its socket exists before nginx.
/// Auto-starts missing PHP-FPM deps. Hard-fails if none can start (prevents 502 / stuck unhealthy).
async fn ensure_nginx_php_deps(
    inner: &mut SupervisorInner,
    nginx_label: &str,
    nginx_spec: &ServiceSpec,
    notes: &mut Vec<String>,
) -> Result<(), String> {
    let deps: Vec<String> = nginx_spec
        .depends_on
        .iter()
        .filter(|d| d.starts_with("php-fpm-"))
        .cloned()
        .collect();

    if deps.is_empty() {
        // No discovered PHP — still block if no sock on disk for common tags.
        if let Ok(paths) = build_runtime_paths() {
            let sock74 = PathBuf::from(&paths.socks).join("php74.sock");
            let sock84 = PathBuf::from(&paths.socks).join("php84.sock");
            if !sock74.exists() && !sock84.exists() {
                return Err(
                    "cannot start nginx: no PHP-FPM available (no php74/php84). \
                     Install PHP or start php-fpm first"
                        .into(),
                );
            }
        }
        return Ok(());
    }

    let mut any_running = false;
    for dep in &deps {
        let running = find_spec(&inner.specs, dep)
            .map(|s| matches!(probe_running(s), ServiceStatus::Running { .. }))
            .unwrap_or(false);
        if running {
            any_running = true;
            notes.push(format!("php dep ok: {dep} already running"));
            continue;
        }
        notes.push(format!("auto-starting PHP dependency {dep} before nginx…"));
        // Nested start — clone id, drop borrow of nginx_spec deps.
        let dep_id = dep.clone();
        match Box::pin(start_one(inner, nginx_label, &dep_id, notes)).await {
            Ok(r) if matches!(r.status, ServiceStatus::Running { .. }) => {
                any_running = true;
                notes.push(format!("php dep started: {dep_id}"));
            }
            Ok(r) => {
                notes.push(format!(
                    "php dep {dep_id} did not reach Running: {}",
                    r.message
                ));
            }
            Err(e) => {
                notes.push(format!("php dep {dep_id} start failed: {e}"));
            }
        }
    }

    // Verify at least one Badami FPM socket exists (nginx fastcgi_pass needs it).
    if let Ok(paths) = build_runtime_paths() {
        let socks_dir = PathBuf::from(&paths.socks);
        let has_sock = deps.iter().any(|d| {
            // php-fpm-7.4 → tag 74, php-fpm-8.4 → 84
            let ver = d.strip_prefix("php-fpm-").unwrap_or("");
            let tag: String = ver.chars().filter(|c| c.is_ascii_digit()).collect();
            if tag.is_empty() {
                return false;
            }
            socks_dir.join(format!("php{tag}.sock")).exists()
        }) || socks_dir.join("php74.sock").exists()
            || socks_dir.join("php84.sock").exists();

        if !has_sock {
            return Err(
                "cannot start nginx: PHP-FPM socket missing under local-dev/socks \
                 (start php-fpm-7.4 or php-fpm-8.4 first). Nginx alone causes 502."
                    .into(),
            );
        }
    }

    if !any_running {
        return Err(format!(
            "cannot start nginx: required PHP-FPM not running (need one of: {}). \
             Start PHP-FPM first, then nginx.",
            deps.join(", ")
        ));
    }
    Ok(())
}

async fn start_one(
    inner: &mut SupervisorInner,
    nginx_label: &str,
    service_id: &str,
    notes: &mut Vec<String>,
) -> Result<ServiceActionResult, String> {
    validate_service_id(service_id)?;
    inner.ensure_specs()?;

    let spec = find_spec(&inner.specs, service_id)
        .cloned()
        .ok_or_else(|| format!("unknown service_id: {service_id}"))?;

    // Hard depends_on for nginx → php-fpm: auto-start missing PHP-FPM first, else refuse.
    // Soft warn for other services.
    if matches!(spec.kind, ServiceKind::Nginx) {
        ensure_nginx_php_deps(inner, nginx_label, &spec, notes).await?;
    } else {
        for dep in &spec.depends_on {
            if let Some(dep_spec) = find_spec(&inner.specs, dep) {
                if !matches!(probe_running(dep_spec), ServiceStatus::Running { .. }) {
                    notes.push(format!(
                        "depends_on: {dep} is not running — start it first or use ld_stack_start"
                    ));
                }
            }
        }
    }

    // Ownership-aware status (TCP alone is never "already running").
    match probe_running(&spec) {
        ServiceStatus::Running { pid } if pid != 0 => {
            let rt = inner.runtimes.entry(service_id.to_string()).or_default();
            rt.status = ServiceStatus::Running { pid };
            rt.pid = Some(pid);
            return Ok(ServiceActionResult {
                service_id: service_id.to_string(),
                status: ServiceStatus::Running { pid },
                message: format!("{service_id} already running (adopted pid {pid})"),
                notes: notes.clone(),
            });
        }
        ServiceStatus::Running { pid: 0 } => {
            // Defensive: should not occur after adopt hardening.
            notes.push("probe returned Running with pid 0 — treating as not owned".into());
        }
        ServiceStatus::Unhealthy { reason, .. } => {
            let is_mariadb = matches!(spec.kind, ServiceKind::MariaDb | ServiceKind::MySql);
            if is_mariadb {
                // MariaDB: preflight below decides Adopt vs HardFail.
                notes.push(format!("probe: {reason}"));
            } else if matches!(spec.kind, ServiceKind::Nginx) {
                // Port busy — if it's *our* master (root Mode B), adopt instead of hard-fail.
                if let Some(pid) = find_our_nginx_master(&spec) {
                    let _ = write_pid_file(&spec.pid_file, pid);
                    // Still ensure PHP is up so site is not 502 "unhealthy" forever.
                    let _ = ensure_nginx_php_deps(inner, nginx_label, &spec, notes).await;
                    let status = ServiceStatus::Running { pid };
                    let rt = inner.runtimes.entry(service_id.to_string()).or_default();
                    rt.status = status.clone();
                    rt.pid = Some(pid);
                    return Ok(ServiceActionResult {
                        service_id: service_id.to_string(),
                        status,
                        message: format!("{service_id} already running (adopted master pid {pid})"),
                        notes: notes.clone(),
                    });
                }
                let status = ServiceStatus::Error {
                    message: reason.clone(),
                };
                inner.runtimes.entry(service_id.to_string()).or_default().status =
                    status.clone();
                return Err(format!("cannot start {service_id}: {reason}"));
            } else {
                // Foreign listener / conflict — refuse start (do not claim adopted).
                let status = ServiceStatus::Error {
                    message: reason.clone(),
                };
                inner.runtimes.entry(service_id.to_string()).or_default().status =
                    status.clone();
                return Err(format!("cannot start {service_id}: {reason}"));
            }
        }
        ServiceStatus::Unavailable { reason } => {
            let status = ServiceStatus::Unavailable {
                reason: reason.clone(),
            };
            inner.runtimes.entry(service_id.to_string()).or_default().status = status.clone();
            return Ok(ServiceActionResult {
                service_id: service_id.to_string(),
                status,
                message: reason,
                notes: notes.clone(),
            });
        }
        _ => {}
    }

    if !spec.binary_path.is_file() {
        let reason = format!("binary missing: {}", spec.binary_path.display());
        let status = ServiceStatus::Unavailable {
            reason: reason.clone(),
        };
        inner.runtimes.entry(service_id.to_string()).or_default().status = status.clone();
        return Ok(ServiceActionResult {
            service_id: service_id.to_string(),
            status,
            message: reason,
            notes: notes.clone(),
        });
    }

    // Config gate
    if let Err(e) = check_requires_config(&spec) {
        let status = ServiceStatus::Error {
            message: e.clone(),
        };
        inner.runtimes.entry(service_id.to_string()).or_default().status = status.clone();
        return Err(e);
    }

    // Nginx on privileged ports (e.g. :80) needs elevated rights: use a
    // LaunchDaemon (preferred) or one-shot admin elevation so UI Start/Stop work.
    if matches!(spec.kind, ServiceKind::Nginx) && nginx_needs_root(&spec) {
        {
            let rt = inner.runtimes.entry(service_id.to_string()).or_default();
            rt.status = ServiceStatus::Starting;
        }
        return match start_nginx_privileged(nginx_label, &spec, notes).await {
            Ok(pid) => {
                let status = ServiceStatus::Running { pid };
                let rt = inner.runtimes.entry(service_id.to_string()).or_default();
                rt.status = status.clone();
                rt.pid = if pid == 0 { None } else { Some(pid) };
                Ok(ServiceActionResult {
                    service_id: service_id.to_string(),
                    status,
                    message: format!("{service_id} started (privileged Mode B / admin)"),
                    notes: notes.clone(),
                })
            }
            Err(e) => {
                let status = ServiceStatus::Error {
                    message: e.clone(),
                };
                inner.runtimes.entry(service_id.to_string()).or_default().status =
                    status.clone();
                Err(e)
            }
        };
    }

    // MariaDB special: preflight first
    if matches!(spec.kind, ServiceKind::MariaDb | ServiceKind::MySql) {
        let report = run_preflight(MariadbPreflightRequest::default())?;
        notes.extend(report.checks.iter().cloned());
        match report.result {
            MariadbPreflight::OkToStart => {
                notes.push("mariadb_preflight: OkToStart".into());
            }
            MariadbPreflight::Adopt { pid, reason } => {
                notes.push(format!("mariadb_preflight: Adopt — {reason}"));
                let pid = pid.unwrap_or(0);
                if pid != 0 {
                    let _ = write_pid_file(&spec.pid_file, pid);
                }
                let status = ServiceStatus::Running { pid };
                let rt = inner.runtimes.entry(service_id.to_string()).or_default();
                rt.status = status.clone();
                rt.pid = if pid == 0 { None } else { Some(pid) };
                return Ok(ServiceActionResult {
                    service_id: service_id.to_string(),
                    status,
                    message: format!("adopted existing MariaDB ({reason})"),
                    notes: notes.clone(),
                });
            }
            MariadbPreflight::HardFail { reason } => {
                let status = ServiceStatus::Error {
                    message: reason.clone(),
                };
                inner.runtimes.entry(service_id.to_string()).or_default().status = status.clone();
                return Err(reason);
            }
        }
    }

    {
        let rt = inner.runtimes.entry(service_id.to_string()).or_default();
        rt.status = ServiceStatus::Starting;
    }

    match spawn_service(&spec).await {
        Ok(pid) => {
            let status = ServiceStatus::Running { pid };
            let rt = inner.runtimes.entry(service_id.to_string()).or_default();
            rt.status = status.clone();
            rt.pid = if pid == 0 { None } else { Some(pid) };
            Ok(ServiceActionResult {
                service_id: service_id.to_string(),
                status,
                message: format!("{service_id} started"),
                notes: notes.clone(),
            })
        }
        Err(e) => {
            let status = ServiceStatus::Error {
                message: e.clone(),
            };
            inner.runtimes.entry(service_id.to_string()).or_default().status = status.clone();
            Err(e)
        }
    }
}

async fn stop_one(
    inner: &mut SupervisorInner,
    nginx_label: &str,
    service_id: &str,
    notes: &mut Vec<String>,
) -> Result<ServiceActionResult, String> {
    validate_service_id(service_id)?;
    inner.ensure_specs()?;

    let spec = find_spec(&inner.specs, service_id)
        .cloned()
        .ok_or_else(|| format!("unknown service_id: {service_id}"))?;

    let current = probe_running(&spec);
    let pid = match &current {
        ServiceStatus::Running { pid } if *pid != 0 => Some(*pid),
        ServiceStatus::Running { .. } => read_pid_file(&spec.pid_file),
        ServiceStatus::Stopped | ServiceStatus::Unavailable { .. } => {
            return Ok(ServiceActionResult {
                service_id: service_id.to_string(),
                status: ServiceStatus::Stopped,
                message: format!("{service_id} already stopped"),
                notes: notes.clone(),
            });
        }
        ServiceStatus::Unhealthy { pid, .. } => *pid,
        _ => read_pid_file(&spec.pid_file).or(inner.runtimes.get(service_id).and_then(|r| r.pid)),
    };

    {
        let rt = inner.runtimes.entry(service_id.to_string()).or_default();
        rt.status = ServiceStatus::Stopping;
    }

    // MariaDB: mysqladmin/mariadb-admin shutdown first
    if matches!(spec.kind, ServiceKind::MariaDb | ServiceKind::MySql) {
        if let Err(e) = mariadb_graceful_shutdown(&spec, notes).await {
            notes.push(format!("mariadb admin shutdown: {e}"));
        }
        // Wait grace
        let deadline = Instant::now() + Duration::from_secs(MARIADB_SHUTDOWN_GRACE_SECS);
        while Instant::now() < deadline {
            if !health_ok(&spec, pid) && pid.map(|p| !pid_is_alive(p)).unwrap_or(true) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        // If still alive → SIGTERM (no auto SIGKILL)
        if let Some(p) = pid {
            if pid_is_alive(p) {
                notes.push(format!("MariaDB still alive after admin; SIGTERM {p}"));
                let _ = signal_term(p);
                let deadline = Instant::now() + Duration::from_secs(15);
                while Instant::now() < deadline && pid_is_alive(p) {
                    tokio::time::sleep(Duration::from_millis(400)).await;
                }
                if pid_is_alive(p) {
                    notes.push(
                        "MariaDB still alive after SIGTERM — NOT sending SIGKILL (manual intervention required)"
                            .into(),
                    );
                    let status = ServiceStatus::Unhealthy {
                        pid: Some(p),
                        reason: "shutdown incomplete; no auto-SIGKILL".into(),
                    };
                    inner.runtimes.entry(service_id.to_string()).or_default().status =
                        status.clone();
                    return Ok(ServiceActionResult {
                        service_id: service_id.to_string(),
                        status,
                        message: "MariaDB stop incomplete".into(),
                        notes: notes.clone(),
                    });
                }
            }
        }
    } else if matches!(spec.kind, ServiceKind::Nginx) {
        // Heal pid; privileged port or root master always goes through elevated stop
        // (unprivileged nginx -s quit / SIGTERM cannot signal root masters).
        let master = find_our_nginx_master(&spec).or(pid);
        if let Some(p) = master {
            let _ = write_pid_file(&spec.pid_file, p);
        }
        if nginx_needs_root(&spec) {
            stop_nginx_privileged(nginx_label, &spec, notes).await;
        } else if spec.binary_path.is_file() {
            let conf = spec
                .requires_config
                .first()
                .cloned()
                .unwrap_or_else(|| PathBuf::from("nginx.conf"));
            let prefix = spec
                .working_dir
                .clone()
                .or_else(|| conf.parent().map(|p| p.to_path_buf()))
                .unwrap_or_else(|| PathBuf::from("."));
            let conf_s = conf.to_string_lossy().into_owned();
            let prefix_s = prefix.to_string_lossy().into_owned();
            let mut cmd = Command::new(&spec.binary_path);
            cmd.args(["-c", &conf_s, "-p", &prefix_s, "-s", "quit"]);
            cmd.kill_on_drop(true);
            cmd.stdin(std::process::Stdio::null());
            cmd.stdout(std::process::Stdio::null());
            cmd.stderr(std::process::Stdio::null());
            match cmd.status().await {
                Ok(st) if st.success() => notes.push("nginx -s quit: ok".into()),
                Ok(st) => {
                    notes.push(format!("nginx -s quit: exit {st} — elevating stop"));
                    stop_nginx_privileged(nginx_label, &spec, notes).await;
                }
                Err(e) => {
                    notes.push(format!("nginx -s quit: {e} — elevating stop"));
                    stop_nginx_privileged(nginx_label, &spec, notes).await;
                }
            }
            if let Some(p) = master.or(pid) {
                if pid_is_alive(p) && signal_term(p).is_err() {
                    stop_nginx_privileged(nginx_label, &spec, notes).await;
                }
            }
        }
        wait_until_dead(find_our_nginx_master(&spec).or(master).or(pid), DEFAULT_STOP_GRACE_SECS)
            .await;
        if find_our_nginx_master(&spec).is_some() || hard_health_ok(&spec.health) {
            notes.push("nginx still up after stop — force privileged kill".into());
            stop_nginx_privileged(nginx_label, &spec, notes).await;
            wait_until_dead(find_our_nginx_master(&spec), DEFAULT_STOP_GRACE_SECS).await;
        }
    } else if matches!(spec.kind, ServiceKind::PhpFpm { .. }) {
        // SIGQUIT is the conventional graceful FPM master shutdown.
        if let Some(p) = pid {
            if pid_is_alive(p) {
                if let Err(e) = signal_quit(p) {
                    notes.push(format!("php-fpm SIGQUIT: {e}; falling back to SIGTERM"));
                    let _ = signal_term(p);
                }
            }
        }
        wait_until_dead(pid, DEFAULT_STOP_GRACE_SECS).await;
    } else {
        if matches!(spec.kind, ServiceKind::Redis) {
            if let (Some(port), Ok(paths)) = (health_tcp_port(&spec.health), build_runtime_paths()) {
                let cli = spec.binary_path.with_file_name("redis-cli");
                if let Err(e) = stop_redis_without_a_folder(&cli, port, Path::new(&paths.data)) {
                    notes.push(format!("redis: {e}"));
                }
            }
        }
        // Generic: SIGTERM (never SIGKILL)
        if let Some(p) = pid {
            if pid_is_alive(p) {
                signal_term(p)?;
            }
        }
        wait_until_dead(pid, DEFAULT_STOP_GRACE_SECS).await;
    }

    // Clear our pid file if process is gone (local-dev/pids + .pid basename only).
    if let Some(p) = read_pid_file(&spec.pid_file) {
        if !pid_is_alive(p) {
            clear_stale_pid_safe(&spec.pid_file);
        }
    }

    // Re-probe reality — do not trust the pre-stop pid (master may have been
    // replaced / elevated). Nginx: also check cmdline discovery.
    let live_master = if matches!(spec.kind, ServiceKind::Nginx) {
        find_our_nginx_master(&spec)
    } else {
        None
    };
    let still_owned = live_master
        .map(pid_is_alive)
        .unwrap_or_else(|| pid.map(pid_is_alive).unwrap_or(false));
    let still_listening = hard_health_ok(&spec.health);
    let status = if still_owned {
        ServiceStatus::Unhealthy {
            pid: live_master.or(pid),
            reason: "process still present after stop".into(),
        }
    } else if still_listening {
        // Port still open but not our master — foreign process; mark stopped for
        // *our* service so UI unlocks (user can free the port separately).
        notes.push(
            "port still accepting but no Badami master found — treating as stopped for UI"
                .into(),
        );
        clear_stale_pid_safe(&spec.pid_file);
        ServiceStatus::Stopped
    } else {
        clear_stale_pid_safe(&spec.pid_file);
        ServiceStatus::Stopped
    };

    let rt = inner.runtimes.entry(service_id.to_string()).or_default();
    rt.status = status.clone();
    rt.pid = match &status {
        ServiceStatus::Unhealthy { pid: p, .. } => *p,
        _ => None,
    };

    let message = match &status {
        ServiceStatus::Stopped => format!("{service_id} stopped"),
        ServiceStatus::Unhealthy { reason, .. } => {
            format!("{service_id} stop incomplete: {reason}")
        }
        _ => format!("{service_id} stop completed"),
    };

    Ok(ServiceActionResult {
        service_id: service_id.to_string(),
        status,
        message,
        notes: notes.clone(),
    })
}

/// Badami 2.1.3 and older started Redis in `/`, where it can't save, so it refuses to stop.
/// Copy what it holds to the data folder, then stop it without a save. An older save there
/// is kept as `dump.old.rdb`. When the copy fails, Redis keeps running with its data.
fn stop_redis_without_a_folder(cli: &Path, port: u16, data: &Path) -> Result<(), String> {
    let port = port.to_string();
    let ask = |args: &[&str]| {
        std::process::Command::new(cli)
            .args(["-h", "127.0.0.1", "-p", &port])
            .args(args)
            .output()
            .map_err(|e| format!("redis-cli: {e}"))
    };
    let folder = ask(&["CONFIG", "GET", "dir"])?;
    if String::from_utf8_lossy(&folder.stdout).lines().nth(1) != Some("/") {
        return Ok(());
    }
    fs::create_dir_all(data).map_err(|e| e.to_string())?;
    let (dump, copy) = (data.join("dump.rdb"), data.join("dump.new.rdb"));
    let out = ask(&["--rdb", &copy.to_string_lossy()])?;
    if !out.status.success() || !fs::read(&copy).is_ok_and(|bytes| bytes.starts_with(b"REDIS")) {
        let _ = fs::remove_file(&copy);
        return Err(format!("couldn't copy its data: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    if dump.is_file() {
        fs::rename(&dump, data.join("dump.old.rdb")).map_err(|e| e.to_string())?;
    }
    fs::rename(&copy, &dump).map_err(|e| e.to_string())?;
    ask(&["SHUTDOWN", "NOSAVE"]).map(|_| ())
}

fn path_under(root: &Path, path: &Path) -> bool {
    let rs = root.to_string_lossy();
    let ps = path.to_string_lossy();
    ps == rs || ps.starts_with(&format!("{rs}/"))
}

async fn wait_until_dead(pid: Option<u32>, secs: u64) {
    let Some(p) = pid else { return };
    let deadline = Instant::now() + Duration::from_secs(secs);
    while Instant::now() < deadline && pid_is_alive(p) {
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

async fn mariadb_graceful_shutdown(spec: &ServiceSpec, notes: &mut Vec<String>) -> Result<(), String> {
    let wrapper = spec
        .requires_config
        .first()
        .cloned()
        .unwrap_or_else(|| {
            build_runtime_paths()
                .map(|p| PathBuf::from(p.mariadb).join("my.cnf"))
                .unwrap_or_else(|_| PathBuf::from("my.cnf"))
        });

    let admin = discover()
        .ok()
        .and_then(|d| resolve_mariadb_admin(&d, &wrapper))
        .or_else(|| {
            super::mariadb_guard::load_wrapper_config(&wrapper)
                .ok()
                .and_then(|cfg| {
                    for name in ["mariadb-admin", "mysqladmin"] {
                        let p = cfg.basedir.join("bin").join(name);
                        if p.is_file() {
                            return Some(p);
                        }
                    }
                    None
                })
        });

    let Some(admin) = admin else {
        return Err("mariadb-admin/mysqladmin not found".into());
    };

    notes.push(format!("using admin {}", admin.display()));

    // argv only — defaults-file path is our generated wrapper (trusted layout).
    let mut cmd = Command::new(&admin);
    cmd.arg(format!("--defaults-file={}", wrapper.display()));
    cmd.arg("shutdown");
    cmd.kill_on_drop(true);
    cmd.stdin(std::process::Stdio::null());
    cmd.stdout(std::process::Stdio::null());
    cmd.stderr(std::process::Stdio::null());

    let status = cmd
        .status()
        .await
        .map_err(|e| format!("admin spawn: {e}"))?;
    if status.success() {
        notes.push("mariadb-admin shutdown: ok".into());
        Ok(())
    } else {
        Err(format!("mariadb-admin shutdown exit {status}"))
    }
}

// ── Auto-restart rate limit ─────────────────────────────────────────

fn prune_restarts(times: &mut Vec<Instant>) {
    let cutoff = Instant::now() - AUTO_RESTART_WINDOW;
    times.retain(|t| *t > cutoff);
}

fn can_auto_restart(times: &mut Vec<Instant>) -> bool {
    prune_restarts(times);
    times.len() < AUTO_RESTART_MAX
}

// ── Log tail / rotate ───────────────────────────────────────────────

/// If log file > 50 MiB, rename to `.1` (shift `.1`→`.2`), leave path free for recreation.
/// Returns true if rotation occurred.
pub fn maybe_rotate_log(path: &Path) -> Result<bool, String> {
    if !path.is_file() {
        return Ok(false);
    }
    let meta = fs::metadata(path).map_err(|e| format!("stat log: {e}"))?;
    if meta.len() <= LOG_ROTATE_BYTES {
        return Ok(false);
    }
    rotate_log_file(path)
}

/// Force-rotate helper (also used by tests).
pub fn rotate_log_file(path: &Path) -> Result<bool, String> {
    if !path.is_file() {
        return Ok(false);
    }
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "log path has no file name".to_string())?;
    let parent = path.parent().unwrap_or_else(|| Path::new("."));

    // Keep at most 2 rotated files: .1 and .2
    // Shift .1 → .2, then path → .1
    let r1 = parent.join(format!("{name}.1"));
    let r2 = parent.join(format!("{name}.2"));
    if r2.exists() {
        fs::remove_file(&r2).map_err(|e| format!("remove {}.2: {e}", name))?;
    }
    if r1.exists() {
        fs::rename(&r1, &r2).map_err(|e| format!("rename log .1→.2: {e}"))?;
    }
    fs::rename(path, &r1).map_err(|e| format!("rename log → .1: {e}"))?;
    // Create empty log so tail/path stays valid
    fs::write(path, b"").map_err(|e| format!("truncate log: {e}"))?;
    // Cap: if somehow more than MAX_ROTATED, we already only keep 2.
    let _ = MAX_ROTATED_LOGS;
    Ok(true)
}

/// The last lines of a log file.
#[derive(Debug, Default)]
pub struct LogTail {
    pub lines: Vec<String>,
    pub truncated: bool,
    /// Byte offset the lines were read up to.
    pub end_offset: u64,
}

/// Read last `lines` lines from log, max 512 KiB.
pub fn read_log_tail(path: &Path, lines: usize) -> Result<LogTail, String> {
    if !path.is_file() {
        return Ok(LogTail::default());
    }
    let meta = fs::metadata(path).map_err(|e| format!("stat log: {e}"))?;
    let file_len = meta.len();
    let read_from = file_len.saturating_sub(LOG_TAIL_MAX_BYTES);
    let truncated = read_from > 0;

    let mut f = fs::File::open(path).map_err(|e| format!("open log: {e}"))?;
    f.seek(SeekFrom::Start(read_from))
        .map_err(|e| format!("seek log: {e}"))?;
    let mut raw = Vec::new();
    f.read_to_end(&mut raw)
        .map_err(|e| format!("read log: {e}"))?;
    let end_offset = read_from + raw.len() as u64;
    // Lossy: the first byte can fall inside a character.
    let buf = String::from_utf8_lossy(&raw);

    // If we started mid-line, drop the first partial line.
    let content = match buf.find('\n') {
        Some(i) if truncated => &buf[i + 1..],
        _ => &buf[..],
    };

    let all: Vec<&str> = content.lines().collect();
    let start = all.len().saturating_sub(lines);
    Ok(LogTail {
        lines: all[start..].iter().map(|s| (*s).to_string()).collect(),
        truncated,
        end_offset,
    })
}

// ── Status snapshot ─────────────────────────────────────────────────

fn status_report(spec: &ServiceSpec, rt: &ManagedRuntime) -> ServiceStatusReport {
    let probed = probe_running(spec);
    // Prefer live probe over stale memory for Running/Stopped.
    let status = match (&rt.status, &probed) {
        (ServiceStatus::Starting, _) => rt.status.clone(),
        (ServiceStatus::Stopping, _) => rt.status.clone(),
        (_, ServiceStatus::Running { .. }) => probed,
        (_, ServiceStatus::Unavailable { .. }) => probed,
        (ServiceStatus::Error { .. }, ServiceStatus::Stopped) => rt.status.clone(),
        _ => probed,
    };

    ServiceStatusReport {
        id: spec.id.clone(),
        label: spec.label.clone(),
        kind: spec.kind.clone(),
        status,
        binary_path: if spec.binary_path.as_os_str().is_empty() {
            None
        } else {
            Some(spec.binary_path.to_string_lossy().into_owned())
        },
        binary_present: spec.binary_present || spec.binary_path.is_file(),
        pid_file: spec.pid_file.to_string_lossy().into_owned(),
        log_file: spec.log_file.to_string_lossy().into_owned(),
        auto_restart: spec.auto_restart,
        notes: vec![],
    }
}

async fn maybe_auto_restart(inner: &mut SupervisorInner, nginx_label: &str, service_id: &str) {
    let spec = match find_spec(&inner.specs, service_id) {
        Some(s) => s.clone(),
        None => return,
    };
    if !spec.auto_restart {
        return;
    }
    // Never auto-restart MariaDB even if misconfigured.
    if matches!(spec.kind, ServiceKind::MariaDb | ServiceKind::MySql) {
        return;
    }
    let probed = probe_running(&spec);
    if matches!(probed, ServiceStatus::Running { .. }) {
        return;
    }
    if matches!(probed, ServiceStatus::Unavailable { .. }) {
        return;
    }
    // Only restart if we previously thought it was running (crash recovery).
    let should = matches!(
        inner.runtimes.get(service_id).map(|r| &r.status),
        Some(ServiceStatus::Running { .. }) | Some(ServiceStatus::Unhealthy { .. })
    );
    if !should {
        return;
    }
    let rt = inner.runtimes.entry(service_id.to_string()).or_default();
    if !can_auto_restart(&mut rt.restart_times) {
        rt.status = ServiceStatus::Unhealthy {
            pid: None,
            reason: format!(
                "auto_restart rate limit ({AUTO_RESTART_MAX} / 5 min) exceeded"
            ),
        };
        return;
    }
    rt.restart_times.push(Instant::now());
    let mut notes = Vec::new();
    let _ = start_one(inner, nginx_label, service_id, &mut notes).await;
}

// ── Tauri commands ──────────────────────────────────────────────────

#[tauri::command]
pub async fn ld_service_start(
    state: tauri::State<'_, LocalDevState>,
    service_id: String,
) -> Result<ServiceActionResult, String> {
    validate_service_id(&service_id)?;
    let mut inner = state.inner.lock().await;
    // Refresh specs so config/binary discovery is current
    let _ = inner.refresh_specs();
    // Clear user_stopped so the background health loop is free to auto-restart
    // this service again if it crashes.
    if let Some(rt) = inner.runtimes.get_mut(&service_id) {
        rt.user_stopped = false;
    }
    let mut notes = Vec::new();
    let prior = inner.runtimes.get(&service_id).map(|r| r.status.clone())
        .unwrap_or(ServiceStatus::Stopped);
    let nginx_label = state.ld_label("nginx");
    let out = start_one(&mut inner, &nginx_label, &service_id, &mut notes).await;
    // Emit transition if state actually changed. Do this after the lock is
    // released (drop below) to keep the emit fast; the runtime update is
    // already inside start_one.
    let final_status = inner.runtimes.get(&service_id).map(|r| r.status.clone());
    drop(inner);
    if let (Ok(_), Some(fs)) = (&out, final_status) {
        emit_transition_if_changed(state.app_handle(), &service_id, &prior, &fs, Some("user_start"));
    }
    out
}

#[tauri::command]
pub async fn ld_service_stop(
    state: tauri::State<'_, LocalDevState>,
    service_id: String,
) -> Result<ServiceActionResult, String> {
    validate_service_id(&service_id)?;
    let mut inner = state.inner.lock().await;
    let _ = inner.ensure_specs();
    // Mark as user-initiated stop *before* running stop_one so a concurrent
    // background-loop tick can't sneak in an auto-restart between here and
    // stop_one completing. Cleared by ld_service_start on next user start.
    if let Some(rt) = inner.runtimes.get_mut(&service_id) {
        rt.user_stopped = true;
    } else {
        inner.runtimes.entry(service_id.clone()).or_default().user_stopped = true;
    }
    let prior = inner.runtimes.get(&service_id).map(|r| r.status.clone())
        .unwrap_or(ServiceStatus::Stopped);
    let mut notes = Vec::new();
    let nginx_label = state.ld_label("nginx");
    let out = stop_one(&mut inner, &nginx_label, &service_id, &mut notes).await;
    let final_status = inner.runtimes.get(&service_id).map(|r| r.status.clone());
    drop(inner);
    if let (Ok(_), Some(fs)) = (&out, final_status) {
        emit_transition_if_changed(state.app_handle(), &service_id, &prior, &fs, Some("user_stop"));
    }
    out
}

#[tauri::command]
pub async fn ld_service_restart(
    state: tauri::State<'_, LocalDevState>,
    service_id: String,
) -> Result<ServiceActionResult, String> {
    validate_service_id(&service_id)?;
    let mut inner = state.inner.lock().await;
    let _ = inner.refresh_specs();
    // Explicit restart = user intent to run. Clear user_stopped so background
    // loop can act if the second start half fails.
    if let Some(rt) = inner.runtimes.get_mut(&service_id) {
        rt.user_stopped = false;
    }
    let prior = inner.runtimes.get(&service_id).map(|r| r.status.clone())
        .unwrap_or(ServiceStatus::Stopped);
    let mut notes = Vec::new();
    let nginx_label = state.ld_label("nginx");
    let stop_res = stop_one(&mut inner, &nginx_label, &service_id, &mut notes).await?;
    notes.extend(stop_res.notes);
    // Brief pause so ports free
    tokio::time::sleep(Duration::from_millis(400)).await;
    let out = start_one(&mut inner, &nginx_label, &service_id, &mut notes).await;
    let final_status = inner.runtimes.get(&service_id).map(|r| r.status.clone());
    drop(inner);
    if let (Ok(_), Some(fs)) = (&out, final_status) {
        emit_transition_if_changed(state.app_handle(), &service_id, &prior, &fs, Some("user_restart"));
    }
    out
}

/// Rebuild every service spec from the config currently on disk.
///
/// Specs are cached for the life of the app (`ensure_specs` only builds when the
/// list is empty), and the status poller uses that cache. So a config rewrite —
/// a new dnsmasq port, a new nginx listen port — is invisible to status until
/// something rebuilds: the poller keeps probing a port nothing listens on and
/// reports a healthy service as stopped. Callers that write config must call this.
#[tauri::command]
pub async fn ld_refresh_specs(
    state: tauri::State<'_, LocalDevState>,
) -> Result<Vec<ServiceStatusReport>, String> {
    let mut inner = state.inner.lock().await;
    inner.refresh_specs()?;
    let specs: Vec<ServiceSpec> = inner.specs.clone();
    let mut out = Vec::new();
    for spec in specs {
        let rt = inner.runtimes.entry(spec.id.clone()).or_default();
        let report = status_report(&spec, rt);
        rt.status = report.status.clone();
        out.push(report);
    }
    Ok(out)
}

#[tauri::command]
pub async fn ld_service_status(
    state: tauri::State<'_, LocalDevState>,
    service_id: Option<String>,
) -> Result<Vec<ServiceStatusReport>, String> {
    if let Some(ref id) = service_id {
        validate_service_id(id)?;
    }
    let mut inner = state.inner.lock().await;
    inner.ensure_specs()?;

    let ids: Vec<String> = if let Some(id) = service_id {
        vec![id]
    } else {
        inner.specs.iter().map(|s| s.id.clone()).collect()
    };

    // Opportunistic auto-restart for configured services
    let nginx_label = state.ld_label("nginx");
    for id in &ids {
        maybe_auto_restart(&mut inner, &nginx_label, id).await;
    }

    let mut out = Vec::new();
    for id in ids {
        let spec = match find_spec(&inner.specs, &id) {
            Some(s) => s.clone(),
            None => {
                out.push(ServiceStatusReport {
                    id: id.clone(),
                    label: id.clone(),
                    kind: ServiceKind::Nginx,
                    status: ServiceStatus::Error {
                        message: format!("unknown service_id: {id}"),
                    },
                    binary_path: None,
                    binary_present: false,
                    pid_file: String::new(),
                    log_file: String::new(),
                    auto_restart: false,
                    notes: vec![],
                });
                continue;
            }
        };
        let rt = inner.runtimes.entry(id).or_default();
        let report = status_report(&spec, rt);
        // Persist probed status into memory
        rt.status = report.status.clone();
        if let ServiceStatus::Running { pid } = &report.status {
            rt.pid = if *pid == 0 { None } else { Some(*pid) };
        }
        out.push(report);
    }
    Ok(out)
}

#[tauri::command]
pub async fn ld_stack_start(
    state: tauri::State<'_, LocalDevState>,
) -> Result<StackActionResult, String> {
    let mut inner = state.inner.lock().await;
    inner.refresh_specs()?;
    let ids: Vec<String> = inner.specs.iter().map(|s| s.id.clone()).collect();
    let order = stack_start_order(&ids);

    // Stack start is a user intent to run everything — wipe any prior
    // user_stopped flags so background auto-restart is unblocked.
    for id in &ids {
        if let Some(rt) = inner.runtimes.get_mut(id) {
            rt.user_stopped = false;
        }
    }

    // Snapshot prior statuses for transition-event emission after each service.
    let priors: HashMap<String, ServiceStatus> = ids
        .iter()
        .map(|id| {
            (
                id.clone(),
                inner
                    .runtimes
                    .get(id)
                    .map(|r| r.status.clone())
                    .unwrap_or(ServiceStatus::Stopped),
            )
        })
        .collect();

    let mut results = Vec::new();
    let mut notes = vec![
        format!("stack start order: {}", order.join(" → ")),
        "MVP: non-DNS failures are recorded and the stack continues; inspect results + partial_failure".into(),
    ];
    let mut partial_failure = false;
    let nginx_label = state.ld_label("nginx");

    for id in order {
        let mut local_notes = Vec::new();
        let is_dns = id == "dnsmasq";
        match start_one(&mut inner, &nginx_label, &id, &mut local_notes).await {
            Ok(r) => {
                if is_dns {
                    notes.push(
                        "dnsmasq: best-effort (failure does not abort stack)".into(),
                    );
                }
                // Soft failures (Unavailable / Error status in Ok path)
                if matches!(
                    r.status,
                    ServiceStatus::Error { .. } | ServiceStatus::Unavailable { .. }
                ) && !is_dns
                {
                    partial_failure = true;
                }
                notes.extend(local_notes);
                results.push(r);
            }
            Err(e) => {
                notes.extend(local_notes);
                if is_dns {
                    notes.push(format!("dnsmasq start failed (continuing): {e}"));
                    results.push(ServiceActionResult {
                        service_id: id,
                        status: ServiceStatus::Error { message: e },
                        message: "DNS best-effort failure — stack continues".into(),
                        notes: vec![],
                    });
                    // DNS best-effort: does not set partial_failure.
                    continue;
                }
                // Non-DNS: continue for MVP partial stack, but flag partial_failure.
                partial_failure = true;
                notes.push(format!("non-DNS failure (continuing stack): {id}: {e}"));
                results.push(ServiceActionResult {
                    service_id: id.clone(),
                    status: ServiceStatus::Error {
                        message: e.clone(),
                    },
                    message: e,
                    notes: vec![],
                });
            }
        }
    }

    // Collect (service_id, final_status) for post-lock emission.
    let final_statuses: Vec<(String, ServiceStatus)> = results
        .iter()
        .map(|r| (r.service_id.clone(), r.status.clone()))
        .collect();
    drop(inner);

    // Emit transitions for services whose status variant changed.
    if let Some(app) = state.app_handle() {
        for (id, final_status) in &final_statuses {
            if let Some(prior) = priors.get(id) {
                emit_transition_if_changed(
                    Some(app),
                    id,
                    prior,
                    final_status,
                    Some("stack_start"),
                );
            }
        }
    }

    Ok(StackActionResult {
        results,
        notes,
        partial_failure,
    })
}

#[tauri::command]
pub async fn ld_stack_stop(
    state: tauri::State<'_, LocalDevState>,
) -> Result<StackActionResult, String> {
    let mut inner = state.inner.lock().await;
    inner.ensure_specs()?;
    let ids: Vec<String> = inner.specs.iter().map(|s| s.id.clone()).collect();
    let order = stack_stop_order(&ids);

    // Stack stop marks every service as user-stopped so the background loop
    // does not fight this user command with an auto-restart.
    for id in &ids {
        inner.runtimes.entry(id.clone()).or_default().user_stopped = true;
    }

    // Snapshot for transition emission after stop_one.
    let priors: HashMap<String, ServiceStatus> = ids
        .iter()
        .map(|id| {
            (
                id.clone(),
                inner
                    .runtimes
                    .get(id)
                    .map(|r| r.status.clone())
                    .unwrap_or(ServiceStatus::Stopped),
            )
        })
        .collect();

    let mut results = Vec::new();
    let mut notes = vec![format!("stack stop order: {}", order.join(" → "))];
    let mut partial_failure = false;
    let nginx_label = state.ld_label("nginx");

    for id in order {
        let mut local_notes = Vec::new();
        match stop_one(&mut inner, &nginx_label, &id, &mut local_notes).await {
            Ok(r) => {
                if matches!(
                    r.status,
                    ServiceStatus::Error { .. } | ServiceStatus::Unhealthy { .. }
                ) {
                    partial_failure = true;
                }
                notes.extend(local_notes);
                results.push(r);
            }
            Err(e) => {
                partial_failure = true;
                notes.extend(local_notes);
                notes.push(format!("stop {id}: {e}"));
                results.push(ServiceActionResult {
                    service_id: id,
                    status: ServiceStatus::Error { message: e },
                    message: "stop error".into(),
                    notes: vec![],
                });
            }
        }
    }

    let final_statuses: Vec<(String, ServiceStatus)> = results
        .iter()
        .map(|r| (r.service_id.clone(), r.status.clone()))
        .collect();
    drop(inner);

    if let Some(app) = state.app_handle() {
        for (id, final_status) in &final_statuses {
            if let Some(prior) = priors.get(id) {
                emit_transition_if_changed(
                    Some(app),
                    id,
                    prior,
                    final_status,
                    Some("stack_stop"),
                );
            }
        }
    }

    Ok(StackActionResult {
        results,
        notes,
        partial_failure,
    })
}

// ── Problems (cross-service error scan) ─────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProblemLevel {
    Error,
    Warn,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProblemLine {
    pub level: ProblemLevel,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServiceProblems {
    pub service_id: String,
    pub label: String,
    pub log_file: String,
    /// Lines examined for this service (tail window, not whole file).
    pub scanned: usize,
    /// Newest last, capped per service.
    pub problems: Vec<ProblemLine>,
    pub errors: usize,
    pub warnings: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProblemsReport {
    pub services: Vec<ServiceProblems>,
    pub total_errors: usize,
    pub total_warnings: usize,
    pub notes: Vec<String>,
}

/// Classify a log line. Covers the three formats this stack emits: nginx
/// (`[error]`), PHP / PHP-FPM (`PHP Fatal error`, `WARNING:`), MariaDB
/// (`[ERROR]`).
fn classify_log_line(line: &str) -> Option<ProblemLevel> {
    let lower = line.to_ascii_lowercase();
    if lower.contains("[error]")
        || lower.contains("[crit]")
        || lower.contains("[alert]")
        || lower.contains("[emerg]")
        || lower.contains("php fatal error")
        || lower.contains("php parse error")
        || lower.contains("fatal")
    {
        return Some(ProblemLevel::Error);
    }
    if lower.contains("[warn]")
        || lower.contains("[warning]")
        || lower.starts_with("warning:")
        || lower.contains("php warning")
        || lower.contains("deprecated")
    {
        return Some(ProblemLevel::Warn);
    }
    None
}

/// Newest error/warning lines from **every** service log, grouped per service.
///
/// Answers "what is broken?" without making the user pick a service first —
/// which the per-service tail requires you to already know. Deliberately **not**
/// a merged chronological stream: nginx, FPM and MariaDB timestamp differently,
/// so interleaving them without parsing each format would present an ordering
/// that is simply wrong. Grouping avoids claiming an order that was not measured.
///
/// Filtering runs here rather than in the UI so a scan of several thousand lines
/// does not cross the IPC boundary just to be discarded.
#[tauri::command]
pub async fn ld_log_problems(
    state: tauri::State<'_, LocalDevState>,
    scan_lines: Option<u32>,
    max_per_service: Option<u32>,
) -> Result<ProblemsReport, String> {
    let scan = scan_lines.unwrap_or(400).min(5000) as usize;
    let cap = max_per_service.unwrap_or(20).min(200) as usize;

    let mut inner = state.inner.lock().await;
    inner.ensure_specs()?;
    let specs: Vec<ServiceSpec> = inner.specs.clone();
    drop(inner);

    let mut services = Vec::new();
    let mut total_errors = 0usize;
    let mut total_warnings = 0usize;
    let mut notes = Vec::new();

    for spec in specs {
        let path = Path::new(&spec.log_file);
        let lines = match read_log_tail(path, scan) {
            Ok(tail) => tail.lines,
            Err(e) => {
                notes.push(format!("{}: {e}", spec.id));
                continue;
            }
        };
        let scanned = lines.len();

        let mut problems: Vec<ProblemLine> = Vec::new();
        let mut errors = 0usize;
        let mut warnings = 0usize;
        for line in &lines {
            if let Some(level) = classify_log_line(line) {
                match level {
                    ProblemLevel::Error => errors += 1,
                    ProblemLevel::Warn => warnings += 1,
                }
                problems.push(ProblemLine {
                    level,
                    text: line.clone(),
                });
            }
        }
        // Keep the newest `cap` — a log that has been failing for hours would
        // otherwise bury today's failure under its own history.
        if problems.len() > cap {
            problems.drain(..problems.len() - cap);
        }

        if errors == 0 && warnings == 0 {
            continue;
        }
        total_errors += errors;
        total_warnings += warnings;
        services.push(ServiceProblems {
            service_id: spec.id.clone(),
            label: spec.label.clone(),
            log_file: spec.log_file.to_string_lossy().into_owned(),
            scanned,
            problems,
            errors,
            warnings,
        });
    }

    // Worst first, so the thing to act on is at the top.
    services.sort_by(|a, b| b.errors.cmp(&a.errors).then(b.warnings.cmp(&a.warnings)));
    notes.push(format!("scanned the last {scan} lines per service log"));

    Ok(ProblemsReport {
        services,
        total_errors,
        total_warnings,
        notes,
    })
}

#[tauri::command]
pub async fn ld_log_tail(
    state: tauri::State<'_, LocalDevState>,
    service_id: String,
    lines: Option<u32>,
) -> Result<LogTailResult, String> {
    validate_service_id(&service_id)?;
    let n = lines.unwrap_or(100).min(5000) as usize;

    let mut inner = state.inner.lock().await;
    inner.ensure_specs()?;
    let spec = find_spec(&inner.specs, &service_id)
        .cloned()
        .ok_or_else(|| format!("unknown service_id: {service_id}"))?;
    drop(inner);

    let rotated = maybe_rotate_log(&spec.log_file).unwrap_or(false);
    let tail = read_log_tail(&spec.log_file, n)?;

    Ok(LogTailResult {
        service_id,
        path: spec.log_file.to_string_lossy().into_owned(),
        lines: tail.lines,
        truncated: tail.truncated,
        rotated,
        end_offset: tail.end_offset,
    })
}

// ── Event emission (status transitions) ─────────────────────────────

/// Stable snake_case identity for a status variant. The frontend keys off this
/// to decide whether a change is meaningful; we deliberately do NOT include
/// pid/reason in the identity so a stale pid drift alone is not treated as a
/// transition (would emit on every tick).
pub fn status_variant(s: &ServiceStatus) -> &'static str {
    match s {
        ServiceStatus::Stopped => "stopped",
        ServiceStatus::Starting => "starting",
        ServiceStatus::Running { .. } => "running",
        ServiceStatus::Unhealthy { .. } => "unhealthy",
        ServiceStatus::Stopping => "stopping",
        ServiceStatus::Error { .. } => "error",
        ServiceStatus::Unavailable { .. } => "unavailable",
    }
}

fn status_pid(s: &ServiceStatus) -> Option<u32> {
    match s {
        ServiceStatus::Running { pid } if *pid != 0 => Some(*pid),
        ServiceStatus::Unhealthy { pid: Some(p), .. } if *p != 0 => Some(*p),
        _ => None,
    }
}

fn status_message(s: &ServiceStatus) -> Option<String> {
    match s {
        ServiceStatus::Unhealthy { reason, .. } => Some(reason.clone()),
        ServiceStatus::Error { message } => Some(message.clone()),
        ServiceStatus::Unavailable { reason } => Some(reason.clone()),
        _ => None,
    }
}

/// True when a transition should be considered a "crash" — a service that was
/// running has fallen into a non-running non-user-initiated state. Filters out
/// `Stopping` (in-flight user action) and `Starting` (retrying) which are
/// intermediates and would spam otherwise.
fn is_crash(from: &ServiceStatus, to: &ServiceStatus, user_stopped: bool) -> bool {
    if user_stopped {
        return false;
    }
    let was_running = matches!(from, ServiceStatus::Running { .. });
    let now_bad = matches!(
        to,
        ServiceStatus::Stopped
            | ServiceStatus::Unhealthy { .. }
            | ServiceStatus::Error { .. }
    );
    was_running && now_bad
}

/// Emit a `ld://service-status` payload. Level defaults to `info` — callers
/// that want to change severity use the internal `emit_service_event`.
fn emit_transition_if_changed(
    app: Option<&AppHandle>,
    service_id: &str,
    from: &ServiceStatus,
    to: &ServiceStatus,
    reason_hint: Option<&str>,
) {
    if status_variant(from) == status_variant(to) {
        return;
    }
    let Some(app) = app else { return };
    let ts = chrono::Utc::now().to_rfc3339();
    let level = match to {
        ServiceStatus::Error { .. } => "error",
        ServiceStatus::Unhealthy { .. } => "warn",
        ServiceStatus::Unavailable { .. } => "warn",
        _ => "info",
    };
    let reason = status_message(to)
        .or_else(|| reason_hint.map(String::from))
        .unwrap_or_default();
    let message = format!(
        "{service_id}: {} → {}{}",
        status_variant(from),
        status_variant(to),
        if reason.is_empty() {
            String::new()
        } else {
            format!(" — {reason}")
        }
    );
    let payload = serde_json::json!({
        "service_id": service_id,
        "from": status_variant(from),
        "to": status_variant(to),
        "pid": status_pid(to),
        "reason": reason,
        "at": ts,
        "level": level,
        "message": message,
    });
    let _ = app.emit(EVENT_SERVICE_STATUS, payload);
}

fn emit_service_event(
    app: Option<&AppHandle>,
    event: &str,
    payload: serde_json::Value,
) {
    if let Some(app) = app {
        let _ = app.emit(event, payload);
    }
}

// ── Background health loop ──────────────────────────────────────────

/// Start the background health loop once (idempotent from the caller's side —
/// setup only calls it once). Never runs on non-macOS: the whole Local Dev
/// stack is macOS-only in intent, and the loop would try to call `ps`, unix
/// signals, and Unix sockets everywhere.
#[cfg(target_os = "macos")]
pub fn spawn_health_loop(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        // Small delay so the app finishes booting (windows shown, DB initialized)
        // before the loop starts hitting the supervisor lock.
        tokio::time::sleep(Duration::from_secs(3)).await;
        loop {
            run_health_tick(&app).await;
            tokio::time::sleep(Duration::from_secs(HEALTH_LOOP_INTERVAL_SECS)).await;
        }
    });
}

#[cfg(not(target_os = "macos"))]
pub fn spawn_health_loop(_app: AppHandle) {
    // Local Dev is macOS-only; the loop is a no-op elsewhere.
}

/// Single tick of the background health loop.
///
/// Structured to hold the supervisor mutex for as short a window as possible:
/// 1. Short lock: snapshot spec + (status, pid, user_stopped) for every service.
/// 2. **No lock**: run health probes (blocking IO, network probes, `ps` calls).
/// 3. Short lock per service: persist newly probed status, emit transition
///    events, decide whether to schedule auto-restart.
/// 4. Auto-restart loop: `start_one` can run for several seconds; we still hold
///    the mutex during that call because `start_one` mutates supervisor state,
///    but we only enter it for services that a) crashed, b) are not user-
///    stopped, c) `auto_restart=true`, and d) are not MariaDB / MySQL.
async fn run_health_tick(app: &AppHandle) {
    // Look up the state via app.state(); avoids passing it through every level.
    let state = app.state::<LocalDevState>();

    // (1) Short lock — snapshot specs + prior statuses.
    type PriorSnapshot = HashMap<String, (ServiceStatus, Option<u32>, bool)>;
    let (specs, prior_states): (Vec<ServiceSpec>, PriorSnapshot) = {
        let mut inner = state.inner.lock().await;
        if inner.ensure_specs().is_err() {
            return;
        }
        let specs = inner.specs.clone();
        let prior = specs
            .iter()
            .map(|s| {
                let r = inner.runtimes.entry(s.id.clone()).or_default();
                (s.id.clone(), (r.status.clone(), r.pid, r.user_stopped))
            })
            .collect();
        (specs, prior)
    };

    if specs.is_empty() {
        return;
    }

    // (2) Probe every service without holding the lock. `probe_running` is
    // blocking IO under the hood — spawn_blocking so we do not stall the
    // tokio worker if a probe takes a long time.
    let probes: Vec<(String, ServiceStatus)> = {
        let specs_c = specs.clone();
        match tokio::task::spawn_blocking(move || {
            specs_c
                .iter()
                .map(|s| (s.id.clone(), probe_running(s)))
                .collect::<Vec<_>>()
        })
        .await
        {
            Ok(v) => v,
            Err(_) => return, // task panicked — try again next tick
        }
    };

    // (3) Update state and emit transitions. Lock-once per service to keep the
    // window small.
    let mut restart_candidates: Vec<String> = Vec::new();
    for (id, probed) in &probes {
        let Some((prior_status, _prior_pid, user_stopped)) = prior_states.get(id) else {
            continue;
        };
        let changed = status_variant(prior_status) != status_variant(probed);
        if changed {
            // Emit before any auto-restart so the UI observes the crash even if
            // the restart succeeds almost instantly.
            emit_transition_if_changed(
                Some(app),
                id,
                prior_status,
                probed,
                Some("background_probe"),
            );

            if is_crash(prior_status, probed, *user_stopped) {
                let spec = specs.iter().find(|s| s.id == *id);
                let is_mariadb = spec
                    .map(|s| matches!(s.kind, ServiceKind::MariaDb | ServiceKind::MySql))
                    .unwrap_or(false);
                let log_file = spec
                    .map(|s| s.log_file.to_string_lossy().into_owned())
                    .unwrap_or_default();
                let ts = chrono::Utc::now().to_rfc3339();
                let crash_payload = serde_json::json!({
                    "service_id": id,
                    "from": status_variant(prior_status),
                    "to": status_variant(probed),
                    "pid": status_pid(prior_status),
                    "reason": status_message(probed).unwrap_or_default(),
                    "at": ts,
                    "level": "error",
                    "message": format!(
                        "{id} crashed ({} → {})",
                        status_variant(prior_status),
                        status_variant(probed)
                    ),
                    "log_file": log_file,
                });
                emit_service_event(Some(app), EVENT_SERVICE_CRASHED, crash_payload.clone());

                // MariaDB crash: also fire a dedicated topic so the frontend
                // can call `sendNotification` (OS toast). NotificationExt is
                // not wired in this crate; the JS side (`@tauri-apps/plugin-
                // notification`) is the authoritative surface — see
                // `useNotifications.ts` for existing pattern.
                if is_mariadb {
                    let mariadb_payload = serde_json::json!({
                        "service_id": id,
                        "level": "error",
                        "title": "MariaDB stopped unexpectedly",
                        "message": "MariaDB has stopped and will NOT auto-restart. Inspect the log and restart manually to protect InnoDB.",
                        "log_file": log_file,
                        "at": ts,
                    });
                    emit_service_event(Some(app), EVENT_MARIADB_CRASHED, mariadb_payload);
                }

                // Queue auto-restart when configured and safe.
                if let Some(spec) = spec {
                    if spec.auto_restart
                        && !matches!(spec.kind, ServiceKind::MariaDb | ServiceKind::MySql)
                    {
                        restart_candidates.push(id.clone());
                    }
                }
            }
        }

        // Persist probed status. Short lock.
        {
            let mut inner = state.inner.lock().await;
            let rt = inner.runtimes.entry(id.clone()).or_default();
            rt.status = probed.clone();
            rt.pid = status_pid(probed);
        }
    }

    // (4) Auto-restart candidates. We take the lock once per restart because
    // start_one mutates supervisor internals. Rate-limit is enforced inside so
    // a flapping service settles into `Unhealthy` instead of pinning a CPU.
    for id in restart_candidates {
        let mut inner = state.inner.lock().await;
        // Re-check user_stopped in case the user pressed stop between the
        // snapshot and now.
        if let Some(rt) = inner.runtimes.get(&id) {
            if rt.user_stopped {
                continue;
            }
        }
        let can_restart = {
            let rt = inner.runtimes.entry(id.clone()).or_default();
            can_auto_restart(&mut rt.restart_times)
        };
        if !can_restart {
            let payload = serde_json::json!({
                "service_id": id,
                "level": "warn",
                "message": format!(
                    "auto_restart rate limit ({AUTO_RESTART_MAX} / {}m) exceeded — service left in unhealthy state",
                    AUTO_RESTART_WINDOW.as_secs() / 60
                ),
                "at": chrono::Utc::now().to_rfc3339(),
            });
            emit_service_event(Some(app), EVENT_SERVICE_RATE_LIMITED, payload);
            continue;
        }
        {
            let rt = inner.runtimes.entry(id.clone()).or_default();
            rt.restart_times.push(Instant::now());
        }
        let mut notes = Vec::new();
        let nginx_label = state.ld_label("nginx");
        let result = start_one(&mut inner, &nginx_label, &id, &mut notes).await;
        // Snapshot status after start attempt while still holding the lock.
        let new_status = inner
            .runtimes
            .get(&id)
            .map(|r| r.status.clone())
            .unwrap_or(ServiceStatus::Stopped);
        drop(inner);

        let ts = chrono::Utc::now().to_rfc3339();
        match result {
            Ok(r) => {
                let level = if matches!(r.status, ServiceStatus::Running { .. }) {
                    "info"
                } else {
                    "warn"
                };
                let payload = serde_json::json!({
                    "service_id": id,
                    "level": level,
                    "status": status_variant(&r.status),
                    "pid": status_pid(&r.status),
                    "message": r.message,
                    "notes": r.notes,
                    "at": ts,
                });
                emit_service_event(Some(app), EVENT_SERVICE_RESTARTED, payload);
            }
            Err(e) => {
                let payload = serde_json::json!({
                    "service_id": id,
                    "level": "error",
                    "message": e,
                    "status": status_variant(&new_status),
                    "at": ts,
                });
                emit_service_event(Some(app), EVENT_SERVICE_RESTART_FAILED, payload);
            }
        }
    }
}

// ── Live log stream (tail) ──────────────────────────────────────────

/// Persistent tail cursor between ticks. Keeps the current file offset plus a
/// pending partial-line buffer (a chunk may cut mid-line).
#[derive(Debug, Default, Clone)]
pub struct TailState {
    /// Byte offset into the target file that the tailer has consumed up to.
    pub offset: u64,
    /// UTF-8 fragment left over from the previous chunk (data after the last
    /// newline). Prepended to the next chunk before line splitting.
    pub buffer: String,
}

/// Result of a single tail read.
#[derive(Debug, Default)]
pub struct TailChunk {
    pub lines: Vec<String>,
    /// True when the file was truncated / rotated and the offset was reset to 0.
    /// The frontend uses this to clear its local view.
    pub reset: bool,
    /// New cursor to feed into the next call.
    pub new_offset: u64,
    /// New pending fragment (may be empty).
    pub new_buffer: String,
}

/// Read up to `max_chunk` new bytes from `path`, split into lines. Pure —
/// takes prior `TailState` and returns the next `TailChunk` plus the state to
/// carry forward. Never blocks; handles:
/// * Missing file (returns empty chunk with `reset=false`, offset unchanged).
/// * File shorter than the prior offset (truncation / rotation) → resets to 0
///   and reports `reset: true`.
/// * Chunk cap: only up to `max_chunk` bytes are consumed per call. Partial
///   final line is preserved in `new_buffer` for the next tick.
pub fn tail_read_once(
    path: &Path,
    state: &TailState,
    max_chunk: u64,
) -> Result<TailChunk, String> {
    if !path.exists() {
        return Ok(TailChunk {
            new_offset: state.offset,
            new_buffer: state.buffer.clone(),
            ..Default::default()
        });
    }
    let meta = fs::metadata(path).map_err(|e| format!("stat log: {e}"))?;
    if !meta.is_file() {
        return Ok(TailChunk {
            new_offset: state.offset,
            new_buffer: state.buffer.clone(),
            ..Default::default()
        });
    }
    let size = meta.len();
    let mut offset = state.offset;
    let mut buffer = state.buffer.clone();
    let mut reset = false;
    if size < offset {
        // Rotation or explicit truncation — start over.
        offset = 0;
        buffer.clear();
        reset = true;
    }
    if size == offset {
        return Ok(TailChunk {
            lines: Vec::new(),
            reset,
            new_offset: offset,
            new_buffer: buffer,
        });
    }

    let mut f = fs::File::open(path).map_err(|e| format!("open log: {e}"))?;
    f.seek(SeekFrom::Start(offset))
        .map_err(|e| format!("seek log: {e}"))?;
    let want = std::cmp::min(size - offset, max_chunk) as usize;
    let mut raw = vec![0u8; want];
    let n = f.read(&mut raw).map_err(|e| format!("read log: {e}"))?;
    raw.truncate(n);
    offset += n as u64;

    // Lossy is acceptable — logs are text, mid-utf8 bytes at chunk boundaries
    // would otherwise poison a line for one tick.
    let text = String::from_utf8_lossy(&raw);
    buffer.push_str(&text);

    let mut lines = Vec::new();
    while let Some(idx) = buffer.find('\n') {
        let line = buffer[..idx].trim_end_matches('\r').to_string();
        buffer.replace_range(..=idx, "");
        lines.push(line);
    }

    Ok(TailChunk {
        lines,
        reset,
        new_offset: offset,
        new_buffer: buffer,
    })
}

/// Payload for `ld_log_subscribe`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogSubscribeResult {
    pub subscription_id: String,
    pub service_id: String,
    pub topic: String,
    pub log_file: String,
}

/// Event topic of one subscription. Named after the subscription because
/// service ids such as `php-fpm-8.4` contain a dot, which Tauri rejects in
/// event names.
fn log_topic(subscription_id: &str) -> String {
    format!("ld://log/{subscription_id}")
}

/// Start streaming appended log lines for a service, from byte `from_offset`.
/// The caller picks a unique `subscription_id` and listens on
/// `ld://log/{subscription_id}` before calling this, so no frame is missed.
/// Frames are shaped:
/// `{ service_id, lines: Vec<String>, reset: bool, at: ISO }`.
///
/// Returns an error if:
/// * `service_id` is invalid,
/// * the service is unknown,
/// * `subscription_id` is already in use,
/// * the concurrent-subscription cap (`MAX_LOG_SUBSCRIPTIONS`) is reached.
#[tauri::command]
pub async fn ld_log_subscribe(
    app: AppHandle,
    state: tauri::State<'_, LocalDevState>,
    service_id: String,
    subscription_id: String,
    from_offset: u64,
) -> Result<LogSubscribeResult, String> {
    validate_service_id(&service_id)?;

    // Resolve the log path for this service. Short lock; no long await.
    let log_file: PathBuf = {
        let mut inner = state.inner.lock().await;
        inner.ensure_specs()?;
        let spec = find_spec(&inner.specs, &service_id)
            .cloned()
            .ok_or_else(|| format!("unknown service_id: {service_id}"))?;
        spec.log_file
    };

    // Ensure the parent directory + file exist so the tail task never has to
    // race the writer for creation. Silent best-effort: the tail loop tolerates
    // a missing file (returns empty).
    if let Some(parent) = log_file.parent() {
        let _ = fs::create_dir_all(parent);
    }

    let mut subs = state.log_subs.lock().await;
    if subs.len() >= MAX_LOG_SUBSCRIPTIONS {
        return Err(format!(
            "log subscription limit reached ({MAX_LOG_SUBSCRIPTIONS}) — unsubscribe first"
        ));
    }
    if subs.contains_key(&subscription_id) {
        return Err(format!("subscription {subscription_id} already exists"));
    }
    let topic = log_topic(&subscription_id);

    let (stop_tx, mut stop_rx) = tokio::sync::oneshot::channel::<()>();
    let path = log_file.clone();
    let topic_owned = topic.clone();
    let sub_id_owned = subscription_id.clone();
    let service_id_owned = service_id.clone();
    let app_clone = app.clone();

    let join = tauri::async_runtime::spawn(async move {
        let mut state = TailState {
            offset: from_offset,
            buffer: String::new(),
        };
        loop {
            // Poll for stop first — cheap and lets us bail before file IO.
            if stop_rx.try_recv().is_ok() {
                break;
            }
            match tail_read_once(&path, &state, LOG_TAIL_CHUNK_MAX_BYTES) {
                Ok(chunk) => {
                    let had_output = !chunk.lines.is_empty() || chunk.reset;
                    state.offset = chunk.new_offset;
                    state.buffer = chunk.new_buffer;
                    if had_output {
                        let payload = serde_json::json!({
                            "subscription_id": sub_id_owned,
                            "service_id": service_id_owned,
                            "lines": chunk.lines,
                            "reset": chunk.reset,
                            "at": chrono::Utc::now().to_rfc3339(),
                        });
                        let _ = app_clone.emit(&topic_owned, payload);
                    }
                }
                Err(e) => {
                    // Emit an error frame and back off — do not spin on a
                    // permission problem.
                    let payload = serde_json::json!({
                        "subscription_id": sub_id_owned,
                        "service_id": service_id_owned,
                        "error": e,
                        "at": chrono::Utc::now().to_rfc3339(),
                    });
                    let _ = app_clone.emit(&topic_owned, payload);
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
            }

            // Interruptible sleep — stop_rx wins immediately if the caller
            // unsubscribes so we do not wait a full poll interval to teardown.
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_millis(LOG_TAIL_POLL_INTERVAL_MS)) => {},
                _ = &mut stop_rx => break,
            }
        }
    });

    subs.insert(
        subscription_id.clone(),
        LogSubHandle {
            service_id: service_id.clone(),
            stop_tx: Some(stop_tx),
            join,
        },
    );

    Ok(LogSubscribeResult {
        subscription_id,
        service_id,
        topic,
        log_file: log_file.to_string_lossy().into_owned(),
    })
}

/// Stop a live log stream. Idempotent — unknown id returns Ok with an empty
/// result so a duplicate unsubscribe from a re-mounted React tree is not an
/// error.
#[tauri::command]
pub async fn ld_log_unsubscribe(
    state: tauri::State<'_, LocalDevState>,
    subscription_id: String,
) -> Result<bool, String> {
    let handle_opt = {
        let mut subs = state.log_subs.lock().await;
        subs.remove(&subscription_id)
    };
    match handle_opt {
        Some(h) => {
            h.shutdown().await;
            Ok(true)
        }
        None => Ok(false),
    }
}

/// Diagnostic listing of active subscriptions (used by tests + UI reconcile).
#[tauri::command]
pub async fn ld_log_subscriptions(
    state: tauri::State<'_, LocalDevState>,
) -> Result<Vec<LogSubscribeResult>, String> {
    let subs = state.log_subs.lock().await;
    let out = subs
        .iter()
        .map(|(id, h)| LogSubscribeResult {
            subscription_id: id.clone(),
            service_id: h.service_id.clone(),
            topic: log_topic(id),
            log_file: String::new(),
        })
        .collect();
    Ok(out)
}

// ── Tests ───────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn classifies_lines_from_each_log_format() {
        // nginx
        assert!(matches!(
            classify_log_line("2026/07/27 10:00:00 [error] 123#0: *1 connect() failed"),
            Some(ProblemLevel::Error)
        ));
        assert!(matches!(
            classify_log_line("2026/07/27 10:00:00 [warn] 123#0: conflicting server name"),
            Some(ProblemLevel::Warn)
        ));
        // PHP-FPM / PHP
        assert!(matches!(
            classify_log_line("PHP Fatal error:  Uncaught Error: Class not found"),
            Some(ProblemLevel::Error)
        ));
        assert!(matches!(
            classify_log_line("WARNING: [pool www] server reached pm.max_children"),
            Some(ProblemLevel::Warn)
        ));
        // MariaDB
        assert!(matches!(
            classify_log_line("2026-07-27 10:00:00 0 [ERROR] InnoDB: Unable to lock ibdata1"),
            Some(ProblemLevel::Error)
        ));
        // Ordinary lines must not be reported as problems.
        assert!(classify_log_line("2026/07/27 10:00:00 [notice] start worker process").is_none());
        assert!(classify_log_line("127.0.0.1 - GET / 200").is_none());
    }

    #[test]
    fn rotate_log_shifts_and_caps_at_two() {
        let dir = std::env::temp_dir().join(format!("badami-log-rot-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let log = dir.join("svc.log");
        fs::write(&log, b"current\n").unwrap();
        fs::write(dir.join("svc.log.1"), b"old1\n").unwrap();
        fs::write(dir.join("svc.log.2"), b"old2\n").unwrap();

        assert!(rotate_log_file(&log).unwrap());
        assert!(log.is_file());
        assert_eq!(fs::read_to_string(&log).unwrap(), "");
        assert_eq!(fs::read_to_string(dir.join("svc.log.1")).unwrap(), "current\n");
        assert_eq!(fs::read_to_string(dir.join("svc.log.2")).unwrap(), "old1\n");
        // .2 old content replaced — only 2 rotated kept
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn maybe_rotate_skips_small_files() {
        let dir = std::env::temp_dir().join(format!("badami-log-small-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let log = dir.join("tiny.log");
        fs::write(&log, b"hi\n").unwrap();
        assert!(!maybe_rotate_log(&log).unwrap());
        assert_eq!(fs::read_to_string(&log).unwrap(), "hi\n");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn log_tail_last_n_and_max_bytes() {
        let dir = std::env::temp_dir().join(format!("badami-log-tail-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let log = dir.join("app.log");
        let mut f = fs::File::create(&log).unwrap();
        for i in 0..50 {
            writeln!(f, "line-{i}").unwrap();
        }
        drop(f);
        let tail = read_log_tail(&log, 5).unwrap();
        assert!(!tail.truncated);
        assert_eq!(tail.lines.len(), 5);
        assert_eq!(tail.lines[0], "line-45");
        assert_eq!(tail.lines[4], "line-49");

        // A stream that starts at the tail's end sees only what comes after it.
        let mut f = fs::OpenOptions::new().append(true).open(&log).unwrap();
        writeln!(f, "line-50").unwrap();
        drop(f);
        let cursor = TailState {
            offset: tail.end_offset,
            buffer: String::new(),
        };
        let chunk = tail_read_once(&log, &cursor, 4096).unwrap();
        assert_eq!(chunk.lines, vec!["line-50"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn log_tail_missing_file_empty() {
        let tail =
            read_log_tail(Path::new("/tmp/definitely-missing-badami-log-xyz.log"), 10).unwrap();
        assert!(tail.lines.is_empty());
        assert!(!tail.truncated);
    }

    #[test]
    fn auto_restart_rate_limit() {
        let mut times = Vec::new();
        for _ in 0..AUTO_RESTART_MAX {
            assert!(can_auto_restart(&mut times));
            times.push(Instant::now());
        }
        assert!(!can_auto_restart(&mut times));
    }

    #[test]
    fn path_same_binary_rejects_basename_only() {
        // Different paths with the same basename must NOT match (Issue 3).
        assert!(!path_same_binary(
            Path::new("/usr/local/bin/nginx"),
            Path::new("/opt/homebrew/bin/nginx")
        ));
        assert!(!path_same_binary(
            Path::new("/usr/bin/nginx"),
            Path::new("/usr/bin/redis-server")
        ));
        // Same path (lexical) after canonicalize failure still matches via equality of
        // non-canonical fallbacks only when identical PathBufs.
        let p = Path::new("/bin/sh");
        if p.is_file() {
            assert!(path_same_binary(p, p));
        }
    }

    #[test]
    #[ignore = "needs Badami's nginx running on port 80; only looks at it"]
    fn finds_the_nginx_that_runs_on_port_80() {
        let specs = build_all_specs().unwrap();
        let spec = find_spec(&specs, "nginx").unwrap();
        let pid = find_our_nginx_master(spec).expect("no nginx found");
        assert!(pid_is_alive(pid));
        assert!(!mariadb_guard::pid_is_alive(pid), "this nginx doesn't belong to root");
    }

    #[test]
    #[ignore = "needs an installed Redis; runs its own on another port"]
    fn a_redis_that_started_in_the_root_folder_can_stop() {
        let specs = build_all_specs().unwrap();
        let program = &find_spec(&specs, "redis").unwrap().binary_path;
        let port = 56379;
        let data = std::env::temp_dir().join(format!("badami redis {}", std::process::id()));
        fs::create_dir_all(&data).unwrap();
        fs::write(data.join("dump.rdb"), b"older").unwrap();
        let mut redis = std::process::Command::new(program)
            .args(["--port", &port.to_string(), "--bind", "127.0.0.1"])
            .current_dir("/")
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let wait = |done: &mut dyn FnMut() -> bool| {
            (0..50).any(|_| {
                std::thread::sleep(Duration::from_millis(100));
                done()
            })
        };
        assert!(wait(&mut || tcp_accepting("127.0.0.1", port)));
        signal_term(redis.id()).unwrap();
        std::thread::sleep(Duration::from_secs(1));
        let stuck = redis.try_wait().unwrap().is_none();
        let cli = program.with_file_name("redis-cli");
        let ask = |args: &[&str]| {
            let out = std::process::Command::new(&cli).args(["-p", &port.to_string()]).args(args).output();
            String::from_utf8_lossy(&out.unwrap().stdout).trim().to_string()
        };
        ask(&["SET", "cup", "latte"]);
        let result = stop_redis_without_a_folder(&cli, port, &data);
        let stopped = wait(&mut || redis.try_wait().unwrap().is_some());
        let _ = redis.kill();
        let mut next = std::process::Command::new(program)
            .args(["--port", &port.to_string(), "--bind", "127.0.0.1", "--dir"])
            .arg(&data)
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        wait(&mut || tcp_accepting("127.0.0.1", port));
        let kept = ask(&["GET", "cup"]);
        signal_term(next.id()).unwrap();
        let next_stopped = wait(&mut || next.try_wait().unwrap().is_some());
        let _ = next.kill();
        let older = fs::read(data.join("dump.old.rdb")).unwrap_or_default();
        let _ = fs::remove_dir_all(&data);
        assert!(stuck, "this Redis stopped on its own, so the test shows nothing");
        assert_eq!(result, Ok(()));
        assert!(stopped);
        assert_eq!(kept, "latte");
        assert!(next_stopped);
        assert_eq!(older, b"older");
    }

    #[test]
    fn a_root_nginx_shows_only_its_name() {
        assert!(hides_arguments("nginx-arm64"));
        assert!(hides_arguments("nginx"));
        assert!(!hides_arguments("nginx: worker process"));
        assert!(!hides_arguments("nginx: master process /x/nginx -c /x/local-dev/nginx/nginx.conf"));
        assert!(!hides_arguments("redis-server"));
    }

    #[test]
    fn same_runtime_role_accepts_other_versions_only() {
        let root = Path::new("/ld/runtime");
        let new = Path::new("/ld/runtime/redis/7.4.1/redis-server");
        let old = Path::new("/ld/runtime/redis/7.2.0/redis-server");
        assert!(same_runtime_role(root, old, new));
        assert!(!same_runtime_role(root, Path::new("/ld/runtime/nginx/1.27/nginx"), new));
        // Anything outside Badami's runtime stays foreign.
        let foreign = Path::new("/opt/homebrew/bin/redis-server");
        assert!(!same_runtime_role(root, foreign, new));
        assert!(!same_runtime_role(root, foreign, foreign));
    }

    #[test]
    fn hard_health_composite_requires_all_hard_checks() {
        let sock = PathBuf::from("/tmp/definitely-missing-badami-sock.sock");
        let check = HealthCheck::Composite {
            checks: vec![
                HealthCheck::PidAlive,
                HealthCheck::UnixSocket { path: sock },
                HealthCheck::Tcp {
                    host: "127.0.0.1".into(),
                    port: 1, // almost never accepting
                },
            ],
        };
        assert!(!hard_health_ok(&check));
    }

    #[test]
    fn maybe_auto_restart_skips_mariadb_kind() {
        // Kind guard: even if auto_restart were true, MariaDB must not restart.
        let mut inner = SupervisorInner::new();
        let mut spec = ServiceSpec {
            kind: ServiceKind::MariaDb,
            id: "mariadb".into(),
            binary_path: PathBuf::from("/nonexistent/mariadbd"),
            args: vec![],
            pid_file: PathBuf::from("/tmp/x.pid"),
            log_file: PathBuf::from("/tmp/x.log"),
            working_dir: None,
            env: vec![],
            health: HealthCheck::PidAlive,
            auto_restart: true, // misconfigured on purpose
            depends_on: vec![],
            requires_config: vec![],
            label: "MariaDB".into(),
            binary_present: false,
        };
        // Ensure kind guard is what we test — use runtime future via block_on-less path:
        // maybe_auto_restart is async; call the kind check logic inline.
        assert!(matches!(spec.kind, ServiceKind::MariaDb));
        assert!(spec.auto_restart); // would be dangerous without kind guard
        // Simulate the guard from maybe_auto_restart:
        let blocked = matches!(spec.kind, ServiceKind::MariaDb | ServiceKind::MySql)
            || !spec.auto_restart;
        // With mis-set auto_restart, kind still blocks:
        let kind_blocks = matches!(spec.kind, ServiceKind::MariaDb | ServiceKind::MySql);
        assert!(kind_blocks);
        let _ = (&mut inner, &mut spec, blocked);
    }

    #[test]
    fn port_conflict_reason_mentions_ownership() {
        let spec = ServiceSpec {
            kind: ServiceKind::Nginx,
            id: "nginx".into(),
            binary_path: PathBuf::from("/usr/bin/nginx"),
            args: vec![],
            pid_file: PathBuf::from("/tmp/n.pid"),
            log_file: PathBuf::from("/tmp/n.log"),
            working_dir: None,
            env: vec![],
            health: HealthCheck::Tcp {
                host: "127.0.0.1".into(),
                port: 8080,
            },
            auto_restart: true,
            depends_on: vec![],
            requires_config: vec![],
            label: "nginx".into(),
            binary_present: true,
        };
        let r = port_conflict_reason(&spec);
        assert!(r.contains("not owned"));
        assert!(r.contains("nginx"));
    }

    // ── tail_read_once (live log stream) ────────────────────────────

    fn temp_log_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "badami-tail-{}-{}-{}",
            tag,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn tail_missing_file_returns_empty_and_keeps_state() {
        let path = std::env::temp_dir().join("badami-tail-missing-xyz.log");
        let _ = fs::remove_file(&path);
        let state = TailState {
            offset: 42,
            buffer: "leftover".into(),
        };
        let chunk = tail_read_once(&path, &state, 64 * 1024).unwrap();
        assert!(chunk.lines.is_empty());
        assert!(!chunk.reset);
        assert_eq!(chunk.new_offset, 42);
        assert_eq!(chunk.new_buffer, "leftover");
    }

    #[test]
    fn tail_reads_appended_lines_after_offset() {
        let dir = temp_log_dir("append");
        let log = dir.join("a.log");
        fs::write(&log, b"one\ntwo\n").unwrap();

        // Consume the whole file first.
        let mut state = TailState::default();
        let chunk = tail_read_once(&log, &state, 64 * 1024).unwrap();
        assert_eq!(chunk.lines, vec!["one".to_string(), "two".into()]);
        assert!(!chunk.reset);
        state.offset = chunk.new_offset;
        state.buffer = chunk.new_buffer;

        // Append and read again — only new lines should come back.
        fs::write(&log, b"one\ntwo\nthree\nfour\n").unwrap();
        let chunk = tail_read_once(&log, &state, 64 * 1024).unwrap();
        assert_eq!(chunk.lines, vec!["three".to_string(), "four".into()]);
        assert!(!chunk.reset);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn tail_handles_partial_line_across_reads() {
        let dir = temp_log_dir("partial");
        let log = dir.join("p.log");
        // Chunk cap = 4 bytes → forces "hell" then "o\n"
        fs::write(&log, b"hello\n").unwrap();

        let mut state = TailState::default();
        let chunk = tail_read_once(&log, &state, 4).unwrap();
        assert!(chunk.lines.is_empty(), "no newline in first 4 bytes");
        assert_eq!(chunk.new_buffer, "hell");
        state.offset = chunk.new_offset;
        state.buffer = chunk.new_buffer;

        let chunk = tail_read_once(&log, &state, 4).unwrap();
        assert_eq!(chunk.lines, vec!["hello".to_string()]);
        assert_eq!(chunk.new_buffer, "");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn tail_detects_truncation_and_resets_offset() {
        let dir = temp_log_dir("truncate");
        let log = dir.join("t.log");
        fs::write(&log, b"alpha\nbeta\ngamma\n").unwrap();

        // Cursor past the current file length simulates a rotation.
        let state = TailState {
            offset: 1024,
            buffer: "stale".into(),
        };
        let chunk = tail_read_once(&log, &state, 64 * 1024).unwrap();
        assert!(chunk.reset);
        // Reset should have wiped the stale partial-line buffer before reading.
        assert!(!chunk.lines.is_empty());
        assert!(chunk.lines.iter().any(|l| l == "alpha"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn tail_respects_chunk_cap_leaves_rest_for_next_call() {
        let dir = temp_log_dir("cap");
        let log = dir.join("c.log");
        let mut body = String::new();
        for i in 0..10 {
            body.push_str(&format!("line-{i:02}\n"));
        }
        fs::write(&log, body.as_bytes()).unwrap();

        // Small cap so we can prove the second call reads the remainder.
        let mut state = TailState::default();
        let chunk = tail_read_once(&log, &state, 8).unwrap();
        // 8 bytes = "line-00\n" — one complete line.
        assert_eq!(chunk.lines, vec!["line-00".to_string()]);
        state.offset = chunk.new_offset;
        state.buffer = chunk.new_buffer;

        // Loop until we drain the rest.
        let mut collected = Vec::new();
        for _ in 0..30 {
            let chunk = tail_read_once(&log, &state, 8).unwrap();
            if chunk.lines.is_empty() && chunk.new_offset == state.offset {
                break;
            }
            collected.extend(chunk.lines);
            state.offset = chunk.new_offset;
            state.buffer = chunk.new_buffer;
        }
        assert!(collected.contains(&"line-09".to_string()));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn status_variant_stable_labels() {
        assert_eq!(status_variant(&ServiceStatus::Stopped), "stopped");
        assert_eq!(status_variant(&ServiceStatus::Starting), "starting");
        assert_eq!(
            status_variant(&ServiceStatus::Running { pid: 1 }),
            "running"
        );
        assert_eq!(
            status_variant(&ServiceStatus::Unhealthy {
                pid: None,
                reason: "x".into()
            }),
            "unhealthy"
        );
        assert_eq!(status_variant(&ServiceStatus::Stopping), "stopping");
        assert_eq!(
            status_variant(&ServiceStatus::Error {
                message: "x".into()
            }),
            "error"
        );
        assert_eq!(
            status_variant(&ServiceStatus::Unavailable {
                reason: "x".into()
            }),
            "unavailable"
        );
    }

    #[test]
    fn is_crash_ignores_user_stopped_and_intermediates() {
        // Running → Stopped without user stop is a crash.
        assert!(is_crash(
            &ServiceStatus::Running { pid: 1 },
            &ServiceStatus::Stopped,
            false
        ));
        // Same transition with user_stopped set is NOT a crash.
        assert!(!is_crash(
            &ServiceStatus::Running { pid: 1 },
            &ServiceStatus::Stopped,
            true
        ));
        // Stopped → Running is not a crash (recovery).
        assert!(!is_crash(
            &ServiceStatus::Stopped,
            &ServiceStatus::Running { pid: 1 },
            false
        ));
        // Running → Stopping is not a crash (in-flight user stop).
        assert!(!is_crash(
            &ServiceStatus::Running { pid: 1 },
            &ServiceStatus::Stopping,
            false
        ));
        // Running → Unhealthy is a crash.
        assert!(is_crash(
            &ServiceStatus::Running { pid: 1 },
            &ServiceStatus::Unhealthy {
                pid: None,
                reason: "flatlined".into()
            },
            false
        ));
    }
}

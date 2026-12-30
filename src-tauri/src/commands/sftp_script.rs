//! A side connection carries one job. Its stdin is a lease: EOF, cancel or
//! missed heartbeats stop the remote process group even if SSH itself hangs.
use super::super::ssh::{Exec, ExecPoll, EXEC_POLL};
use super::*;

const SUPERVISOR: &str = r#"
set -u
for tool in setsid mktemp head timeout; do
    command -v "$tool" >/dev/null || { echo "File tasks need the $tool command on this server." >&2; exit 127; }
done
mask=$(umask)
umask 077
dir=$(mktemp -d "${TMPDIR:-/tmp}/.badami-job.XXXXXXXX") || exit 1
trap 'rm -rf "$dir"' EXIT
stop=0
trap 'stop=1' HUP TERM
trap '' PIPE
timeout 60 head -c "$1" > "$dir/job" || { echo 'The server could not receive the task in time.' >&2; exit 1; }
[ "$(wc -c < "$dir/job")" -eq "$1" ] || exit 1
# Drain the lease independently of the job, which must not read SSH stdin.
exec 3<&0
cat <&3 > "$dir/lease" &
reader=$!
# What the job creates is for others too, such as a web server.
(umask "$mask"; exec setsid sh "$dir/job" </dev/null 3<&-) &
job=$!
ticks=0; last=0; silent=0
while kill -0 "$job" 2>/dev/null; do
    if [ "$stop" = 1 ] || ! kill -0 "$reader" 2>/dev/null || [ "$silent" -ge 45 ]; then
        kill -TERM "-$job" 2>/dev/null || kill -TERM "$job" 2>/dev/null || :
        n=0
        while kill -0 "-$job" 2>/dev/null && [ "$n" -lt 150 ]; do sleep .1; n=$((n+1)); done
        kill -KILL "-$job" 2>/dev/null || :
        break
    fi
    sleep .05
    ticks=$((ticks+1))
    if [ "$ticks" -ge 20 ]; then
        ticks=0; size=$(wc -c < "$dir/lease")
        if [ "$last" -eq "$size" ]; then silent=$((silent+1)); else silent=0; last=$size; fi
    fi
done
wait "$job"; code=$?
kill "$reader" 2>/dev/null || :
wait "$reader" 2>/dev/null || :
exit "$code"
"#;

pub(super) enum Leftover {
    File(String),
}
#[derive(Default)]
pub(super) struct Script<'a> {
    pub body: &'a str,
    pub limit: Option<(u8, usize)>,
}
pub(super) struct Output {
    pub code: i32,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub limited: bool,
}
impl SftpConn {
    pub(super) fn remove(&self, Leftover::File(path): &Leftover) -> bool {
        match self.sftp.unlink(Path::new(path)) {
            Ok(()) => true,
            Err(e) => is_missing(&e),
        }
    }

    /// The shell must see SFTP's filesystem, not the host outside a chroot.
    pub(super) fn has_shell(&self) -> Result<bool, String> {
        if let Some(ok) = self.shell.get() {
            return Ok(ok);
        }
        let home = self
            .read_path(Path::new("."), false)
            .map_err(|e| self.error("Couldn't locate the home folder", e))?;
        let proof = format!("/tmp/.badami-{:032x}", rand::random::<u128>());
        let owns = self.create_empty(&proof).is_ok();
        let test = if owns {
            format!("test -f {}", shell_quote(&proof))
        } else if home != Path::new("/") {
            format!(
                "test \"$(pwd -P)\" = {}",
                shell_quote(&home.to_string_lossy())
            )
        } else {
            return Ok(false);
        };
        let result = self.shell_command(&format!("{test} && echo badami-shell"));
        if owns {
            self.discard(&proof);
        }
        let ok = result?
            .is_some_and(|o| o.exit_code == 0 && o.stdout.lines().any(|s| s == "badami-shell"));
        self.shell.set(Some(ok));
        Ok(ok)
    }
    fn shell_command(&self, cmd: &str) -> Result<Option<super::super::ssh::CommandResult>, String> {
        let mut exec = match Exec::start(&self.session, cmd) {
            Ok(e) => e,
            Err(e) => {
                let reason = self.error("No shell access", e);
                return if is_lost(&reason) {
                    Err(reason)
                } else {
                    Ok(None)
                };
            }
        };
        self.session.set_blocking(false);
        let start = Instant::now();
        let result = loop {
            match exec.poll() {
                Ok(ExecPoll::Ended) => break Ok(Some(exec.result())),
                Ok(_) if start.elapsed() < Duration::from_secs(20) => thread::sleep(EXEC_POLL),
                _ => break Err(self.lost_error()),
            }
        };
        self.session.set_blocking(true);
        result
    }
    #[cfg(test)]
    pub(super) fn quick_script(&self, cmd: &str) -> Result<Option<Output>, String> {
        if !self.has_shell()? {
            return Ok(None);
        }
        Ok(self.shell_command(cmd)?.map(|o| Output {
            code: o.exit_code,
            stdout: o.stdout.into_bytes(),
            stderr: o.stderr.into_bytes(),
            limited: o.truncated,
        }))
    }
    pub(super) fn script_error(&self, what: &str, out: &Output) -> String {
        let s = String::from_utf8_lossy(&out.stderr);
        let reason = s.trim();
        if reason.contains("Traceback (most recent call last):") {
            return format!(
                "{what}: {}",
                reason
                    .lines()
                    .last()
                    .unwrap_or("the server stopped the task")
            );
        }
        if reason.starts_with(FILE_EXISTS) {
            return reason.into();
        }
        format!(
            "{what}: {}",
            self.explain(if reason.is_empty() {
                "the server stopped the task"
            } else {
                reason
            })
        )
    }
    pub(super) fn script(
        &self,
        script: &Script,
        transfer: &Transfer,
    ) -> Result<Option<Output>, String> {
        if !self.has_shell()? {
            return Ok(None);
        }
        self.script_while(script, || transfer.check()).map(Some)
    }
    pub(super) fn script_while(
        &self,
        script: &Script,
        mut check: impl FnMut() -> Result<(), String>,
    ) -> Result<Output, String> {
        let cmd = format!(
            "exec sh -c {} sh {}",
            shell_quote(SUPERVISOR),
            script.body.len()
        );
        let mut ch = self
            .session
            .channel_session()
            .map_err(|e| self.error("Couldn't open task channel", e))?;
        ch.exec(&cmd)
            .map_err(|e| self.error("Couldn't start task", e))?;
        ch.write_all(script.body.as_bytes())
            .map_err(|e| self.error("Couldn't send task", e))?;
        self.session.set_blocking(false);
        let result = (|| {
            let mut out = Output {
                code: 0,
                stdout: Vec::new(),
                stderr: Vec::new(),
                limited: false,
            };
            let mut heartbeat = Instant::now();
            let mut stopped = None;
            let mut count = 0;
            loop {
                let mut buf = [0; 32768];
                let mut received = false;
                for (stream, bytes) in [(0, &mut out.stdout), (1, &mut out.stderr)] {
                    match ch.stream(stream).read(&mut buf) {
                        Ok(n) if n > 0 => {
                            received = true;
                            if stream == 0 {
                                if let Some((b, _)) = script.limit {
                                    count += buf[..n].iter().filter(|c| **c == b).count();
                                }
                            }
                            if bytes.len() + n <= 32 * 1024 * 1024 {
                                bytes.extend_from_slice(&buf[..n]);
                            } else {
                                out.limited = true;
                            }
                        }
                        Ok(_) => {}
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {}
                        Err(_) => return Err(self.lost_error()),
                    }
                }
                if !received && ch.eof() {
                    self.session.set_blocking(true);
                    ch.wait_close()
                        .map_err(|e| self.error("Couldn't finish task", e))?;
                    check()?;
                    out.code = ch
                        .exit_status()
                        .map_err(|e| self.error("Couldn't read task status", e))?;
                    return Ok(out);
                }
                if stopped.is_none() {
                    out.limited |= script.limit.is_some_and(|(_, n)| count >= n);
                    if check().is_err() || out.limited {
                        self.session.set_blocking(true);
                        let eof = ch.send_eof();
                        self.session.set_blocking(false);
                        eof.map_err(|_| self.lost_error())?;
                        stopped = Some(Instant::now());
                    } else if heartbeat.elapsed() > Duration::from_secs(8) {
                        self.session.set_blocking(true);
                        let alive = ch.write_all(b".").is_ok() && self.answers_quickly();
                        self.session.set_blocking(false);
                        if !alive {
                            return Err(self.lost_error());
                        }
                        heartbeat = Instant::now();
                    }
                } else if stopped.is_some_and(|at: Instant| at.elapsed() > Duration::from_secs(40))
                {
                    check()?;
                    return Err("The server didn't finish stopping the task.".into());
                }
                if !received {
                    thread::sleep(Duration::from_millis(12));
                }
            }
        })();
        self.session.set_blocking(true);
        result
    }
}
pub(super) fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}
pub(super) fn path_arg(s: &str) -> String {
    if s.starts_with('/') {
        shell_quote(s)
    } else {
        shell_quote(&format!("./{s}"))
    }
}

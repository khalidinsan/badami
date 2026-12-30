use super::*;
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Debug, Deserialize, Serialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Conflict {
    Fail,
    Replace,
    Skip,
    KeepBoth,
}
#[derive(Debug, Deserialize, Serialize, Clone, Copy, Default)]
#[serde(rename_all = "camelCase")]
pub enum ExtractConflict {
    #[default]
    Fail,
    Replace,
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Task {
    Copy {
        paths: Vec<String>,
        to_dir: String,
        conflict: Conflict,
    },
    Move {
        paths: Vec<String>,
        to_dir: String,
        conflict: Conflict,
    },
    Delete {
        paths: Vec<String>,
    },
    Compress {
        paths: Vec<String>,
        archive: String,
    },
    Extract {
        archive: String,
        to_dir: String,
        #[serde(default)]
        conflict: ExtractConflict,
    },
    Permissions {
        paths: Vec<String>,
        mode: Option<u32>,
        owner: Option<String>,
        group: Option<String>,
        recursive: bool,
    },
    DownloadUrl {
        url: String,
        to_dir: String,
        name: Option<String>,
        replace: bool,
    },
}
#[derive(Serialize, Deserialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TaskResult {
    pub created: Vec<String>,
    pub skipped: Vec<String>,
}
#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Measure {
    pub path: String,
    pub size: u64,
    pub files: u64,
    pub folders: u64,
    pub skipped: u64,
}
#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Checksum {
    pub md5: Option<String>,
    pub sha256: Option<String>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOptions {
    case_sensitive: bool,
    regex: bool,
    include: Option<String>,
}
#[derive(Serialize, Deserialize, Debug)]
pub struct ContentMatch {
    path: String,
    line: u64,
    text: String,
}
#[derive(Serialize, Deserialize, Debug)]
pub struct SearchResult {
    matches: Vec<ContentMatch>,
    truncated: bool,
    skipped: u64,
}
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Details {
    path: String,
    kind: String,
    link_target: Option<String>,
    target_kind: Option<String>,
    real_path: Option<String>,
    size: u64,
    mode: Option<u32>,
    owner: String,
    group: String,
    uid: Option<u32>,
    gid: Option<u32>,
    modified: u64,
    accessed: u64,
}
#[derive(Serialize)]
pub struct Image {
    data: String,
    mime: &'static str,
    size: usize,
}
#[derive(Serialize)]
pub struct Space {
    free: u64,
    total: u64,
}

#[cfg(test)]
#[path = "sftp_live_tests.rs"]
mod live;

#[path = "sftp_remote.rs"]
mod remote_job;
fn job<R: serde::de::DeserializeOwned>(
    conn: &SftpConn,
    t: &Transfer,
    request: Value,
) -> Result<R, String> {
    let action = match request["kind"].as_str() {
        Some("search") => "Content search",
        Some("measure") => "Measuring folders",
        Some("checksum") => "Checksums",
        Some("downloadUrl") => "Downloading a URL",
        Some("copy") => "Copy",
        Some("move") => "Move",
        Some("permissions") => "Changing permissions",
        Some("compress") => "Compression",
        _ => "Extraction",
    };
    let args = base64::engine::general_purpose::STANDARD.encode(request.to_string());
    let body = format!(
        "command -v python3 >/dev/null || {{ echo '{action} needs the python3 package (3.6 or later).' >&2; exit 127; }}\nexec python3 - <<'BADAMI_FILE_JOB'\n{}\nrun('{}')\nBADAMI_FILE_JOB\n",
        remote_job::PROGRAM,
        args
    );
    let out = conn
        .script(
            &sftp_script::Script {
                body: &body,
                limit: None,
            },
            t,
        )?
        .ok_or("This action needs shell access, which this server doesn't allow.")?;
    if out.code != 0 {
        return Err(conn.script_error("Couldn't finish the file task", &out));
    }
    if out.limited {
        return Err("Too many results. Choose a smaller folder.".into());
    }
    serde_json::from_slice(&out.stdout)
        .map_err(|e| format!("The server returned an incomplete result: {e}"))
}
fn run_task(conn: &SftpConn, t: &Transfer, task: Task) -> Result<TaskResult, String> {
    let paths = match &task {
        Task::Copy { paths, .. }
        | Task::Move { paths, .. }
        | Task::Compress { paths, .. }
        | Task::Delete { paths }
        | Task::Permissions { paths, .. } => paths.as_slice(),
        _ => &[],
    };
    for p in paths {
        remote(p)?;
        if matches!(file_name(p), "" | "." | "..") {
            return Err(format!("Refusing to change {p}."));
        }
    }
    match &task {
        Task::Copy { to_dir, .. }
        | Task::Move { to_dir, .. }
        | Task::DownloadUrl { to_dir, .. } => {
            remote(to_dir)?;
        }
        Task::Extract {
            to_dir, archive, ..
        } => {
            remote(to_dir)?;
            remote(archive)?;
        }
        Task::Compress { archive, .. } => {
            remote(archive)?;
        }
        Task::Delete { paths } => {
            for path in paths {
                t.check()?;
                conn.delete_recursive(path, t)?;
            }
            return Ok(TaskResult::default());
        }
        Task::Permissions {
            paths,
            mode,
            owner,
            group,
            recursive,
        } => {
            if mode.is_some_and(|m| m > 0o7777) {
                return Err("Enter permissions between 0000 and 7777.".into());
            }
            if !conn.has_shell()? && owner.is_none() && group.is_none() {
                let mode = mode.ok_or("Choose permissions to change.")?;
                let mut skipped = vec![];
                let mut stack: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
                while let Some(p) = stack.pop() {
                    t.check()?;
                    let s = conn
                        .sftp
                        .lstat(&p)
                        .map_err(|e| conn.error("Couldn't inspect permissions", e))?;
                    if s.file_type().is_symlink() {
                        skipped.push(p.display().to_string());
                        continue;
                    }
                    let bits = if s.is_dir() && *recursive {
                        mode | ((mode & 0o444) >> 2)
                    } else {
                        mode
                    };
                    conn.sftp
                        .setstat(
                            &p,
                            FileStat {
                                perm: Some(bits),
                                uid: None,
                                gid: None,
                                size: None,
                                mtime: None,
                                atime: None,
                            },
                        )
                        .map_err(|e| conn.error("Couldn't set permissions", e))?;
                    if s.is_dir() && *recursive {
                        for (n, _) in conn
                            .list(&p)
                            .map_err(|e| conn.error("Couldn't list folder", e))?
                        {
                            stack.push(folders::safe_child(&p, &n)?);
                        }
                    }
                }
                return Ok(TaskResult {
                    created: vec![],
                    skipped,
                });
            }
        }
    }
    job(conn, t, json!(task))
}
#[tauri::command]
pub async fn sftp_run_task(
    app: AppHandle,
    session_id: String,
    task_id: String,
    task: Task,
) -> Result<TaskResult, String> {
    with_side(app, session_id, Some(task_id), move |c, t| {
        run_task(c, t, task)
    })
    .await
}
#[tauri::command]
pub async fn sftp_measure(
    app: AppHandle,
    session_id: String,
    task_id: String,
    paths: Vec<String>,
) -> Result<Vec<Measure>, String> {
    with_side(app, session_id, Some(task_id), move |c, t| {
        for p in &paths {
            remote(p)?;
        }
        job(c, t, json!({"kind":"measure","paths":paths}))
    })
    .await
}
#[tauri::command]
pub async fn sftp_checksum(
    app: AppHandle,
    session_id: String,
    task_id: String,
    path: String,
) -> Result<Checksum, String> {
    with_side(app, session_id, Some(task_id), move |c, t| {
        remote(&path)?;
        job(c, t, json!({"kind":"checksum","path":path}))
    })
    .await
}
#[tauri::command]
pub async fn sftp_search_content(
    app: AppHandle,
    session_id: String,
    task_id: String,
    base_path: String,
    query: String,
    options: SearchOptions,
) -> Result<SearchResult, String> {
    with_side(app, session_id, Some(task_id), move |c, t| {
        remote(&base_path)?;
        job(
            c,
            t,
            json!({"kind":"search","path":base_path,"query":query,"options":options}),
        )
    })
    .await
}
fn kind(s: &FileStat) -> &'static str {
    if s.is_dir() {
        "directory"
    } else if s.file_type().is_symlink() {
        "symlink"
    } else {
        "file"
    }
}
fn details(c: &SftpConn, path: String) -> Result<Details, String> {
    let p = remote(&path)?;
    let s = c
        .sftp
        .lstat(p)
        .map_err(|e| c.error("Couldn't inspect the file", e))?;
    let link = s.file_type().is_symlink();
    let target_kind = if link {
        match c.sftp.stat(p) {
            Ok(s) => Some(kind(&s).into()),
            Err(e) if is_missing(&e) => None,
            Err(e) => return Err(c.error("Couldn't inspect the link target", e)),
        }
    } else {
        None
    };
    let link_target = if link {
        Some(
            c.read_path(p, true)
                .map_err(|e| c.error("Couldn't read the link", e))?
                .display()
                .to_string(),
        )
    } else {
        None
    };
    let real_path = if link && target_kind.is_none() {
        None
    } else {
        Some(
            c.read_path(p, false)
                .map_err(|e| c.error("Couldn't resolve the path", e))?
                .display()
                .to_string(),
        )
    };
    let (owner, group) = c.owner(&s);
    Ok(Details {
        path,
        kind: kind(&s).into(),
        link_target,
        target_kind,
        real_path,
        size: s.size.unwrap_or(0),
        mode: s.perm.map(|m| m & 0o7777),
        owner,
        group,
        uid: s.uid,
        gid: s.gid,
        modified: s.mtime.unwrap_or(0),
        accessed: s.atime.unwrap_or(0),
    })
}
#[tauri::command]
pub async fn sftp_details(
    app: AppHandle,
    session_id: String,
    path: String,
) -> Result<Details, String> {
    with_conn(app, session_id, move |c| details(c, path)).await
}
#[tauri::command]
pub async fn sftp_symlink(
    app: AppHandle,
    session_id: String,
    target: String,
    path: String,
) -> Result<(), String> {
    with_conn(app, session_id, move |c| {
        c.sftp
            .symlink(remote(&target)?, remote(&path)?)
            .map_err(|e| {
                c.exists_error(&path).unwrap_or_else(|| {
                    c.folder_error(
                        "Couldn't create the link",
                        Path::new(&path)
                            .parent()
                            .and_then(Path::to_str)
                            .unwrap_or("."),
                        e,
                    )
                })
            })
    })
    .await
}
fn image(c: &SftpConn, path: &str) -> Result<Image, String> {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        _ => return Err("This image format isn't supported.".into()),
    };
    let p = remote(path)?;
    let s = c
        .sftp
        .stat(p)
        .map_err(|e| c.error("Couldn't inspect the image", e))?;
    if !s.is_file() {
        return Err("Choose a regular image file.".into());
    }
    let large = "The image is too large to preview. The limit is 15 MB.";
    if s.size.unwrap_or(0) > MAX_IMAGE {
        return Err(large.into());
    }
    let mut bytes = Vec::with_capacity(s.size.unwrap_or(0) as usize);
    c.sftp
        .open(p)
        .map_err(|e| c.error("Couldn't open the image", e))?
        .take(MAX_IMAGE + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| c.error("Couldn't read the image", e))?;
    if bytes.len() as u64 > MAX_IMAGE {
        return Err(large.into());
    }
    Ok(Image {
        mime,
        size: bytes.len(),
        data: base64::engine::general_purpose::STANDARD.encode(bytes),
    })
}
#[tauri::command]
pub async fn sftp_read_image(
    app: AppHandle,
    session_id: String,
    path: String,
) -> Result<Image, String> {
    with_side(app, session_id, None, move |c, _| image(c, &path)).await
}
#[tauri::command]
pub async fn sftp_free_space(
    app: AppHandle,
    session_id: String,
    path: String,
) -> Result<Option<Space>, String> {
    with_conn(app, session_id, move |c| space(c, &path)).await
}
fn space(c: &SftpConn, path: &str) -> Result<Option<Space>, String> {
    let p = remote(path)?;
    let s = c
        .sftp
        .stat(p)
        .map_err(|e| c.error("Couldn't inspect the path", e))?;
    if !s.is_dir() && !s.is_file() {
        return Ok(None);
    }
    // OpenSSH's fstatvfs extension expects a file handle, also for folders.
    match c.sftp.open(p).and_then(|mut f| f.statvfs()) {
        Ok(s) => Ok(Some(Space {
            free: s.f_bavail.saturating_mul(s.f_frsize),
            total: s.f_blocks.saturating_mul(s.f_frsize),
        })),
        Err(e) => {
            let err = c.error("Couldn't check free space", e);
            if is_lost(&err) {
                Err(err)
            } else {
                Ok(None)
            }
        }
    }
}

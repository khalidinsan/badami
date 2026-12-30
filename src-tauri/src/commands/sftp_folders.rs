use super::*;
use serde::Deserialize;

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum FolderConflict {
    Replace,
    Skip,
}
#[derive(Serialize, Default, Debug)]
pub struct Count {
    pub files: u64,
    pub skipped: u64,
}

pub(super) fn safe_child(dir: &Path, name: &Path) -> Result<PathBuf, String> {
    if name.file_name() != Some(name.as_os_str()) || name.components().count() != 1 {
        return Err("The server returned an invalid file name.".into());
    }
    #[cfg(windows)]
    {
        let s = name.to_string_lossy();
        let stem = s.split('.').next().unwrap_or("").to_ascii_uppercase();
        if s.contains(['\\', '/', ':'])
            || s.ends_with([' ', '.'])
            || matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || stem
                .strip_prefix("COM")
                .or_else(|| stem.strip_prefix("LPT"))
                .is_some_and(|s| {
                    matches!(
                        s,
                        "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                    )
                })
        {
            return Err("This name can't be safely downloaded on Windows.".into());
        }
    }
    Ok(dir.join(name))
}
fn text(path: &Path) -> Result<&str, String> {
    path.to_str()
        .ok_or_else(|| format!("{} isn't a UTF-8 path.", path.display()))
}
fn local_err(e: std::io::Error) -> String {
    format!("Couldn't access the local folder: {e}")
}
fn local_dir(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() && !m.is_symlink() => Ok(()),
        Ok(_) => Err(format!("{} isn't a real folder.", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir(path).map_err(local_err)
        }
        Err(e) => Err(local_err(e)),
    }
}
fn remote_dir(c: &SftpConn, path: &Path) -> Result<(), String> {
    match c.sftp.lstat(path) {
        Ok(m) if m.is_dir() => Ok(()),
        Ok(_) => Err(format!("{} isn't a real folder.", path.display())),
        Err(e) if is_missing(&e) => c
            .sftp
            .mkdir(path, 0o755)
            .map_err(|e| c.error("Couldn't create the remote folder", e)),
        Err(e) => Err(c.error("Couldn't inspect the remote folder", e)),
    }
}
fn check_local_tree(root: &Path, rel: &Path) -> Result<(), String> {
    local_dir(root)?;
    let mut at = root.to_owned();
    for component in rel.iter() {
        at = safe_child(&at, Path::new(component))?;
        local_dir(&at)?;
    }
    Ok(())
}
fn check_remote_tree(c: &SftpConn, root: &Path, rel: &Path) -> Result<(), String> {
    remote_dir(c, root)?;
    let mut at = root.to_owned();
    for component in rel.iter() {
        at = safe_child(&at, Path::new(component))?;
        remote_dir(c, &at)?;
    }
    Ok(())
}
pub(super) fn folder(
    c: &SftpConn,
    t: &Transfer,
    local: &Path,
    remote_root: &str,
    upload: Option<FolderConflict>,
) -> Result<Count, String> {
    let root = remote(remote_root)?;
    let mut result = Count::default();
    let mut dirs = vec![PathBuf::new()];
    let mut files = Vec::new();
    let mut total = 0u64;
    if upload.is_some() {
        if !fs::symlink_metadata(local).map_err(local_err)?.is_dir() {
            return Err("Choose a local folder, not a link.".into());
        }
    } else if !c
        .sftp
        .lstat(root)
        .map_err(|e| c.error("Couldn't open the remote folder", e))?
        .is_dir()
    {
        return Err("Choose a remote folder, not a link.".into());
    }
    let mut i = 0;
    while i < dirs.len() {
        t.check()?;
        let rel = dirs[i].clone();
        i += 1;
        let mut add = |name: &Path, is_dir: bool, is_file: bool, size: u64| -> Result<(), String> {
            if !is_dir && !is_file || name.to_str().is_none_or(|s| s.contains('\0')) {
                result.skipped += 1;
                return Ok(());
            }
            let child = safe_child(&rel, name)?;
            if is_dir {
                dirs.push(child)
            } else {
                files.push((child, size));
                total = total.saturating_add(size);
            }
            Ok(())
        };
        if upload.is_some() {
            for child in fs::read_dir(local.join(&rel)).map_err(local_err)? {
                t.check()?;
                let child = child.map_err(local_err)?;
                let m = fs::symlink_metadata(child.path()).map_err(local_err)?;
                add(
                    Path::new(&child.file_name()),
                    m.is_dir(),
                    m.is_file(),
                    m.len(),
                )?;
            }
        } else {
            for (n, m) in c
                .list(&root.join(&rel))
                .map_err(|e| c.error("Couldn't list the remote folder", e))?
            {
                add(&n, m.is_dir(), m.is_file(), m.size.unwrap_or(0))?;
            }
        }
    }
    for d in dirs {
        t.check()?;
        if upload.is_some() {
            check_remote_tree(c, root, &d)?
        } else {
            check_local_tree(local, &d)?
        }
    }
    let mut done = 0;
    for (rel, size) in files {
        t.check()?;
        let local_file = local.join(&rel);
        let dest = root.join(&rel);
        let dest = text(&dest)?;
        #[cfg(windows)]
        let posix = dest.replace('\\', "/");
        #[cfg(windows)]
        let dest = posix.as_str();
        let parent = rel.parent().unwrap_or(Path::new(""));
        if let Some(mode) = upload {
            check_remote_tree(c, root, parent)?;
            match c.sftp.lstat(remote(dest)?) {
                Ok(_) if mode == FolderConflict::Skip => {
                    result.skipped += 1;
                    done += size;
                    t.progress(done, total)?;
                    continue;
                }
                Ok(s) if !s.is_file() => return Err(format!("{dest} isn't a regular file.")),
                Err(e) if !is_missing(&e) => {
                    return Err(c.error("Couldn't check the remote file", e))
                }
                _ => {}
            }
            if !fs::symlink_metadata(&local_file)
                .map_err(local_err)?
                .is_file()
            {
                return Err(format!(
                    "{} is no longer a regular file.",
                    local_file.display()
                ));
            }
            let mut f = fs::File::open(&local_file).map_err(local_err)?;
            c.replace_file(dest, &mut f, None, &mut |n| t.progress(done + n, total))?;
        } else {
            check_local_tree(local, parent)?;
            if fs::symlink_metadata(&local_file).is_ok_and(|m| m.is_symlink()) {
                result.skipped += 1;
                done += size;
                t.progress(done, total)?;
                continue;
            }
            c.download(dest, text(&local_file)?, &mut |n, _| {
                t.progress(done + n, total)
            })?;
        }
        done += size;
        result.files += 1;
    }
    Ok(result)
}
#[tauri::command]
pub async fn sftp_upload_folder(
    app: AppHandle,
    session_id: String,
    transfer_id: String,
    local_path: String,
    remote_path: String,
    conflict: FolderConflict,
) -> Result<Count, String> {
    with_transfer(app, session_id, transfer_id, move |c, t| {
        folder(c, t, Path::new(&local_path), &remote_path, Some(conflict))
    })
    .await
}
#[tauri::command]
pub async fn sftp_download_folder(
    app: AppHandle,
    session_id: String,
    transfer_id: String,
    remote_path: String,
    local_path: String,
) -> Result<Count, String> {
    with_transfer(app, session_id, transfer_id, move |c, t| {
        folder(c, t, Path::new(&local_path), &remote_path, None)
    })
    .await
}

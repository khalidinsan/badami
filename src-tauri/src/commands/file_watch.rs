use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, State};

#[derive(Debug, Clone, Serialize)]
pub struct FileChangedPayload {
    pub watch_id: String,
    pub path: String,
}

pub struct FileWatchState {
    watchers: Mutex<HashMap<String, RecommendedWatcher>>,
}

impl FileWatchState {
    pub fn new() -> Self {
        Self {
            watchers: Mutex::new(HashMap::new()),
        }
    }
}

impl Default for FileWatchState {
    fn default() -> Self {
        Self::new()
    }
}

/// `None` while the file can't be read, as in the middle of an atomic save.
fn content_hash(path: &Path) -> Option<[u8; 32]> {
    std::fs::read(path).ok().map(|data| Sha256::digest(data).into())
}

/// Start watching a local file. Emits `file-watch-changed` with
/// `{ watch_id, path }` whenever its content differs from the last time.
///
/// Watches the folder, because many editors save by replacing the file, and a
/// watch on the file itself ends with the old file.
#[tauri::command]
pub fn watch_file(
    app: AppHandle,
    watch_id: String,
    path: String,
    state: State<FileWatchState>,
) -> Result<(), String> {
    let file = PathBuf::from(&path);
    let folder = file
        .parent()
        .ok_or("The file has no folder to watch.")?
        .to_path_buf();
    // Known before the editor opens the file, so that no save is missed.
    let mut last = content_hash(&file);

    let event_id = watch_id.clone();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
        let Ok(event) = res else { return };
        if matches!(event.kind, EventKind::Access(_)) {
            return;
        }
        let hash = content_hash(&file);
        if hash.is_none() || hash == last {
            return;
        }
        last = hash;
        let _ = app.emit(
            "file-watch-changed",
            FileChangedPayload {
                watch_id: event_id.clone(),
                path: path.clone(),
            },
        );
    })
    .map_err(|e| format!("Failed to create watcher: {e}"))?;

    watcher
        .watch(&folder, RecursiveMode::NonRecursive)
        .map_err(|e| format!("Failed to watch path: {e}"))?;

    state.watchers.lock().unwrap().insert(watch_id, watcher);
    Ok(())
}

/// Stop watching a file by its watch_id.
#[tauri::command]
pub fn unwatch_file(watch_id: String, state: State<FileWatchState>) {
    state.watchers.lock().unwrap().remove(&watch_id);
}

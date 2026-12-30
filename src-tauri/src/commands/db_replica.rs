//! Replacing the synced database on this computer with a new download.
//!
//! libsql can't rewrite a replica in place, so its files keep the text of rows that
//! were changed long ago. A new download doesn't have it.
//!
//! A replica is several files, which can't be renamed at once. A plan on disk says
//! which ones go where. While it is there, the next start finishes the renames, so
//! it always opens one complete set.

use super::db::{
    is_intact, list_tables, open_existing_replica, sidecar, DbInner, DbState, REPLICA_DB, SIDECARS,
    TRANSFER_TIMEOUT,
};
use libsql::{Builder, Connection, Database};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::Path;
use tokio::time::timeout;

const PLAN: &str = ".swap-plan";
const NEW: &str = ".new";
const OLD: &str = ".old";
const REJECTED: &str = ".rejected";

#[derive(Serialize, Deserialize)]
struct Plan {
    /// Added to the name of the set that takes the place
    incoming: String,
    /// The set that has the place goes to this name
    aside: String,
    /// Suffixes of the files in each set
    incoming_files: Vec<String>,
    present_files: Vec<String>,
}

/// A download next to the replica. Not used until it was compared.
pub struct FreshReplica {
    db: Database,
    url: String,
}

fn files_of(path: &Path) -> Vec<String> {
    let exists = |suffix: &&str| sidecar(path, suffix).exists();
    SIDECARS.iter().copied().filter(exists).map(str::to_string).collect()
}

fn remove_set(path: &Path) -> std::io::Result<()> {
    for suffix in SIDECARS {
        match std::fs::remove_file(sidecar(path, suffix)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
    }
    Ok(())
}

/// Make sure that renames are on the disk in their order.
fn sync_dir(dir: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    std::fs::File::open(dir)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}

/// The tests end the process at each of these.
fn step() {
    #[cfg(test)]
    tests::step();
}

fn rename(from: &Path, to: &Path) -> std::io::Result<()> {
    #[cfg(test)]
    tests::before_rename()?;
    std::fs::rename(from, to)
}

fn write_plan(dir: &Path, plan: &Plan) -> std::io::Result<()> {
    let path = sidecar(&dir.join(REPLICA_DB), PLAN);
    let temp = sidecar(&path, ".tmp");
    std::fs::write(&temp, serde_json::to_vec(plan)?)?;
    std::fs::File::open(&temp)?.sync_all()?;
    step();
    rename(&temp, &path)?;
    sync_dir(dir)
}

fn read_plan(dir: &Path) -> Result<Option<Plan>, String> {
    match std::fs::read(sidecar(&dir.join(REPLICA_DB), PLAN)) {
        Ok(json) => serde_json::from_slice(&json).map(Some).map_err(|e| e.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Do the renames of a plan that are left. All of the present set go aside before
/// the first new file takes a place, so what was done already can be seen.
fn carry_out(dir: &Path, plan: &Plan) -> std::io::Result<()> {
    let path = dir.join(REPLICA_DB);
    let (incoming, aside) = (sidecar(&path, &plan.incoming), sidecar(&path, &plan.aside));
    for suffix in &plan.present_files {
        if !sidecar(&aside, suffix).exists() {
            step();
            rename(&sidecar(&path, suffix), &sidecar(&aside, suffix))?;
        }
    }
    sync_dir(dir)?;
    for suffix in &plan.incoming_files {
        if sidecar(&incoming, suffix).exists() {
            step();
            rename(&sidecar(&incoming, suffix), &sidecar(&path, suffix))?;
        }
    }
    sync_dir(dir)
}

/// The new set was opened and is good: forget the plan, then the old set.
fn confirm(dir: &Path, plan: &Plan) -> std::io::Result<()> {
    let path = dir.join(REPLICA_DB);
    step();
    std::fs::remove_file(sidecar(&path, PLAN))?;
    sync_dir(dir)?;
    step();
    remove_set(&sidecar(&path, &plan.aside))
}

/// Put the old set back.
fn revert(dir: &Path, plan: &Plan) -> std::io::Result<()> {
    remove_set(&sidecar(&dir.join(REPLICA_DB), REJECTED))?;
    let back = Plan {
        incoming: plan.aside.clone(),
        aside: REJECTED.to_string(),
        incoming_files: plan.present_files.clone(),
        // Opening the rejected database can create or remove sidecars.
        present_files: files_of(&dir.join(REPLICA_DB)),
    };
    write_plan(dir, &back)?;
    carry_out(dir, &back)?;
    confirm(dir, &back)
}

/// Finish a replacement that was cut off, before the replica is opened.
pub async fn resume(dir: &Path, url: &str, token: &str) -> Result<(), String> {
    let path = dir.join(REPLICA_DB);
    let failed = |e: std::io::Error| format!("Can't finish replacing the synced database: {e}");
    let Some(plan) = read_plan(dir)? else {
        // Without a plan, these are left over and not in use
        for name in [NEW, OLD, REJECTED] {
            if let Err(e) = remove_set(&sidecar(&path, name)) {
                eprintln!("[sync] couldn't remove an old download: {e}");
            }
        }
        return Ok(());
    };
    carry_out(dir, &plan).map_err(failed)?;
    let is_good = match open_existing_replica(dir, url, token).await {
        Ok((_db, conn)) => is_intact(&conn).await,
        Err(_) => false,
    };
    if is_good { confirm(dir, &plan) } else { revert(dir, &plan) }.map_err(failed)
}

/// The number of rows in every table, and a hash over all of them in any order.
async fn digest(conn: &Connection) -> Result<BTreeMap<String, (u64, [u128; 2])>, String> {
    let failed = |e: libsql::Error| e.to_string();
    let mut digests = BTreeMap::new();
    for (table, sql) in list_tables(conn).await? {
        let mut rows =
            conn.query(&format!("SELECT * FROM \"{table}\""), ()).await.map_err(failed)?;
        let (mut count, mut sum) = (0, [0u128; 2]);
        while let Some(row) = rows.next().await.map_err(failed)? {
            let mut hash = Sha256::new();
            for i in 0..rows.column_count() {
                // The debug form has the type and escapes the text
                hash.update(format!("{:?},", row.get_value(i).map_err(failed)?));
            }
            let hash = hash.finalize();
            for (sum, half) in sum.iter_mut().zip(hash.chunks(16)) {
                *sum = sum.wrapping_add(u128::from_le_bytes(half.try_into().unwrap_or_default()));
            }
            count += 1;
        }
        digests.insert(format!("{table} {sql}"), (count, sum));
    }
    Ok(digests)
}

#[cfg(unix)]
fn free_space(dir: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
    // SAFETY: a valid path, and a struct that the call fills
    unsafe {
        let mut info: libc::statvfs = std::mem::zeroed();
        (libc::statvfs(path.as_ptr(), &mut info) == 0)
            .then(|| info.f_bavail as u64 * info.f_frsize as u64)
    }
}

#[cfg(windows)]
fn free_space(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    let path: Vec<u16> = dir.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0;
    // SAFETY: a path that ends with 0, and a number that the call fills
    let done = unsafe {
        windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
            path.as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (done != 0).then_some(free)
}

impl DbState {
    /// Download the synced database again, next to the one in use. Needs no lock:
    /// nothing else knows these files.
    pub async fn download_beside(&self, dir: &Path) -> Result<FreshReplica, String> {
        let server = {
            let guard = self.inner.lock().await;
            guard.as_ref().and_then(|inner| inner.server()).ok_or("Sync is off.")?
        };
        let path = dir.join(REPLICA_DB);
        if read_plan(dir)?.is_some() {
            return Err("The last replacement isn't finished. Restart Badami.".to_string());
        }
        let size: u64 = SIDECARS
            .iter()
            .filter_map(|suffix| std::fs::metadata(sidecar(&path, suffix)).ok())
            .map(|file| file.len())
            .sum();
        if free_space(dir).is_none_or(|free| free < size * 2) {
            return Err(format!(
                "There is too little free space on this disk. It takes {} MB.",
                (size * 2).div_ceil(1024 * 1024)
            ));
        }
        let new = sidecar(&path, NEW);
        remove_set(&new).map_err(|e| e.to_string())?;
        let download = async {
            let db = Builder::new_remote_replica(&new, server.0.clone(), server.1).build().await?;
            db.sync().await?;
            Ok::<_, libsql::Error>(db)
        };
        let db = timeout(TRANSFER_TIMEOUT, download)
            .await
            .map_err(|_| "The sync server timed out")?
            .map_err(|e| e.to_string())?;
        Ok(FreshReplica { db, url: server.0 })
    }

    /// Use the download instead of the present replica, if both hold the same. When
    /// anything is in doubt, the present one stays.
    pub async fn replace_replica(&self, dir: &Path, fresh: FreshReplica) -> Result<(), String> {
        let _sync = self.sync_lock.lock().await;
        let mut guard = self.inner.lock().await;
        let path = dir.join(REPLICA_DB);
        let new = sidecar(&path, NEW);
        let discard = |reason: String| {
            let _ = remove_set(&new);
            reason
        };
        let FreshReplica { db, url } = fresh;
        let token = match guard.as_ref().and_then(|inner| inner.server()) {
            Some((present, token)) if present == url => token,
            _ => return Err(discard("Sync was changed.".to_string())),
        };
        let inner = guard.as_ref().ok_or("Database not initialized")?;
        let compare = async {
            // Writes go to the server and are never kept back here. A replica that had
            // something of its own would differ from the download.
            for db in [&*inner.db, &db] {
                timeout(TRANSFER_TIMEOUT, db.sync())
                    .await
                    .map_err(|_| "The sync server timed out")?
                    .map_err(|e| e.to_string())?;
            }
            let conn = db.connect().map_err(|e| e.to_string())?;
            let (present, found) = (digest(&inner.conn).await?, digest(&conn).await?);
            #[cfg(test)]
            let found = tests::spoiled(found);
            if present != found {
                return Err("The new download isn't the same as the present database.".to_string());
            }
            Ok(present)
        };
        let expected = compare.await;
        drop(db);
        let expected = expected.map_err(discard)?;
        self.install_download(dir, &mut guard, &url, &token, expected).await
    }

    async fn install_download(
        &self, dir: &Path, slot: &mut Option<DbInner>, url: &str, token: &str,
        expected: BTreeMap<String, (u64, [u128; 2])>,
    ) -> Result<(), String> {
        let path = dir.join(REPLICA_DB);
        let new = sidecar(&path, NEW);
        // An earlier successful installation may have failed to unlink its old set.
        remove_set(&sidecar(&path, OLD)).map_err(|e| e.to_string())?;

        // Closing a database can still change its files
        let parts = super::db::close_replica(dir, slot).await?;
        let plan = Plan {
            incoming: NEW.to_string(),
            aside: OLD.to_string(),
            incoming_files: files_of(&new),
            present_files: files_of(&path),
        };
        let swap = || {
            for suffix in &plan.incoming_files {
                std::fs::File::open(sidecar(&new, suffix))?.sync_all()?;
            }
            write_plan(dir, &plan)?;
            carry_out(dir, &plan)
        };
        let swapped = swap().map_err(|e| e.to_string());
        let opened = match swapped {
            Ok(()) => match open_existing_replica(dir, url, token).await {
                Ok((db, conn)) => match digest(&conn).await {
                    Ok(found) if found == expected => Ok((db, conn)),
                    _ => Err("The new database can't be read.".to_string()),
                },
                Err(e) => Err(e),
            },
            Err(e) => Err(e),
        };
        let (result, (db, conn)) = match opened {
            Ok(opened) => (confirm(dir, &plan).map_err(|e| e.to_string()), opened),
            Err(e) => {
                if let Some(forward) = read_plan(dir)? {
                    // Never publish a reverse plan until every old file is aside.
                    carry_out(dir, &forward).map_err(|e| e.to_string())?;
                    if let Err(first) = revert(dir, &forward) {
                        // The reverse plan rename itself may have failed, or a later
                        // file rename did. Recover using the plan actually on disk.
                        match read_plan(dir)? {
                            Some(back) if back.incoming == OLD => {
                                carry_out(dir, &back).and_then(|()| confirm(dir, &back))
                            }
                            Some(_) => revert(dir, &forward),
                            None => Err(first),
                        }.map_err(|e| e.to_string())?;
                    }
                }
                let _ = remove_set(&new);
                (Err(e), open_existing_replica(dir, url, token).await?)
            }
        };
        *slot = Some(DbInner::synced(db, conn, parts));
        result
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};

    /// Steps until the process ends. Only a helper process sets it.
    pub static STEPS_LEFT: AtomicI64 = AtomicI64::new(-1);
    /// Change the next download, as if it wasn't the same.
    pub static SPOILS: AtomicBool = AtomicBool::new(false);

    pub fn step() {
        if STEPS_LEFT.fetch_sub(1, Ordering::Relaxed) == 0 {
            std::process::abort();
        }
    }

    pub fn spoiled<T: Default>(digest: T) -> T {
        match SPOILS.swap(false, Ordering::Relaxed) {
            true => T::default(),
            false => digest,
        }
    }

    thread_local! {
        static FAIL_RENAME: std::cell::Cell<Option<usize>> = const { std::cell::Cell::new(None) };
    }

    pub(super) fn before_rename() -> std::io::Result<()> {
        match FAIL_RENAME.get() {
            Some(0) => {
                FAIL_RENAME.set(None);
                Err(std::io::Error::other("injected rename failure"))
            }
            Some(n) => { FAIL_RENAME.set(Some(n - 1)); Ok(()) }
            None => Ok(()),
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn each_failed_rename_preserves_the_open_replica_and_restart() {
        use super::super::db::tests::{local_database, TempDir};
        let url = "http://127.0.0.1:1";
        let info = r#"{"hash":3278479626,"version":0,"durable_frame_num":0,"generation":1}"#;
        for reject in [false, true] {
            for index in 0.. {
                let dir = TempDir::new();
                let path = dir.0.join(REPLICA_DB);
                let state = local_database(&dir.0).await;
                for (file, value) in [(&path, "original"), (&sidecar(&path, NEW), "download")] {
                    let db = Builder::new_local(file).build().await.unwrap();
                    let conn = db.connect().unwrap();
                    conn.execute("CREATE TABLE item (value TEXT)", ()).await.unwrap();
                    conn.execute("INSERT INTO item VALUES (?)", [value]).await.unwrap();
                    drop((conn, db));
                    std::fs::write(sidecar(file, "-info"), info).unwrap();
                }
                let new = Builder::new_local(sidecar(&path, NEW)).build().await.unwrap();
                let expected = if reject { Default::default() } else { digest(&new.connect().unwrap()).await.unwrap() };
                drop(new);
                let (db, conn) = open_existing_replica(&dir.0, url, "").await.unwrap();
                let mut slot = state.inner.lock().await;
                *slot = Some(DbInner::synced(db, conn, (None, None)));
                FAIL_RENAME.set(Some(index));
                let result = state.install_download(&dir.0, &mut slot, url, "", expected).await;
                let failed = FAIL_RENAME.replace(None).is_none();
                let wanted = if reject || failed { "original" } else { "download" };
                assert_eq!(result.is_err(), reject || failed, "rename {index}: {result:?}");
                let read = |conn: Connection| async move {
                    conn.query("SELECT value FROM item", ()).await.unwrap().next().await.unwrap()
                        .unwrap().get::<String>(0).unwrap()
                };
                assert_eq!(read(slot.as_ref().unwrap().conn.clone()).await, wanted);
                drop(slot.take());
                resume(&dir.0, url, "").await.unwrap();
                let (_db, conn) = open_existing_replica(&dir.0, url, "").await.unwrap();
                assert_eq!(read(conn).await, wanted);
                if !failed { assert!(index >= if reject { 10 } else { 5 }); break; }
            }
        }
    }

    #[test]
    fn a_plan_can_be_carried_out_from_every_point() {
        // The sets have different files, which is what makes it hard to see where it was
        let (old, new) = (["", "-wal", "-client_wal_index"], ["", "-wal", "-info"]);
        for stop in 0..6 {
            let dir = super::super::db::tests::TempDir::new();
            let path = dir.0.join(REPLICA_DB);
            for suffix in old {
                std::fs::write(sidecar(&path, suffix), "old").unwrap();
            }
            for suffix in new {
                std::fs::write(sidecar(&sidecar(&path, NEW), suffix), "new").unwrap();
            }
            let plan = Plan {
                incoming: NEW.into(),
                aside: OLD.into(),
                incoming_files: files_of(&sidecar(&path, NEW)),
                present_files: files_of(&path),
            };
            write_plan(&dir.0, &plan).unwrap();
            let moves = plan
                .present_files
                .iter()
                .map(|s| (sidecar(&path, s), sidecar(&sidecar(&path, OLD), s)))
                .chain(plan.incoming_files.iter().map(|s| {
                    (sidecar(&sidecar(&path, NEW), s), sidecar(&path, s))
                }));
            for (from, to) in moves.take(stop) {
                std::fs::rename(from, to).unwrap();
            }
            let plan = read_plan(&dir.0).unwrap().unwrap();
            carry_out(&dir.0, &plan).unwrap();
            let read = |path: &Path| {
                files_of(path)
                    .into_iter()
                    .map(|s| (s.clone(), std::fs::read_to_string(sidecar(path, &s)).unwrap()))
                    .collect::<Vec<_>>()
            };
            let set = |files: [&str; 3], text: &str| {
                let mut set = Vec::new();
                for suffix in SIDECARS {
                    if files.contains(&suffix) {
                        set.push((suffix.to_string(), text.to_string()));
                    }
                }
                set
            };
            assert_eq!(read(&path), set(new, "new"), "stopped after {stop}");
            revert(&dir.0, &plan).unwrap();
            assert_eq!(read(&path), set(old, "old"), "went back after {stop}");
            assert!(read_plan(&dir.0).unwrap().is_none());
        }
    }
}

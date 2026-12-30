//! Locking the vault by itself. This is not up to a window: the browser
//! extension and Quick Access use the vault while no window is open.

use super::db::DbState;
use super::vault::{query, VaultState};
use libsql::Value;
use std::time::{Duration, Instant, SystemTime};
use tauri::Manager;

const TICK: Duration = Duration::from_secs(5);
/// A tick that comes this late means that the computer was asleep.
const SLEEP_GAP: Duration = Duration::from_secs(60);

pub struct Activity {
    /// The wall clock goes on while the computer sleeps, but can be set back.
    /// The other clock is the opposite.
    last: (SystemTime, Instant),
    /// 0 never locks because of the time
    minutes: u64,
    lock_on_sleep: bool,
}

impl Default for Activity {
    fn default() -> Self {
        Self { last: (SystemTime::now(), Instant::now()), minutes: 15, lock_on_sleep: true }
    }
}

impl Activity {
    fn is_idle(&self, now: (SystemTime, Instant)) -> bool {
        let wall = now.0.duration_since(self.last.0).unwrap_or_default();
        let running = now.1.saturating_duration_since(self.last.1);
        self.minutes > 0 && wall.max(running) >= Duration::from_secs(self.minutes * 60)
    }
}

impl VaultState {
    /// The user did something in Badami, Quick Access or the browser extension.
    /// Too late once the time is over: the vault is about to lock.
    pub fn note_activity(&self) {
        let now = (SystemTime::now(), Instant::now());
        let mut activity = self.activity.lock().unwrap();
        if !activity.is_idle(now) {
            activity.last = now;
        }
    }

    pub(super) fn restart_activity(&self) {
        self.activity.lock().unwrap().last = (SystemTime::now(), Instant::now());
    }

    async fn read_lock_options(&self, db: &DbState) {
        // `lock_on_sleep` is missing until migration 027 ran
        for columns in ["auto_lock_minutes, lock_on_sleep", "auto_lock_minutes, 1"] {
            let sql = format!("SELECT {columns} FROM vault_config WHERE id = 'singleton'");
            if let Ok(rows) = query(db, &sql, vec![]).await {
                if let Some([Value::Integer(minutes), on_sleep]) = rows.first().map(Vec::as_slice) {
                    let mut activity = self.activity.lock().unwrap();
                    activity.minutes = u64::try_from(*minutes).unwrap_or(15);
                    activity.lock_on_sleep = *on_sleep != Value::Integer(0);
                }
                return;
            }
        }
    }

    async fn lock_when_idle(&self, db: &DbState) {
        if !self.can_lock() {
            return;
        }
        // The database can be busy for minutes, and the last known options do
        let _ = tokio::time::timeout(Duration::from_secs(1), self.read_lock_options(db)).await;
        let now = (SystemTime::now(), Instant::now());
        let is_idle = self.activity.lock().unwrap().is_idle(now);
        if is_idle {
            let _ = self.lock().await;
        }
    }
}

/// The computer goes to sleep or its screen gets locked.
fn lock_for_sleep(app: &tauri::AppHandle) {
    let vault = app.state::<VaultState>();
    if !vault.can_lock() || !vault.activity.lock().unwrap().lock_on_sleep {
        return;
    }
    if !vault.try_lock() {
        let app = app.clone();
        tauri::async_runtime::spawn(async move { app.state::<VaultState>().lock().await });
    }
}

/// Watch for idle time, sleep and the screen lock. Call it once, on the main
/// thread.
pub fn start(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    observe_system(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut last_tick = SystemTime::now();
        loop {
            tokio::time::sleep(TICK).await;
            let now = SystemTime::now();
            if now.duration_since(last_tick).unwrap_or_default() > SLEEP_GAP {
                lock_for_sleep(&app);
            }
            last_tick = now;
            app.state::<VaultState>().lock_when_idle(&app.state::<DbState>()).await;
        }
    });
}

/// Call `action` for each notification with this name, for as long as the app runs.
#[cfg(target_os = "macos")]
fn on_notification(
    center: &objc2_foundation::NSNotificationCenter,
    name: &objc2_foundation::NSString,
    action: impl Fn() + Send + Sync + 'static,
) {
    use objc2_foundation::NSNotification;
    let block = block2::RcBlock::new(move |_: std::ptr::NonNull<NSNotification>| action());
    // SAFETY: the action may run on any thread
    let observer = unsafe {
        center.addObserverForName_object_queue_usingBlock(Some(name), None, None, &block)
    };
    std::mem::forget(observer);
}

#[cfg(target_os = "macos")]
fn observe_system(app: &tauri::AppHandle) {
    use objc2_app_kit::{
        NSWorkspace, NSWorkspaceSessionDidResignActiveNotification,
        NSWorkspaceWillSleepNotification,
    };
    use objc2_foundation::{NSDistributedNotificationCenter, NSNotificationCenter, NSString};

    let observe = |center: &NSNotificationCenter, name: &NSString| {
        let app = app.clone();
        on_notification(center, name, move || lock_for_sleep(&app));
    };
    let workspace = NSWorkspace::sharedWorkspace().notificationCenter();
    // SAFETY: constants of AppKit
    observe(&workspace, unsafe { NSWorkspaceWillSleepNotification });
    // Another user takes over the screen
    observe(&workspace, unsafe { NSWorkspaceSessionDidResignActiveNotification });
    let system = NSDistributedNotificationCenter::defaultCenter();
    observe(&system, &NSString::from_str("com.apple.screenIsLocked"));
}

// ─── Tauri commands ─────────────────────────────────────────────────

#[tauri::command]
pub fn vault_activity(state: tauri::State<'_, VaultState>) {
    state.note_activity();
}

#[tauri::command]
pub async fn vault_set_options(
    auto_lock_minutes: u32,
    lock_on_sleep: bool,
    db: tauri::State<'_, DbState>,
    state: tauri::State<'_, VaultState>,
) -> Result<(), String> {
    state.refuse_pending(&db).await?;
    let statement = (
        "UPDATE vault_config SET auto_lock_minutes = ?, lock_on_sleep = ? WHERE id = 'singleton'"
            .to_string(),
        vec![Value::Integer(auto_lock_minutes.into()), Value::Integer(lock_on_sleep.into())],
    );
    db.run_transaction(vec![statement]).await?;
    state.read_lock_options(&db).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn vault_hears_system_notifications() {
        use objc2_foundation::{NSDistributedNotificationCenter, NSNotificationCenter, NSString};
        use std::sync::atomic::{AtomicUsize, Ordering};
        static CALLS: AtomicUsize = AtomicUsize::new(0);
        let name = NSString::from_str("com.khalid.badami.test-notification");
        let center = NSNotificationCenter::defaultCenter();
        on_notification(&center, &name, || {
            CALLS.fetch_add(1, Ordering::Relaxed);
        });
        // Registering is all that can be tried: posting would reach other apps
        on_notification(&NSDistributedNotificationCenter::defaultCenter(), &name, || {});
        // SAFETY: no object is passed
        unsafe { center.postNotificationName_object(&name, None) };
        assert_eq!(CALLS.load(Ordering::Relaxed), 1);
    }

    #[test]
    fn vault_idle_time_counts_sleep_and_clock_changes() {
        let (wall, running) = (SystemTime::now(), Instant::now());
        let activity = Activity { last: (wall, running), minutes: 15, lock_on_sleep: true };
        let after = |wall_minutes: u64, running_minutes: u64| {
            let minutes = |count: u64| Duration::from_secs(count * 60);
            activity.is_idle((wall + minutes(wall_minutes), running + minutes(running_minutes)))
        };
        assert!(!after(14, 14));
        assert!(after(15, 15));
        assert!(after(60, 1), "asleep");
        // The clock was set back
        assert!(activity.is_idle((wall - Duration::from_secs(3600), running + Duration::from_secs(960))));
        let never = Activity { minutes: 0, ..activity };
        assert!(!never.is_idle((wall + Duration::from_secs(999_999), running)));
    }
}

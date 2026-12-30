//! Opening the vault with Touch ID.
//!
//! The vault key is encrypted with a random key. That one is in the keychain,
//! the encrypted key in this device's settings, and Badami reads them only after
//! the system confirmed a fingerprint. The app isn't signed, so the keychain
//! can't demand the fingerprint itself: this stops people at the computer, not
//! other software that runs under the same account.

use super::db::DbState;
use super::vault::{
    decrypt_bytes, encrypt_bytes, random_key, Key, SecretKey, VaultState, VaultStatus,
    VAULT_LOCKED, WRONG_PASSWORD,
};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

// Error codes that the UI matches on
pub const CANCELLED: &str = "CANCELLED";
/// Turned off, because the master password or the enrolled fingers changed
pub const TOUCH_ID_OFF: &str = "TOUCH_ID_OFF";

const SETTING: &str = "vault_touch_id";

/// The fingerprint sensor, and the keychain entry that belongs to it.
pub trait Biometrics: Send + Sync {
    fn is_supported(&self) -> bool;
    /// Changes when fingers are added or removed. `None` when there are none, or
    /// the sensor can't be used right now.
    fn enrolled(&self) -> Option<Vec<u8>>;
    /// Ask for a finger, and return `enrolled` of that moment. Blocks.
    fn confirm(&self, reason: &str) -> Result<Vec<u8>, String>;
    fn load_key(&self) -> Result<Option<SecretKey>, String>;
    fn save_key(&self, key: &Key) -> Result<(), String>;
    fn delete_key(&self) -> Result<(), String>;
}

#[derive(Serialize, Deserialize)]
struct Stored {
    /// The vault key, encrypted with the key in the keychain
    data: Vec<u8>,
    iv: Vec<u8>,
    /// Of the master password that the vault key comes from
    salt: Vec<u8>,
    fingers: Vec<u8>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct BiometricStatus {
    pub supported: bool,
    /// A finger is enrolled and the sensor can be used now
    pub available: bool,
    pub enabled: bool,
}

impl VaultState {
    async fn stored_biometrics(&self, db: &DbState) -> Result<Option<Stored>, String> {
        let stored = db.device_setting(SETTING).await?;
        Ok(stored.and_then(|json| serde_json::from_str(&json).ok()))
    }

    /// The stored key, if the master password it belongs to is still the same.
    async fn valid_biometrics(&self, db: &DbState) -> Result<Option<Stored>, String> {
        let Some(stored) = self.stored_biometrics(db).await? else { return Ok(None) };
        if self.password_salt(db).await?.as_ref() == Some(&stored.salt) {
            return Ok(Some(stored));
        }
        self.forget_biometrics(db).await;
        Ok(None)
    }

    pub async fn biometric_status(&self, db: &DbState) -> Result<BiometricStatus, String> {
        let supported = self.biometrics.is_supported();
        if !supported {
            return Ok(BiometricStatus { supported, available: false, enabled: false });
        }
        let fingers = self.biometrics.enrolled();
        let mut enabled = false;
        if let Some(stored) = self.valid_biometrics(db).await? {
            enabled = fingers.as_ref().is_none_or(|fingers| *fingers == stored.fingers);
            if !enabled {
                self.forget_biometrics(db).await;
            }
        }
        Ok(BiometricStatus { supported, available: fingers.is_some(), enabled })
    }

    async fn confirm(&self, reason: &str) -> Result<Vec<u8>, String> {
        let (biometrics, reason) = (self.biometrics.clone(), reason.to_string());
        tokio::task::spawn_blocking(move || biometrics.confirm(&reason))
            .await
            .map_err(|e| e.to_string())?
    }

    pub(super) async fn biometric_enable(&self, db: &DbState) -> Result<(), String> {
        self.open_keys()?;
        if !self.can_lock() {
            return Err("Set a master password first.".to_string());
        }
        let fingers = self.confirm("turn on Touch ID for your vault").await?;
        let _guard = self.writes.lock().await;
        let key = self.get_key().map_err(|_| VAULT_LOCKED)?;
        let salt = self.password_salt(db).await?.ok_or("Set a master password first.")?;
        let wrap_key = random_key();
        self.biometrics.save_key(&wrap_key)?;
        let (data, iv) = encrypt_bytes(key.as_slice(), &wrap_key, b"")?;
        let stored = serde_json::json!(Stored { data, iv, salt, fingers }).to_string();
        db.set_device_setting(SETTING, Some(&stored)).await
    }

    /// Never fails: one of the two parts is enough to make the other worthless.
    pub(super) async fn forget_biometrics(&self, db: &DbState) {
        match db.device_setting(SETTING).await {
            Ok(None) => return,
            Ok(Some(_)) => {}
            Err(e) => eprintln!("[vault] couldn't read the Touch ID setting: {e}"),
        }
        if let Err(e) = db.set_device_setting(SETTING, None).await {
            eprintln!("[vault] couldn't remove the Touch ID setting: {e}");
        }
        if let Err(e) = self.biometrics.delete_key() {
            eprintln!("[vault] couldn't remove the Touch ID key: {e}");
        }
    }

    pub async fn biometric_unlock(
        &self,
        db: &DbState,
        reason: &str,
    ) -> Result<VaultStatus, String> {
        self.ensure_open(db).await?;
        if self.valid_biometrics(db).await?.is_none() {
            return Err(TOUCH_ID_OFF.to_string());
        }
        let fingers = self.confirm(reason).await?;
        // Read again: the prompt can stay open for a long time
        let stored = self.valid_biometrics(db).await?.ok_or(TOUCH_ID_OFF)?;
        if stored.fingers != fingers {
            self.forget_biometrics(db).await;
            return Err(TOUCH_ID_OFF.to_string());
        }
        let wrap_key = self.biometrics.load_key()?;
        let key = wrap_key
            .and_then(|wrap_key| decrypt_bytes(&stored.data, &stored.iv, &wrap_key, b""))
            .and_then(|key| Some(Zeroizing::new(Key::try_from(key.as_slice()).ok()?)));
        let result = match key {
            Some(key) => self.unlock_with_key(db, key, &stored.salt).await,
            None => Err(WRONG_PASSWORD.to_string()),
        };
        match result {
            Err(e) if e == WRONG_PASSWORD => {
                self.forget_biometrics(db).await;
                Err(TOUCH_ID_OFF.to_string())
            }
            Ok(status) => {
                self.notify();
                Ok(status)
            }
            Err(e) => Err(e),
        }
    }
}

// ─── The sensor of a Mac ────────────────────────────────────────────

pub struct SystemBiometrics;

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::Bool;
    use objc2_foundation::{NSError, NSString};
    use objc2_local_authentication::{LAContext, LAError, LAPolicy};

    const POLICY: LAPolicy = LAPolicy::DeviceOwnerAuthenticationWithBiometrics;

    /// A context that can ask for a finger, and the state of the enrolled ones.
    fn context() -> Option<(Retained<LAContext>, Vec<u8>)> {
        // SAFETY: a new context has no requirements on its thread
        let context = unsafe { LAContext::new() };
        unsafe { context.canEvaluatePolicy_error(POLICY) }.ok()?;
        let fingers = fingers(&context)?;
        Some((context, fingers))
    }

    // Its replacement needs macOS 15
    #[allow(deprecated)]
    fn fingers(context: &LAContext) -> Option<Vec<u8>> {
        // SAFETY: only reads a property
        unsafe { context.evaluatedPolicyDomainState() }.map(|state| state.to_vec())
    }

    fn explain(error: *mut NSError) -> String {
        // SAFETY: the system passes a valid error or null, for the time of the call
        let code = unsafe { error.as_ref() }.map(|error| LAError(error.code()));
        match code {
            Some(
                LAError::UserCancel
                | LAError::SystemCancel
                | LAError::AppCancel
                | LAError::UserFallback,
            ) => CANCELLED,
            Some(LAError::BiometryLockout) => {
                "Touch ID is blocked after too many tries. Use your master password."
            }
            Some(LAError::AuthenticationFailed) => {
                "Your fingerprint wasn't recognized. Use your master password."
            }
            _ => "Touch ID can't be used right now. Use your master password.",
        }
        .to_string()
    }

    impl SystemBiometrics {
        fn entry() -> Result<keyring::Entry, String> {
            crate::commands::credential::keychain_entry("Badami", "vault-touch-id-key")
                .map_err(|e| format!("Couldn't open the system keychain: {e}"))
        }
    }

    impl Biometrics for SystemBiometrics {
        fn is_supported(&self) -> bool {
            true
        }

        fn enrolled(&self) -> Option<Vec<u8>> {
            context().map(|(_, fingers)| fingers)
        }

        fn confirm(&self, reason: &str) -> Result<Vec<u8>, String> {
            let (context, _) = context().ok_or_else(|| explain(std::ptr::null_mut()))?;
            let (sender, receiver) = std::sync::mpsc::channel();
            let reply = RcBlock::new(move |success: Bool, error: *mut NSError| {
                let result = if success.as_bool() { Ok(()) } else { Err(explain(error)) };
                let _ = sender.send(result);
            });
            // SAFETY: the reply runs on a queue of the system, and what it uses
            // may move between threads
            unsafe {
                // Hides "Enter password", which would ask for the password of the Mac
                context.setLocalizedFallbackTitle(Some(&NSString::from_str("")));
                context.evaluatePolicy_localizedReason_reply(
                    POLICY,
                    &NSString::from_str(reason),
                    &reply,
                );
            }
            receiver.recv().map_err(|_| CANCELLED.to_string())??;
            fingers(&context).ok_or_else(|| explain(std::ptr::null_mut()))
        }

        fn load_key(&self) -> Result<Option<SecretKey>, String> {
            match Self::entry()?.get_secret().map(Zeroizing::new) {
                Ok(secret) => Ok(Key::try_from(secret.as_slice()).ok().map(Zeroizing::new)),
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(e) => Err(format!("Couldn't read the Touch ID key from the keychain: {e}")),
            }
        }

        fn save_key(&self, key: &Key) -> Result<(), String> {
            Self::entry()?
                .set_secret(key)
                .map_err(|e| format!("Couldn't save the Touch ID key in the keychain: {e}"))
        }

        fn delete_key(&self) -> Result<(), String> {
            match Self::entry()?.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(e) => Err(e.to_string()),
            }
        }
    }
}

#[cfg(not(target_os = "macos"))]
impl Biometrics for SystemBiometrics {
    fn is_supported(&self) -> bool {
        false
    }

    fn enrolled(&self) -> Option<Vec<u8>> {
        None
    }

    fn confirm(&self, _reason: &str) -> Result<Vec<u8>, String> {
        Err("Badami can't use a fingerprint on this computer.".to_string())
    }

    fn load_key(&self) -> Result<Option<SecretKey>, String> {
        Ok(None)
    }

    fn save_key(&self, _key: &Key) -> Result<(), String> {
        Err("Badami can't use a fingerprint on this computer.".to_string())
    }

    fn delete_key(&self) -> Result<(), String> {
        Ok(())
    }
}

// ─── Tauri commands ─────────────────────────────────────────────────

#[tauri::command]
pub async fn vault_biometric_status(
    db: tauri::State<'_, DbState>,
    state: tauri::State<'_, VaultState>,
) -> Result<BiometricStatus, String> {
    state.biometric_status(&db).await
}

/// Asks for a finger once. Needs the open vault.
#[tauri::command]
pub async fn vault_biometric_enable(
    db: tauri::State<'_, DbState>,
    state: tauri::State<'_, VaultState>,
) -> Result<(), String> {
    state.biometric_enable(&db).await
}

#[tauri::command]
pub async fn vault_biometric_disable(
    db: tauri::State<'_, DbState>,
    state: tauri::State<'_, VaultState>,
) -> Result<(), String> {
    state.forget_biometrics(&db).await;
    Ok(())
}

#[tauri::command]
pub async fn vault_biometric_unlock(
    db: tauri::State<'_, DbState>,
    state: tauri::State<'_, VaultState>,
) -> Result<VaultStatus, String> {
    state.biometric_unlock(&db, "open your vault").await
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    /// Prints what this Mac has. Shows no prompt and reads no keychain entry:
    /// `cargo test --lib vault_reads_the_real_sensor -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn vault_reads_the_real_sensor() {
        let fingers = SystemBiometrics.enrolled();
        println!("enrolled state: {:?} bytes", fingers.as_ref().map(Vec::len));
        assert_eq!(fingers, SystemBiometrics.enrolled());
    }
}

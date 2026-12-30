import { useCredentialStore } from "@/stores/credentialStore";
import { errorText } from "@/lib/errors";

export function useVault() {
  const vaultStatus = useCredentialStore((s) => s.vaultStatus);
  const vaultConfig = useCredentialStore((s) => s.vaultConfig);
  const format = useCredentialStore((s) => s.format);
  const upgradeAvailable = useCredentialStore((s) => s.upgradeAvailable);
  const pending = useCredentialStore((s) => !!s.pendingChange);
  const touchIdReady = useCredentialStore((s) => s.biometric.enabled && s.biometric.available);
  return {
    vaultStatus,
    vaultConfig,
    touchIdReady,
    /** Items can be read */
    isOpen: vaultStatus === "unlocked" && !pending,
    /** A master password is set, but the names are still readable as in older versions */
    canUpgrade:
      upgradeAvailable &&
      vaultConfig?.has_master_password === 1 &&
      format === 1 &&
      !pending &&
      vaultStatus === "unlocked",
    /** Format 2 is offered, or already there */
    hasNewFormat: upgradeAvailable || format === 2,
    hasMasterPassword: vaultConfig?.has_master_password === 1,
  };
}

/** Text for a failed unlock or master password change. */
export function vaultErrorText(err: unknown): string {
  const text = errorText(err);
  if (text === "WRONG_PASSWORD") return "Wrong password. Try again.";
  if (text === "VAULT_UPGRADE_OFF") return "This version of Badami can't do that with an encrypted vault yet.";
  if (text === "TOUCH_ID_OFF") {
    return "Touch ID was turned off, because the master password or the fingerprints changed. Use the password.";
  }
  return text;
}

import { useEffect } from "react";
import { useVault } from "@/hooks/useVault";
import { useCredentialStore } from "@/stores/credentialStore";

const ACTIVITY_EVENTS = ["mousedown", "keydown", "wheel", "scroll", "touchstart"];

/** Locks the vault after the idle time from the settings. Mount once, in the main window. */
export function useVaultAutoLock() {
  const { vaultStatus, vaultConfig, hasMasterPassword } = useVault();
  const enabled = hasMasterPassword && vaultStatus === "unlocked";
  const idleMs = (vaultConfig?.auto_lock_minutes ?? 15) * 60_000;

  useEffect(() => {
    if (!enabled) return;
    let lastActivity = Date.now();
    // Compare times instead of using one timeout: timers stop while the computer sleeps.
    const lockWhenIdle = () => {
      if (Date.now() - lastActivity < idleMs) return false;
      useCredentialStore.getState().lockVault();
      return true;
    };
    const onActivity = () => {
      if (!lockWhenIdle()) lastActivity = Date.now();
    };
    const options = { capture: true, passive: true };
    for (const event of ACTIVITY_EVENTS) window.addEventListener(event, onActivity, options);
    const timer = setInterval(lockWhenIdle, 10_000);
    return () => {
      for (const event of ACTIVITY_EVENTS) window.removeEventListener(event, onActivity, options);
      clearInterval(timer);
    };
  }, [enabled, idleMs]);
}

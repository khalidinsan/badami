import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useVault } from "@/hooks/useVault";

const ACTIVITY_EVENTS = ["mousedown", "keydown", "wheel", "scroll", "touchstart"];
const REPORT_EVERY_MS = 20_000;

/** Tells the backend that the user is here. It locks the vault after the time from the settings. */
export function useVaultAutoLock() {
  const { vaultStatus, hasMasterPassword } = useVault();
  const enabled = hasMasterPassword && vaultStatus === "unlocked";

  useEffect(() => {
    if (!enabled) return;
    let reportedAt = 0;
    const onActivity = () => {
      if (Date.now() - reportedAt < REPORT_EVERY_MS) return;
      reportedAt = Date.now();
      invoke("vault_activity").catch((err) => console.error("Couldn't keep the vault open", err));
    };
    const options = { capture: true, passive: true };
    for (const event of ACTIVITY_EVENTS) window.addEventListener(event, onActivity, options);
    return () => {
      for (const event of ACTIVITY_EVENTS) window.removeEventListener(event, onActivity, options);
    };
  }, [enabled]);
}

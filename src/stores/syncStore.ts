import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { SyncInfo, SyncStatusReport } from "@/db/client";
import { flushAllAutosaves } from "@/lib/autosave";
import { emitDataChanged } from "@/lib/dataEvents";
import { errorText } from "@/lib/errors";
import { useSettingsStore } from "@/stores/settingsStore";

export type SyncStatus = SyncStatusReport["status"];

/** Mirrors the sync state in Rust, which is the source of truth. */
export const useSyncStore = create<SyncInfo>(() => ({
  enabled: false,
  read_only: false,
  url: "",
  interval_minutes: 5,
  sync_db_size: 0,
  status: "disabled",
  last_synced_at: null,
  duration_ms: null,
  error: null,
  changed: false,
}));

export async function refreshSyncInfo() {
  useSyncStore.setState(await invoke<SyncInfo>("db_get_sync_status"));
}

let watching: Promise<unknown> | undefined;

/** Follow the sync state. Call before the database opens, so no event is missed. */
export function watchSync() {
  watching ??= listen<SyncStatusReport>("sync-status-changed", async ({ payload }) => {
    useSyncStore.setState(payload);
    if (payload.status === "syncing") return;
    try {
      await refreshSyncInfo();
      if (payload.changed) await useSettingsStore.getState().loadSettings();
    } catch (err) {
      console.error("Couldn't refresh after a sync:", err);
    }
    // One window tells all of them
    if (payload.changed && getCurrentWindow().label === "main") emitDataChanged("all");
  }).catch((err) => {
    watching = undefined;
    console.error("Couldn't follow the sync status:", err);
  });
  return watching;
}

/** Sync now, or reach for the server again. False when it failed, which shows up in the store. */
export async function syncNow(): Promise<boolean> {
  try {
    await invoke("db_sync");
    return true;
  } catch (err) {
    useSyncStore.setState({ status: "error", error: errorText(err) });
    await refreshSyncInfo().catch(() => {});
    return false;
  }
}

/** Edits that are still waiting belong in the database that is active now. */
async function saveEverything() {
  if (!(await flushAllAutosaves())) {
    throw new Error("Some edits are not saved yet. Save or discard them, then try again.");
  }
}

/** Without a token, the one in the keychain is used. */
export async function enableSync(url: string, token: string | null) {
  await saveEverything();
  await invoke("db_enable_sync", {
    url,
    token,
    syncIntervalMinutes: useSyncStore.getState().interval_minutes,
  });
  await refreshSyncInfo();
}

export async function disableSync(skipLastSync: boolean) {
  await saveEverything();
  await invoke("db_disable_sync", { skipLastSync });
  await refreshSyncInfo();
}

export async function setSyncInterval(minutes: number) {
  const previous = useSyncStore.getState().interval_minutes;
  useSyncStore.setState({ interval_minutes: minutes });
  try {
    await invoke("db_set_sync_interval", { minutes });
  } catch (err) {
    useSyncStore.setState({ interval_minutes: previous });
    throw err;
  }
}

/** What went wrong and what to do, in plain words. */
export function describeSyncError(error: string): { title: string; hint: string } {
  if (/didn't keep the access token/i.test(error)) {
    return {
      title: "This computer can't store the access token",
      hint: "Sync needs a system keychain that Badami supports. Nothing was changed.",
    };
  }
  if (/token is missing/i.test(error)) {
    return {
      title: "The access token is missing from the keychain",
      hint: "Turn sync off, then on again with a token from the Turso dashboard. Your data stays on this device.",
    };
  }
  if (/keychain/i.test(error)) {
    return {
      title: "Badami can't use the system keychain",
      hint: "The keychain is locked or access was denied. Your access token is not the problem. Try again, and allow access when your computer asks.",
    };
  }
  if (/unauthorized|\b401\b|\b403\b|forbidden|jwt/i.test(error)) {
    return {
      title: "The server did not accept the access token",
      hint: "It may have expired. Create a new one in the Turso dashboard, then set up sync with it.",
    };
  }
  if (/connect|dispatch error|dns error|timed out|can't be reached|connection/i.test(error)) {
    return {
      title: "Can't reach the sync server",
      hint: "Check your internet connection. Badami keeps trying in the background.",
    };
  }
  return { title: "Sync didn't work", hint: error };
}

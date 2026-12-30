import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openSettings } from "@/components/settings/openSettings";
import type { SyncInfo, SyncStatusReport } from "@/db/client";
import { flushAllAutosaves } from "@/lib/autosave";
import { emitDataChanged } from "@/lib/dataEvents";
import { errorText } from "@/lib/errors";
import { useActivityStore } from "@/stores/activityStore";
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

// ─── The Island ─────────────────────────────────────────────────────
// It shows what the user started, a missing database that is downloaded, and
// problems. Ordinary syncs in the background stay out of it.

const ACTIVITY = "sync";
const DOWNLOADING = "Downloading your synced data";
const showSync = () => openSettings("sync");

/** Actions of the user that run now. They report their own result. */
let userActions = 0;
/** Told once, because every sync in the background fails the same way */
let reportedError: string | null = null;
let downloadTimer: number | undefined;

async function asUserAction<T>(run: () => Promise<T>): Promise<T> {
  clearTimeout(downloadTimer);
  userActions++;
  try {
    return await run();
  } finally {
    userActions--;
  }
}

function reportProblem(error: string, action: { label: string; run: () => void }) {
  reportedError = error;
  const { title, hint } = describeSyncError(error);
  useActivityStore.getState().failActivity(ACTIVITY, { title, detail: hint, action, onOpen: showSync });
}

function reportBackgroundSync({ status, error }: SyncStatusReport, wasReadOnly: boolean) {
  clearTimeout(downloadTimer);
  if (userActions > 0) return;
  const island = useActivityStore.getState();
  if (status === "syncing") {
    if (!wasReadOnly) return;
    // Without a connection each try ends at once, and is not worth showing
    downloadTimer = window.setTimeout(
      () =>
        island.startActivity({
          id: ACTIVITY,
          title: DOWNLOADING,
          detail: "Changes are off until it is here",
          slowAfterMs: 30_000,
          onOpen: showSync,
        }),
      1500,
    );
    return;
  }

  const problem = status === "error" && error ? errorText(error) : null;
  if (problem && problem !== reportedError) {
    reportProblem(problem, { label: "Show", run: showSync });
    return;
  }
  const shown = island.activities.find((a) => a.id === ACTIVITY)?.state;
  if (status === "synced") {
    reportedError = null;
    if (wasReadOnly) {
      island.finishActivity(ACTIVITY, {
        title: "Your synced data is here",
        detail: "You can make changes again",
      });
    } else if (shown === "failed") {
      island.dismissActivity(ACTIVITY);
    }
  } else if (shown === "working" || shown === "slow") {
    // The download ended without a result worth telling again
    island.dismissActivity(ACTIVITY);
  }
}

let watching: Promise<unknown> | undefined;

/** Follow the sync state. Call before the database opens, so no event is missed. */
export function watchSync() {
  watching ??= listen<SyncStatusReport>("sync-status-changed", async ({ payload }) => {
    reportBackgroundSync(payload, useSyncStore.getState().read_only);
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
export function syncNow(): Promise<boolean> {
  return asUserAction(async () => {
    const island = useActivityStore.getState();
    island.startActivity({
      id: ACTIVITY,
      title: useSyncStore.getState().read_only ? DOWNLOADING : "Syncing",
      detail: "Getting the latest from your other devices",
      slowAfterMs: 10_000,
      onOpen: showSync,
    });
    try {
      await invoke("db_sync");
      reportedError = null;
      island.finishActivity(ACTIVITY, { title: "Synced", detail: "This device is up to date" });
      return true;
    } catch (err) {
      reportProblem(errorText(err), { label: "Try again", run: () => void syncNow() });
      useSyncStore.setState({ status: "error", error: errorText(err) });
      await refreshSyncInfo().catch(() => {});
      return false;
    }
  });
}

/** Edits that are still waiting belong in the database that is active now. */
async function saveEverything() {
  if (!(await flushAllAutosaves())) {
    throw new Error("Some edits are not saved yet. Save or discard them, then try again.");
  }
}

/** Without a token, the one in the keychain is used. */
export function enableSync(url: string, token: string | null): Promise<void> {
  return asUserAction(async () => {
    const island = useActivityStore.getState();
    island.startActivity({
      id: ACTIVITY,
      title: "Turning on sync",
      detail: "Uploading your data, then downloading the synced copy",
      slowAfterMs: 30_000,
      slowDetail: "Still copying your data. This can take a few minutes.",
      onOpen: showSync,
    });
    try {
      await saveEverything();
      await invoke("db_enable_sync", {
        url,
        token,
        syncIntervalMinutes: useSyncStore.getState().interval_minutes,
      });
      await refreshSyncInfo();
      reportedError = null;
      island.finishActivity(ACTIVITY, {
        title: "Sync is on",
        detail: "Your data is in your Turso database",
      });
    } catch (err) {
      reportProblem(errorText(err), { label: "Show", run: showSync });
      throw err;
    }
  });
}

/** Go on with the same database and a new token. Nothing changes when the server refuses it. */
export function changeSyncToken(token: string): Promise<void> {
  return asUserAction(async () => {
    try {
      await invoke("db_change_sync_token", { token });
      reportedError = null;
      useActivityStore.getState().finishActivity(ACTIVITY, {
        title: "Sync works again",
        detail: "Badami uses the new access token",
      });
    } finally {
      await refreshSyncInfo().catch(() => {});
    }
  });
}

/** `disableSync` rejects with a text that starts like this when `skipLastSync` can help. */
export const LAST_SYNC_FAILED = "The last sync failed";

export function disableSync(skipLastSync: boolean): Promise<void> {
  return asUserAction(async () => {
    const island = useActivityStore.getState();
    const wasReadOnly = useSyncStore.getState().read_only;
    island.startActivity({
      id: ACTIVITY,
      title: "Turning off sync",
      detail: wasReadOnly ? "Going back to the local copy" : "Copying your data to this device",
      slowAfterMs: 10_000,
      onOpen: showSync,
    });
    try {
      await saveEverything();
      await invoke("db_disable_sync", { skipLastSync });
      await refreshSyncInfo();
      reportedError = null;
      island.finishActivity(ACTIVITY, {
        title: "Sync is off",
        detail: wasReadOnly ? "You use the local copy now" : "Your data is on this device",
      });
    } catch (err) {
      const text = errorText(err);
      if (text.startsWith(LAST_SYNC_FAILED)) {
        // The user is asked how to go on
        island.dismissActivity(ACTIVITY);
      } else {
        island.failActivity(ACTIVITY, {
          title: "Sync is still on",
          detail: text,
          action: { label: "Show", run: showSync },
          onOpen: showSync,
        });
      }
      throw err;
    }
  });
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

interface SyncProblem {
  title: string;
  /** Why, and what to do, for a place without buttons */
  hint: string;
  /** The same in two parts, for beside a button */
  reason: string;
  next: string;
  /** The button that helps */
  fix: "token" | "retry";
}

/** What went wrong and what to do, in plain words. */
export function describeSyncError(error: string): SyncProblem {
  const problem = (title: string, reason: string, next: string, fix: SyncProblem["fix"] = "retry", hint = `${reason} ${next}`.trim()): SyncProblem =>
    ({ title, reason, next, fix, hint });

  if (/didn't keep the access token/i.test(error)) {
    return problem(
      "This computer can't store the access token",
      "Sync needs a system keychain that Badami supports.",
      "Nothing was changed.",
    );
  }
  if (/token is missing/i.test(error)) {
    return problem(
      "The access token is missing from the keychain",
      "Sync needs one for this database.",
      "Create one in the Turso dashboard. Your data stays as it is.",
      "token",
      "Create one in the Turso dashboard, then use Change token in Settings, Cloud sync. Your data stays as it is.",
    );
  }
  if (/keychain/i.test(error)) {
    return problem(
      "Badami can't use the system keychain",
      "The keychain is locked or access was denied.",
      "Your access token is not the problem. Try again, and allow access when your computer asks.",
    );
  }
  if (/unauthorized|\b401\b|\b403\b|forbidden|jwt/i.test(error)) {
    return problem(
      "The server did not accept the access token",
      "It may have expired or been revoked.",
      "Create a new one in the Turso dashboard. Your data stays as it is.",
      "token",
      "It may have expired or been revoked. Create a new one for this database in the Turso dashboard, then use Change token in Settings, Cloud sync.",
    );
  }
  if (/connect|dispatch error|dns error|timed out|can't be reached|connection/i.test(error)) {
    return problem(
      "Can't reach the sync server",
      "Check your internet connection.",
      "Badami keeps trying in the background.",
    );
  }
  return problem("Sync didn't work", error, "");
}

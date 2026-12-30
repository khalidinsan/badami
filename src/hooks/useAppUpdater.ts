import { invoke } from "@tauri-apps/api/core";
import { check, type DownloadEvent, type Update } from "@tauri-apps/plugin-updater";
import { toast } from "sonner";
import { create } from "zustand";
import { openSettings } from "@/components/settings/openSettings";
import { errorText } from "@/lib/errors";
import { detectClientPlatform } from "@/lib/platform";
import { prepareToQuit } from "@/lib/quit";
import { useActivityStore } from "@/stores/activityStore";

export type UpdaterStatus =
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "installing"
  | "ready"
  | "error";

interface UpdaterState {
  status: UpdaterStatus;
  /** The newer version, once one was found */
  version: string | null;
  notes: string | null;
  /** 0–100 while downloading, null when the size is unknown */
  progress: number | null;
  error: string | null;
  checkForUpdates: (options?: { silent?: boolean }) => Promise<void>;
  /** Download the update. It is not used before a restart. */
  download: () => Promise<void>;
  restart: () => Promise<void>;
}

// On Windows the installer ends the app right away, so it has to wait until
// the user restarts. Elsewhere installing only replaces the files on disk.
const installsOnRestart = detectClientPlatform() === "windows";

const ACTIVITY = "update";
const showUpdates = () => openSettings("updates");

let update: Update | null = null;

function describeError(err: unknown): string {
  const text = errorText(err);
  if (/valid release json|404|not found/i.test(text)) {
    return "No published update was found. Try again later.";
  }
  if (/signature/i.test(text)) {
    return "The update could not be verified, so it was not installed.";
  }
  if (/sending request|network|connect|dns|timed? ?out|offline/i.test(text)) {
    return "Couldn't reach GitHub. Check your internet connection and try again.";
  }
  if (/permission|denied|read-only/i.test(text)) {
    return "Badami isn't allowed to replace itself. Move it to the Applications folder and try again.";
  }
  return text;
}

/** Shared by Settings, About, and the update notice, so progress survives leaving a page. */
export const useAppUpdater = create<UpdaterState>((set, get) => ({
  status: "idle",
  version: null,
  notes: null,
  progress: null,
  error: null,

  checkForUpdates: async ({ silent = false } = {}) => {
    if (["checking", "downloading", "installing", "ready"].includes(get().status)) return;
    set({ status: "checking", version: null, error: null });
    try {
      update = await check();
      set({
        status: update ? "available" : "up-to-date",
        version: update?.version ?? null,
        notes: update?.body ?? null,
      });
      if (update && silent) {
        toast.info(`Badami ${update.version} is available`, {
          duration: 10_000,
          action: { label: "View", onClick: showUpdates },
        });
      }
    } catch (err) {
      console.error("Update check failed", err);
      set(silent ? { status: "idle" } : { status: "error", error: describeError(err) });
    }
  },

  download: async () => {
    if (!update || !["available", "error"].includes(get().status)) return;
    set({ status: "downloading", progress: null, error: null });
    const { version } = update;
    const island = useActivityStore.getState();
    island.startActivity({
      id: ACTIVITY,
      title: `Downloading Badami ${version}`,
      detail: "You can keep working",
      slowAfterMs: 30_000,
      onOpen: showUpdates,
    });
    let total = 0;
    let received = 0;
    const onEvent = (event: DownloadEvent) => {
      if (event.event === "Started") {
        total = event.data.contentLength ?? 0;
      } else if (event.event === "Progress") {
        received += event.data.chunkLength;
        if (total === 0) return;
        const progress = Math.min(100, Math.round((received / total) * 100));
        if (progress === get().progress) return;
        set({ progress });
        island.updateActivity(ACTIVITY, { progress: progress / 100, detail: `${progress}%` });
      } else if (!installsOnRestart) {
        set({ status: "installing" });
        island.updateActivity(ACTIVITY, {
          title: `Installing Badami ${version}`,
          detail: undefined,
          progress: undefined,
        });
      }
    };
    try {
      if (installsOnRestart) await update.download(onEvent);
      else await update.downloadAndInstall(onEvent);
      set({ status: "ready" });
      island.finishActivity(ACTIVITY, {
        title: `Badami ${version} is ready`,
        detail: "Restart when it suits you",
        action: { label: "Restart now", run: () => void get().restart() },
        onOpen: showUpdates,
      });
    } catch (err) {
      console.error("Update failed", err);
      const error = describeError(err);
      set({ status: "error", error });
      island.failActivity(ACTIVITY, {
        title: "The update didn't work",
        detail: error,
        action: { label: "Try again", run: () => void get().download() },
        onOpen: showUpdates,
      });
    }
  },

  restart: async () => {
    if (!update || get().status !== "ready") return;
    set({ status: "installing" });
    try {
      if (!(await prepareToQuit())) {
        set({ status: "ready" });
        return;
      }
      if (installsOnRestart) await update.install();
      await invoke("confirm_quit", { restart: true });
    } catch (err) {
      console.error("Restart failed", err);
      set({ status: "ready" });
      toast.error("Couldn't restart Badami", { description: describeError(err) });
    }
  },
}));

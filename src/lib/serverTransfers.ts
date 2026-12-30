import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createTransferEntry } from "@/db/queries/servers";
import { baseName, cancelRemoteTask, isFileConflict, isFileExists, runRemoteTask } from "@/lib/remoteFiles";
import { serverErrorText } from "@/lib/serverErrors";
import { useActivityStore } from "@/stores/activityStore";
import type { FileTask, FileTaskResult } from "@/types/server";

/** What SFTP reports about a transferred file. FTP reports nothing. */
export type FileVersion = { mtime: number; size: number } | null;

type Direction = "upload" | "download";

export interface Transfer {
  /** Also what `cancel_transfer` takes */
  id: string;
  serverId: string;
  sessionId: string;
  protocol: "sftp" | "ftp";
  direction: Direction;
  localPath: string;
  remotePath: string;
  /** Fail when the remote file is no longer this version. SFTP uploads only. */
  expectedMtime?: number;
}

export const isCanceled = (err: unknown) => String(err).startsWith("CANCELED:");

// ── The Island ───────────────────────────────────────────────────────

/** What a title is about. A folder counts as one item. */
export interface NamedTransfer {
  direction: Direction;
  fileName: string;
  folder?: boolean;
}

const countItems = (items: NamedTransfer[]) =>
  `${items.length} ${items.some((i) => i.folder) ? "item" : "file"}${items.length === 1 ? "" : "s"}`;

const WORDS = {
  upload: { running: "Uploading", done: "Uploaded", failed: "uploaded", base: "upload" },
  download: { running: "Downloading", done: "Downloaded", failed: "downloaded", base: "download" },
  mixed: { running: "Transferring", done: "Transferred", failed: "transferred", base: "transfer" },
};

/** "Uploading 3 files", "Downloaded notes.txt", "Couldn't upload notes.txt" */
export function transferTitle(
  state: "running" | "done" | "failed",
  items: NamedTransfer[],
): string {
  const [first] = items;
  const words = WORDS[items.every((i) => i.direction === first.direction) ? first.direction : "mixed"];
  const single = items.length === 1;
  if (state === "failed") {
    return single
      ? `Couldn't ${words.base} ${first.fileName}`
      : `${countItems(items)} couldn't be ${words.failed}`;
  }
  return `${words[state]} ${single ? first.fileName : countItems(items)}`;
}

export interface QueuedTransfer extends NamedTransfer {
  id: string;
  /** Leave the queue before it has started */
  skip?: () => void;
  retry?: () => void;
  /** Show where it happens */
  onOpen?: () => void;
  /** Session tab whose queue shows it too. The Island leaves it out while that is on screen. */
  shownIn?: string;
}

interface Tracked extends QueuedTransfer {
  state: "waiting" | "running" | "done" | "failed";
  percent: number;
  error?: string;
  /** More about how it ended, such as what was left out */
  note?: string;
}

/** Everything that runs or waits at the same time is one activity. */
interface Batch {
  activityId: string;
  items: Map<string, Tracked>;
  progressShown: boolean;
}

let batch: Batch | null = null;
/** Activity that still shows the failure of a transfer, by transfer */
const failedIn = new Map<string, string>();

const isOpen = (t: Tracked) => t.state === "waiting" || t.state === "running";

function cancelBatch({ items }: Batch) {
  for (const item of [...items.values()].filter(isOpen)) {
    if (item.state === "waiting") item.skip?.();
    else void cancelRemoteTask(item.id).catch(() => {});
  }
}

function showBatch(current: Batch) {
  const { startActivity, updateActivity } = useActivityStore.getState();
  const items = [...current.items.values()];
  const ended = items.filter((t) => !isOpen(t)).length;
  const percent = items.reduce((sum, t) => sum + (isOpen(t) ? t.percent : 100), 0) / items.length;
  // Unknown until the first bytes arrive. FTP servers don't always tell the size.
  const progress = percent > 0 ? percent / 100 : undefined;
  const count = items.length > 1 ? `${ended} of ${items.length} done` : "";
  const view = {
    title: transferTitle("running", items),
    detail: progress === undefined ? count || "Starting" : [`${Math.floor(percent)}%`, count].filter(Boolean).join(", "),
    progress,
  };
  const known = progress !== undefined;
  if (current.progressShown === known && hasActivity(current)) {
    updateActivity(current.activityId, view);
    return;
  }
  // Started again once the progress is known, so that it no longer counts as slow.
  current.progressShown = known;
  startActivity({
    ...view,
    id: current.activityId,
    slowDetail: "Nothing has arrived yet, still trying",
    onCancel: () => cancelBatch(current),
    onOpen: items.find((t) => t.onOpen)?.onOpen,
    // Of several sessions, only the Island tells everything
    shownIn: items.every((t) => t.shownIn === items[0].shownIn) ? items[0].shownIn : undefined,
  });
}

const hasActivity = ({ activityId }: Batch) =>
  useActivityStore.getState().activities.some((a) => a.id === activityId);

/** Show what is left, or how it ended. */
function refreshBatch(current: Batch) {
  const items = [...current.items.values()];
  if (items.some(isOpen)) return showBatch(current);

  batch = null;
  const { finishActivity, failActivity, dismissActivity } = useActivityStore.getState();
  const id = current.activityId;
  const onOpen = items.find((t) => t.onOpen)?.onOpen;
  const failed = items.filter((t) => t.state === "failed");
  const done = items.filter((t) => t.state === "done");
  if (failed.length > 0) {
    for (const t of failed) failedIn.set(t.id, id);
    const retries = failed.flatMap((t) => t.retry ?? []);
    failActivity(id, {
      title: transferTitle("failed", failed),
      detail: [done.length > 0 && `${transferTitle("done", done)}.`, failed[0].error].filter(Boolean).join(" "),
      action:
        retries.length === failed.length
          ? { label: "Try again", run: () => retries.forEach((retry) => retry()) }
          : onOpen && { label: "Show", run: onOpen },
      onOpen,
    });
  } else if (done.length > 0) {
    const detail = done.flatMap((t) => t.note ?? []).join(" ") || undefined;
    finishActivity(id, { title: transferTitle("done", done), detail, onOpen });
  } else {
    dismissActivity(id);
  }
}

/** The failure of these transfers is no longer news. */
function forgetFailure(id: string) {
  const activityId = failedIn.get(id);
  if (!activityId) return;
  useActivityStore.getState().dismissActivity(activityId);
  for (const [other, shownIn] of failedIn) if (shownIn === activityId) failedIn.delete(other);
}

/**
 * Announce transfers that run one after another, before the first one starts.
 * Each has to reach `transferFile` or `forgetTransfers`.
 */
export function queueTransfers(transfers: QueuedTransfer[]) {
  if (transfers.length === 0) return;
  batch ??= { activityId: `transfer:${transfers[0].id}`, items: new Map(), progressShown: false };
  for (const transfer of transfers) {
    forgetFailure(transfer.id);
    batch.items.set(transfer.id, { ...transfer, state: "waiting", percent: 0 });
  }
  showBatch(batch);
}

/** Take transfers out of the Island: canceled, cleared, or their session closed. */
export function forgetTransfers(ids: string[]) {
  const current = batch;
  let changed = false;
  for (const id of ids) {
    forgetFailure(id);
    if (current?.items.delete(id)) changed = true;
  }
  if (current && changed) refreshBatch(current);
}

function track(id: string, change: Partial<Tracked>) {
  const item = batch?.items.get(id);
  if (!batch || !item) return;
  Object.assign(item, change);
  refreshBatch(batch);
}

// ── Transfers ────────────────────────────────────────────────────────

/**
 * Run one upload or download: record it in the server's history and show it in
 * the Island. `note` says what to add to a success.
 */
async function transfer<T>(
  { id, serverId, sessionId, direction, localPath, remotePath }: Omit<Transfer, "protocol">,
  command: string,
  extra: Record<string, unknown>,
  onProgress?: (percent: number) => void,
  { folder, note }: { folder?: boolean; note?: (result: T) => string | undefined } = {},
): Promise<T> {
  const record = (status: "completed" | "failed" | "cancelled", error?: string) => {
    createTransferEntry({
      server_id: serverId,
      direction,
      local_path: localPath,
      remote_path: remotePath,
      file_size: null,
      status,
      error_message: error,
    }).catch((err) => console.error("Failed to record a transfer", err));
  };

  if (!batch?.items.has(id)) {
    queueTransfers([{ id, direction, folder, fileName: baseName(remotePath) }]);
  }
  track(id, { state: "running" });

  let unlisten: (() => void) | undefined;
  try {
    unlisten = await listen<{ progress: number }>(`transfer-progress-${id}`, ({ payload }) => {
      track(id, { percent: payload.progress });
      onProgress?.(payload.progress);
    });
    const result = await invoke<T>(command, { sessionId, remotePath, localPath, transferId: id, ...extra });
    record("completed");
    track(id, { state: "done", note: note?.(result) });
    return result;
  } catch (err) {
    if (isCanceled(err)) record("cancelled");
    else record("failed", serverErrorText(err));
    if (isCanceled(err) || isFileConflict(err)) forgetTransfers([id]);
    else track(id, { state: "failed", error: serverErrorText(err) });
    throw err;
  } finally {
    unlisten?.();
  }
}

/**
 * Upload or download one file and add it to the server's history. The Island
 * shows the progress and how it ended, so callers don't report that again.
 * Only a file conflict (`isFileConflict`) is left to the caller.
 */
export function transferFile(
  file: Transfer,
  onProgress?: (percent: number) => void,
): Promise<FileVersion> {
  const { protocol, direction, expectedMtime } = file;
  const checksVersion = protocol === "sftp" && direction === "upload";
  return transfer<FileVersion>(
    file,
    `${protocol}_${direction}`,
    checksVersion ? { expectedMtime: expectedMtime ?? null } : {},
    onProgress,
  );
}

/** Like `transferFile`, for a folder with everything in it. SFTP only. */
export function transferFolder(
  folder: Omit<Transfer, "protocol" | "expectedMtime">,
  /** What an upload does with files that are already there */
  conflict: "replace" | "skip",
  onProgress?: (percent: number) => void,
): Promise<{ files: number; skipped: number }> {
  const upload = folder.direction === "upload";
  return transfer<{ files: number; skipped: number }>(
    folder,
    upload ? "sftp_upload_folder" : "sftp_download_folder",
    upload ? { conflict } : {},
    onProgress,
    {
      folder: true,
      note: ({ skipped }) =>
        skipped > 0
          ? upload && conflict === "skip"
            ? `Skipped ${skipped} that already existed.`
            : `Left out ${skipped} ${skipped === 1 ? "link" : "links"}.`
          : undefined,
    },
  );
}

// ── Work on the server ───────────────────────────────────────────────

const TASK_WORDS = {
  copy: ["Copying", "Copied", "copy"],
  move: ["Moving", "Moved", "move"],
  delete: ["Deleting", "Deleted", "delete"],
  compress: ["Compressing", "Compressed", "compress"],
  extract: ["Extracting", "Extracted", "extract"],
  permissions: ["Changing permissions of", "Changed permissions of", "change permissions of"],
  downloadUrl: ["Downloading", "Downloaded", "download"],
} as const;

/** The name a download from a link gets when the user gives none. Empty when the link has none. */
export function nameFromUrl(url: string): string {
  try {
    const last = new URL(url).pathname.split("/").pop() ?? "";
    return decodeURIComponent(last).replace(/\//g, "_");
  } catch {
    return "";
  }
}

/** What a task works on: one name, or how many items */
export function taskSubject(task: FileTask): string {
  if (task.kind === "extract") return baseName(task.archive);
  if (task.kind === "downloadUrl") return task.name || nameFromUrl(task.url) || "a file";
  return task.paths.length === 1 ? baseName(task.paths[0]) : `${task.paths.length} items`;
}

/** "Copying 3 items", "Deleted old.zip", "Couldn't compress app" */
export function taskTitle(state: "running" | "done" | "failed", task: FileTask): string {
  const [running, done, base] = TASK_WORDS[task.kind];
  const subject = taskSubject(task);
  if (state === "failed") return `Couldn't ${base} ${subject}`;
  return `${state === "running" ? running : done} ${subject}`;
}

/** Whether taken names can be handled in another way, which the user has to choose. */
export const asksAboutConflicts = (task: FileTask) =>
  task.kind === "downloadUrl" ? !task.replace : "conflict" in task && task.conflict === "fail";

export function taskErrorText(err: unknown): string {
  const text = serverErrorText(err);
  // Only the names come with it
  return isFileExists(err) && !text.includes("exist") ? `${text} already exists.` : text;
}

function skippedText(task: FileTask, count: number): string {
  if (task.kind === "extract") {
    return `Left out ${count} ${count === 1 ? "link that leads" : "links that lead"} out of the folder.`;
  }
  // The permissions of a link mean nothing.
  if (task.kind === "permissions") return `Left out ${count} ${count === 1 ? "link" : "links"}.`;
  return `Skipped ${count} that already existed.`;
}

/** Copying a large folder takes a while, and that is no problem. */
const TASK_SLOW_AFTER_MS = 60_000;

/**
 * Run long work on the server and show it in the Island, each task on its own.
 * Taken names (`isFileExists`) are left to the caller when `asksAboutConflicts`.
 */
export async function runFileTask(
  { id, sessionId, task, retry, onOpen, shownIn }: {
    /** Also what `cancel_transfer` takes */
    id: string;
    sessionId: string;
    task: FileTask;
    retry: () => void;
    onOpen: () => void;
    /** Session tab whose queue shows it too */
    shownIn?: string;
  },
  onProgress: (percent: number) => void,
): Promise<FileTaskResult> {
  const activityId = `transfer:${id}`;
  const activities = useActivityStore.getState;
  // Its session may have been closed meanwhile, which takes it out of the Island.
  const isShown = () => activities().activities.some((a) => a.id === activityId);

  activities().startActivity({
    id: activityId,
    title: taskTitle("running", task),
    detail: "Working on the server",
    slowAfterMs: TASK_SLOW_AFTER_MS,
    slowDetail: "Still working on the server",
    onCancel: () => void cancelRemoteTask(id).catch(() => {}),
    onOpen,
    shownIn,
  });

  let unlisten: (() => void) | undefined;
  try {
    unlisten = await listen<{ progress: number }>(`transfer-progress-${id}`, ({ payload: { progress } }) => {
      activities().updateActivity(activityId, { detail: `${progress}%`, progress: progress / 100 });
      onProgress(progress);
    });
    const result = await runRemoteTask(sessionId, id, task);
    if (isShown()) {
      const { length } = result.skipped;
      activities().finishActivity(activityId, {
        title: taskTitle("done", task),
        detail: length > 0 ? skippedText(task, length) : undefined,
        onOpen,
      });
    }
    return result;
  } catch (err) {
    const asks = isFileExists(err) && asksAboutConflicts(task);
    if (isCanceled(err) || asks) activities().dismissActivity(activityId);
    else if (isShown()) {
      activities().failActivity(activityId, {
        title: taskTitle("failed", task),
        detail: taskErrorText(err),
        action: { label: "Try again", run: retry },
        onOpen,
      });
    }
    throw err;
  } finally {
    unlisten?.();
  }
}

/** Take tasks out of the Island: cleared, tried again, or their session closed. */
export function forgetTasks(ids: string[]) {
  for (const id of ids) useActivityStore.getState().dismissActivity(`transfer:${id}`);
}

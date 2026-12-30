import { useCallback, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import { toastError } from "@/lib/errors";
import {
  baseName,
  cancelRemoteTask,
  isFileExists,
  joinRemotePath,
  parentPath,
} from "@/lib/remoteFiles";
import { serverErrorText } from "@/lib/serverErrors";
import {
  asksAboutConflicts,
  forgetTasks,
  forgetTransfers,
  isCanceled,
  queueTransfers,
  runFileTask,
  taskErrorText,
  taskSubject,
  transferFile,
  transferFolder,
  transferTitle,
  type FileVersion,
} from "@/lib/serverTransfers";
import { useServerSessionStore } from "@/stores/serverSessionStore";
import type { FileTask, FileTaskResult } from "@/types/server";

interface QueueEntry {
  id: string;
  fileName: string;
  progress: number;
  status: "pending" | "transferring" | "completed" | "failed" | "cancelled";
  error?: string;
  /** Transfers that ran or waited at the same time have the same one */
  run: string;
}

export interface TransferItem extends QueueEntry {
  direction: "upload" | "download";
  localPath: string;
  remotePath: string;
  /** Set for a folder: what an upload does with files that are already there */
  folder?: "replace" | "skip";
  /** Fail when the remote file is no longer this version */
  expectedMtime?: number;
}

export interface TaskItem extends QueueEntry {
  task: FileTask;
}

export type QueueItem = TransferItem | TaskItem;
export const isTask = (item: QueueItem): item is TaskItem => "task" in item;

export interface LocalFile {
  path: string;
  name: string;
  is_dir?: boolean;
}

type Unqueued = Omit<TransferItem, keyof QueueEntry>;

export const isTransferActive = (t: QueueItem) =>
  t.status === "pending" || t.status === "transferring";

/** What can be cleared. Files that ran with a transfer that still runs count toward its progress. */
export function finishedTransfers<T extends QueueItem>(transfers: T[]): T[] {
  const running = new Set(transfers.filter(isTransferActive).map((t) => t.run));
  return transfers.filter((t) => !running.has(t.run));
}

/** Folders whose listing a task changes */
export function changedFolders(task: FileTask): string[] {
  switch (task.kind) {
    case "copy":
      return [task.toDir];
    case "move":
      return [task.toDir, ...task.paths.map(parentPath)];
    case "delete":
      return task.paths.map(parentPath);
    case "compress":
      return [parentPath(task.archive)];
    case "extract":
      return [task.toDir, parentPath(task.toDir)];
    case "permissions":
      return [...task.paths.map(parentPath), ...(task.recursive ? task.paths : [])];
    case "downloadUrl":
      return [task.toDir];
  }
}

/** Tell the user who is in another app that a transfer has finished. */
async function notifyFinished(title: string, body: string) {
  if (document.hasFocus()) return;
  try {
    const granted =
      (await isPermissionGranted()) || (await requestPermission()) === "granted";
    if (granted) sendNotification({ title, body });
  } catch { /* notification not critical */ }
}

interface Session {
  sessionId: string;
  sessionTabId: string;
  protocol: "sftp" | "ftp";
  serverId: () => string;
  /** Watches a remote call for a lost connection */
  guard: <T>(call: Promise<T>) => Promise<T>;
  /** False once the session is closed */
  isOpen: () => boolean;
  onChanged: (folders: string[]) => void;
}

/** Everything that takes a while in one file session: uploads, downloads, and work on the server. */
export function useFileTransfers({
  sessionId,
  sessionTabId,
  protocol,
  serverId,
  guard,
  isOpen,
  onChanged,
}: Session) {
  const [transfers, setTransfers] = useState<QueueItem[]>([]);
  /** Always current, also between renders */
  const transfersRef = useRef(transfers);
  const cancelledRef = useRef(new Set<string>());

  const changeTransfers = useCallback((change: (prev: QueueItem[]) => QueueItem[]) => {
    transfersRef.current = change(transfersRef.current);
    setTransfers(transfersRef.current);
  }, []);
  const update = useCallback(
    (id: string, change: Partial<QueueEntry>) =>
      changeTransfers((prev) => prev.map((t) => (t.id === id ? { ...t, ...change } : t))),
    [changeTransfers],
  );
  const showSession = useCallback(
    () => useServerSessionStore.getState().showSession(sessionTabId),
    [sessionTabId],
  );

  // ── Uploads and downloads ──────────────────────────────────────────

  const leaveQueue = useCallback(
    (id: string) => {
      cancelledRef.current.add(id);
      update(id, { status: "cancelled" });
      forgetTransfers([id]);
    },
    [update],
  );

  /** Show transfers in the Island. Each has to go to `runTransfer` next. */
  const announce = useCallback(
    (items: TransferItem[], retry: (item: TransferItem) => () => void) =>
      queueTransfers(
        items.map((item) => ({
          id: item.id,
          direction: item.direction,
          fileName: item.fileName,
          folder: item.folder !== undefined,
          skip: () => leaveQueue(item.id),
          retry: retry(item),
          onOpen: showSession,
          shownIn: sessionTabId,
        })),
      ),
    [leaveQueue, showSession, sessionTabId],
  );

  /** Run a queued transfer. Rejects when it fails or is cancelled. */
  const runTransfer = useCallback(
    async (item: TransferItem): Promise<FileVersion> => {
      // The rest of the queue ends with the session
      if (cancelledRef.current.delete(item.id) || !isOpen()) {
        forgetTransfers([item.id]);
        throw "CANCELED: The transfer was canceled.";
      }
      update(item.id, { status: "transferring", progress: 0, error: undefined });
      const target = { ...item, serverId: serverId(), sessionId };
      const onProgress = (progress: number) => update(item.id, { progress });
      try {
        const version = await guard(
          item.folder
            ? transferFolder(target, item.folder, onProgress).then(() => null)
            : transferFile({ ...target, protocol }, onProgress),
        );
        update(item.id, { status: "completed" });
        return version;
      } catch (err) {
        update(
          item.id,
          isCanceled(err)
            ? { status: "cancelled" }
            : { status: "failed", error: serverErrorText(err) },
        );
        throw err;
      } finally {
        // A folder that stopped halfway has arrived in part.
        if (item.direction === "upload") {
          onChanged([parentPath(item.remotePath), ...(item.folder ? [item.remotePath] : [])]);
        }
      }
    },
    [guard, isOpen, onChanged, protocol, serverId, sessionId, update],
  );

  const currentRun = useCallback(
    () => transfersRef.current.find((t) => !isTask(t) && isTransferActive(t))?.run ?? uuidv4(),
    [],
  );

  const retryTransfer = useCallback(
    async (item: TransferItem): Promise<void> => {
      // The Island can offer it again after the list did
      const shown = transfersRef.current.find((t) => t.id === item.id);
      if (shown && isTransferActive(shown)) return;
      if (!shown) changeTransfers((prev) => [...prev, item]);
      update(item.id, { status: "pending", progress: 0, error: undefined, run: currentRun() });
      announce([item], () => () => void retryTransfer(item));
      // The transfer list and the Island show a failure
      await runTransfer(item).catch(() => {});
    },
    [announce, changeTransfers, currentRun, runTransfer, update],
  );

  /** `retry` replaces the usual one, for a caller that does more than the transfer. */
  const enqueue = useCallback(
    (items: Unqueued[], retry?: () => void) => {
      const run = currentRun();
      const queued = items.map(
        (item): TransferItem => ({
          ...item,
          id: uuidv4(),
          fileName: baseName(item.remotePath),
          progress: 0,
          status: "pending",
          run,
        }),
      );
      changeTransfers((prev) => [...prev, ...queued]);
      announce(queued, (item) => retry ?? (() => void retryTransfer(item)));
      return queued;
    },
    [announce, changeTransfers, currentRun, retryTransfer],
  );

  /**
   * Transfer one file for a caller that needs its version. Rejects on failure,
   * which the Island shows unless it is a file conflict. Resolves to false when
   * the user cancelled it.
   */
  const transferOne = useCallback(
    async (item: Unqueued, retry: () => void): Promise<{ version: FileVersion } | false> => {
      const [queued] = enqueue([item], retry);
      try {
        return { version: await runTransfer(queued) };
      } catch (err) {
        if (isCanceled(err)) return false;
        throw err;
      }
    },
    [enqueue, runTransfer],
  );

  /** Run transfers one after another. The Island shows the result. Never rejects. */
  const transferMany = useCallback(
    async (wanted: Unqueued[]) => {
      if (wanted.length === 0) return;
      const done: TransferItem[] = [];
      let failed = false;
      for (const item of enqueue(wanted)) {
        try {
          await runTransfer(item);
          done.push(item);
        } catch (err) {
          if (!isCanceled(err)) failed = true;
        }
      }
      if (done.length === 0 || failed || !isOpen()) return;
      const title = done[0].direction === "upload" ? "Upload complete" : "Download complete";
      const items = done.map((t) => ({ ...t, folder: t.folder !== undefined }));
      void notifyFinished(title, transferTitle("done", items));
    },
    [enqueue, isOpen, runTransfer],
  );

  const uploadMany = useCallback(
    (files: LocalFile[], folder: string, conflict: "replace" | "skip") =>
      transferMany(
        files.map((file) => ({
          direction: "upload",
          localPath: file.path,
          remotePath: joinRemotePath(folder, file.name),
          folder: file.is_dir ? conflict : undefined,
        })),
      ),
    [transferMany],
  );

  // ── Work on the server ─────────────────────────────────────────────

  /**
   * Run a task. The Island and the list show how it goes and any failure.
   * Resolves to null when it failed or was canceled, and to "exists", with the
   * names, when the user has to choose what to do with them.
   */
  const runTask = useCallback(
    async (task: FileTask): Promise<FileTaskResult | { exists: string } | null> => {
      if (!isOpen()) return null;
      const id = uuidv4();
      const item: TaskItem = {
        id,
        task,
        fileName: taskSubject(task),
        progress: 0,
        status: "transferring",
        run: id,
      };
      changeTransfers((prev) => [...prev, item]);
      try {
        const result = await guard(
          runFileTask(
            { id, sessionId, task, onOpen: showSession, shownIn: sessionTabId, retry: () => void retryTaskRef.current(item) },
            (progress) => update(id, { progress }),
          ),
        );
        update(id, { status: "completed" });
        return result;
      } catch (err) {
        if (isFileExists(err) && asksAboutConflicts(task)) {
          changeTransfers((prev) => prev.filter((t) => t.id !== id));
          return { exists: serverErrorText(err) };
        }
        update(
          id,
          isCanceled(err) ? { status: "cancelled" } : { status: "failed", error: taskErrorText(err) },
        );
        return null;
      } finally {
        // Also after a failure: part of it may be done.
        onChanged(changedFolders(task));
      }
    },
    [changeTransfers, guard, isOpen, onChanged, sessionId, sessionTabId, showSession, update],
  );

  const retryTaskRef = useRef<(item: TaskItem) => void>(() => {});
  /** Set how a failed task runs again. It's asked about conflicts like the first time. */
  const onRetryTask = useCallback(
    (run: (task: FileTask) => void) => {
      retryTaskRef.current = (item) => {
        forgetTasks([item.id]);
        changeTransfers((prev) => prev.filter((t) => t.id !== item.id));
        run(item.task);
      };
    },
    [changeTransfers],
  );

  // ── The list ───────────────────────────────────────────────────────

  const retry = useCallback(
    (item: QueueItem) => {
      if (isTask(item)) retryTaskRef.current(item);
      else void retryTransfer(item);
    },
    [retryTransfer],
  );

  const cancelTransfer = useCallback(
    (item: QueueItem) => {
      if (item.status === "pending") leaveQueue(item.id);
      else cancelRemoteTask(item.id).catch((err) => toastError(`Couldn't stop ${item.fileName}`, err));
    },
    [leaveQueue],
  );

  const forget = useCallback((items: QueueItem[]) => {
    forgetTransfers(items.filter((t) => !isTask(t)).map((t) => t.id));
    forgetTasks(items.filter(isTask).map((t) => t.id));
  }, []);

  const clearFinishedTransfers = useCallback(() => {
    const cleared = finishedTransfers(transfersRef.current);
    forget(cleared);
    changeTransfers((prev) => prev.filter((t) => !cleared.includes(t)));
  }, [changeTransfers, forget]);

  /** The session is closed. */
  const forgetAll = useCallback(() => forget(transfersRef.current), [forget]);

  return {
    transfers,
    transferOne,
    transferMany,
    uploadMany,
    runTask,
    onRetryTask,
    retry,
    cancelTransfer,
    clearFinishedTransfers,
    forgetAll,
  };
}

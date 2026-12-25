import { useState, useCallback, useRef, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import type { FileEntry } from "@/types/server";
import type { ServerCredentialRow } from "@/types/db";
import * as serverQueries from "@/db/queries/servers";
import { toastError } from "@/lib/errors";
import { isSessionLost, readRemoteFile, sftpStatusEvent, writeRemoteFile } from "@/lib/remoteFiles";
import { resolveFtpPassword, resolveServerAuth } from "@/lib/serverAuth";
import { serverErrorText } from "@/lib/serverErrors";
import { useServerStore } from "@/stores/serverStore";
import { useSettingsStore } from "@/stores/settingsStore";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";

export type FileManagerStatus = "idle" | "connecting" | "connected" | "disconnected";

export interface TransferItem {
  id: string;
  direction: "upload" | "download";
  localPath: string;
  remotePath: string;
  fileName: string;
  progress: number;
  status: "pending" | "transferring" | "completed" | "failed" | "cancelled";
  error?: string;
  /** Fail when the remote file is no longer this version */
  expectedMtime?: number;
}

export interface LocalFile {
  path: string;
  name: string;
}

/** What SFTP reports about a transferred file. FTP reports nothing. */
type FileVersion = { mtime: number; size: number } | null;

const isCanceled = (err: unknown) => String(err).startsWith("CANCELED:");

export const isTransferActive = (t: TransferItem) =>
  t.status === "pending" || t.status === "transferring";

export function joinRemotePath(folder: string, name: string): string {
  return folder.endsWith("/") ? `${folder}${name}` : `${folder}/${name}`;
}

function parentPath(path: string): string {
  return path.replace(/\/[^/]+\/?$/, "") || "/";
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

export function useFileManager({ server }: { server: ServerCredentialRow }) {
  const [sessionId] = useState(() => uuidv4());
  const [status, setStatus] = useState<FileManagerStatus>("idle");
  /** Why the last connection failed or ended */
  const [connectionError, setConnectionError] = useState<unknown>(null);
  const [currentPath, setCurrentPath] = useState(server.initial_directory || "/");
  /** Null until a folder has been listed */
  const [entries, setEntries] = useState<FileEntry[] | null>(null);
  const [listError, setListError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [transfers, setTransfers] = useState<TransferItem[]>([]);

  const isSSH = server.protocol === "ssh";
  const protocol = isSSH ? "sftp" : "ftp";

  const statusRef = useRef<FileManagerStatus>("idle");
  const currentPathRef = useRef(currentPath);
  const entriesRef = useRef(entries);
  const mountedRef = useRef(true);
  const latestListing = useRef(0);
  const cancelledRef = useRef(new Set<string>());
  // The row can be edited while the session is open; use it when connecting.
  const serverRef = useRef(server);
  serverRef.current = server;

  const updateStatus = useCallback((next: FileManagerStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  /** Watch a remote call for a lost connection. */
  const guard = useCallback(
    async <T>(call: Promise<T>): Promise<T> => {
      try {
        return await call;
      } catch (err) {
        if (isSessionLost(err) && statusRef.current === "connected") {
          setConnectionError(err);
          updateStatus("disconnected");
        }
        throw err;
      }
    },
    [updateStatus],
  );

  /** Run the SFTP or FTP version of a command. */
  const run = useCallback(
    <T = void>(command: string, args: Record<string, unknown>) =>
      guard(invoke<T>(`${protocol}_${command}`, { sessionId, ...args })),
    [guard, protocol, sessionId],
  );

  const disconnectSession = useCallback(
    () => void invoke(`${protocol}_disconnect`, { sessionId }).catch(() => {}),
    [protocol, sessionId],
  );

  /** Show a folder. Rejects when it can't be opened, and stays where it was. */
  const listDir = useCallback(
    async (path: string) => {
      const listing = ++latestListing.current;
      setLoading(true);
      try {
        const result = await run<FileEntry[]>("list_dir", { path });
        if (listing !== latestListing.current) return;
        entriesRef.current = result;
        currentPathRef.current = path;
        setEntries(result);
        setCurrentPath(path);
        setListError(null);
      } catch (err) {
        // The user has moved on to another folder
        if (listing !== latestListing.current) return;
        throw err;
      } finally {
        if (listing === latestListing.current) setLoading(false);
      }
    },
    [run],
  );

  const refresh = useCallback(() => listDir(currentPathRef.current), [listDir]);

  /** Refresh after a change, if the user is still in that folder. */
  const refreshFolder = useCallback(
    async (folder: string) => {
      if (currentPathRef.current !== folder || statusRef.current !== "connected") return;
      await refresh().catch((err) => {
        if (!isSessionLost(err)) toastError("Couldn't refresh the file list", serverErrorText(err));
      });
    },
    [refresh],
  );

  /** Open the folder the session was in, or "/" when that one is not there. */
  const openCurrentFolder = useCallback(async () => {
    const path = currentPathRef.current;
    try {
      try {
        await listDir(path);
      } catch (err) {
        if (path === "/" || isSessionLost(err)) throw err;
        await listDir("/");
        toast.info(`Couldn't open ${path}, so this is the top folder instead.`, {
          description: serverErrorText(err),
        });
      }
    } catch (err) {
      setListError(err);
    }
  }, [listDir]);

  /** Never rejects: see `status` and `connectionError`. */
  const connect = useCallback(async () => {
    if (statusRef.current === "connecting" || statusRef.current === "connected") return;
    updateStatus("connecting");
    setConnectionError(null);
    const target = serverRef.current;
    const login = { sessionId, host: target.host, port: target.port, username: target.username };
    try {
      if (isSSH) {
        const auth = await resolveServerAuth(target);
        const keepaliveSecs =
          Number(useSettingsStore.getState().getSetting("ssh_keepalive_interval", "30")) || 30;
        await invoke("sftp_connect", { ...login, ...auth, keepaliveSecs });
      } else {
        const password = await resolveFtpPassword(target.id);
        await invoke("ftp_connect", { ...login, password, useTls: target.protocol === "ftps" });
      }
    } catch (err) {
      setConnectionError(err);
      updateStatus("disconnected");
      return;
    }
    // Closed while connecting: nobody else would end this session.
    if (!mountedRef.current) return disconnectSession();

    updateStatus("connected");
    void useServerStore.getState().touchServerConnected(target.id);
    await openCurrentFolder();
  }, [sessionId, isSSH, updateStatus, disconnectSession, openCurrentFolder]);

  useEffect(() => {
    mountedRef.current = true;
    const listening = listen<{ connected: boolean; error: string | null }>(
      sftpStatusEvent(sessionId),
      ({ payload }) => {
        if (payload.connected || statusRef.current !== "connected") return;
        setConnectionError(payload.error);
        updateStatus("disconnected");
      },
    );
    return () => {
      mountedRef.current = false;
      listening.then((unlisten) => unlisten()).catch(() => {});
      disconnectSession();
    };
  }, [sessionId, updateStatus, disconnectSession]);

  const navigateUp = useCallback(() => listDir(parentPath(currentPathRef.current)), [listDir]);

  const mkdir = useCallback(
    async (name: string) => {
      const folder = currentPathRef.current;
      await run("mkdir", { path: joinRemotePath(folder, name) });
      await refreshFolder(folder);
    },
    [run, refreshFolder],
  );

  const rename = useCallback(
    async (oldPath: string, newName: string) => {
      const folder = parentPath(oldPath);
      const newPath = joinRemotePath(folder, newName);
      if (newPath === oldPath) return;
      // Many FTP servers replace an existing file without a word
      if (folder === currentPathRef.current && entriesRef.current?.some((e) => e.name === newName)) {
        throw new Error(`${newName} already exists.`);
      }
      await run("rename", { oldPath, newPath });
      await refreshFolder(folder);
    },
    [run, refreshFolder],
  );

  const deleteFile = useCallback(
    async (path: string) => {
      await run("delete_file", { path });
      await refreshFolder(parentPath(path));
    },
    [run, refreshFolder],
  );

  const deleteDir = useCallback(
    async (path: string) => {
      await run("rmdir", { path });
      await refreshFolder(parentPath(path));
    },
    [run, refreshFolder],
  );

  /** SFTP only */
  const readFile = useCallback(
    (path: string) => guard(readRemoteFile(sessionId, path)),
    [guard, sessionId],
  );

  /** SFTP only */
  const writeFile = useCallback(
    (path: string, content: string, expectedMtime?: number) =>
      guard(writeRemoteFile(sessionId, path, content, expectedMtime)),
    [guard, sessionId],
  );

  /** Names in a remote folder, fresh from the server. */
  const listNames = useCallback(
    async (folder: string) =>
      new Set((await run<FileEntry[]>("list_dir", { path: folder })).map((e) => e.name)),
    [run],
  );

  // ── Transfers ──────────────────────────────────────────────────────

  const updateTransfer = useCallback((id: string, change: Partial<TransferItem>) => {
    setTransfers((prev) => prev.map((t) => (t.id === id ? { ...t, ...change } : t)));
  }, []);

  /** Run a queued transfer. Rejects when it fails or is cancelled. */
  const runTransfer = useCallback(
    async (item: TransferItem): Promise<FileVersion> => {
      if (cancelledRef.current.delete(item.id)) throw "CANCELED: The transfer was canceled.";
      updateTransfer(item.id, { status: "transferring", progress: 0, error: undefined });
      const record = (status: "completed" | "failed" | "cancelled", error?: string) => {
        updateTransfer(item.id, { status, error });
        serverQueries
          .createTransferEntry({
            server_id: serverRef.current.id,
            direction: item.direction,
            local_path: item.localPath,
            remote_path: item.remotePath,
            file_size: null,
            status,
            error_message: error,
          })
          .catch((err) => console.error("Failed to record a transfer", err));
      };

      const unlisten = await listen<{ progress: number }>(
        `transfer-progress-${item.id}`,
        ({ payload }) => updateTransfer(item.id, { progress: payload.progress }),
      );
      try {
        const version = await run<FileVersion>(item.direction, {
          remotePath: item.remotePath,
          localPath: item.localPath,
          transferId: item.id,
          ...(isSSH && item.direction === "upload" && { expectedMtime: item.expectedMtime ?? null }),
        });
        record("completed");
        return version;
      } catch (err) {
        if (isCanceled(err)) record("cancelled");
        else record("failed", serverErrorText(err));
        throw err;
      } finally {
        unlisten();
      }
    },
    [isSSH, run, updateTransfer],
  );

  const enqueue = useCallback((items: Omit<TransferItem, "id" | "progress" | "status">[]) => {
    const queued = items.map(
      (item): TransferItem => ({ ...item, id: uuidv4(), progress: 0, status: "pending" }),
    );
    setTransfers((prev) => [...prev, ...queued]);
    return queued;
  }, []);

  /** Rejects on failure. Resolves to false when the user cancelled it. */
  const download = useCallback(
    async (remotePath: string, localPath: string): Promise<{ version: FileVersion } | false> => {
      const fileName = remotePath.split("/").pop() || "file";
      const [item] = enqueue([{ direction: "download", localPath, remotePath, fileName }]);
      try {
        const version = await runTransfer(item);
        void notifyFinished("Download complete", fileName);
        return { version };
      } catch (err) {
        if (isCanceled(err)) return false;
        throw err;
      }
    },
    [enqueue, runTransfer],
  );

  /**
   * Upload one file over a known version, such as one opened in an editor.
   * Rejects on failure. Resolves to false when the user cancelled it.
   */
  const upload = useCallback(
    async (
      file: LocalFile,
      remotePath: string,
      expectedMtime?: number,
    ): Promise<{ version: FileVersion } | false> => {
      const [item] = enqueue([
        { direction: "upload", localPath: file.path, remotePath, fileName: file.name, expectedMtime },
      ]);
      try {
        const version = await runTransfer(item);
        void refreshFolder(parentPath(remotePath));
        return { version };
      } catch (err) {
        if (isCanceled(err)) return false;
        throw err;
      }
    },
    [enqueue, runTransfer, refreshFolder],
  );

  /** Upload files one after another and report the result. Never rejects. */
  const uploadMany = useCallback(
    async (files: LocalFile[], folder: string) => {
      const items = enqueue(
        files.map((file) => ({
          direction: "upload",
          localPath: file.path,
          remotePath: joinRemotePath(folder, file.name),
          fileName: file.name,
        })),
      );
      let uploaded = 0;
      const failed: string[] = [];
      for (const item of items) {
        try {
          await runTransfer(item);
          uploaded++;
        } catch (err) {
          if (!isCanceled(err)) failed.push(item.fileName);
        }
      }
      if (!mountedRef.current) return;

      const countFiles = (n: number) => (n === 1 ? "1 file" : `${n} files`);
      if (failed.length > 0) {
        toast.error(`${countFiles(failed.length)} couldn't be uploaded`, {
          description:
            (uploaded > 0 ? `${countFiles(uploaded)} uploaded. ` : "") +
            "See the transfer list for the reason and to retry.",
        });
      } else if (uploaded > 0) {
        const summary = items.length === 1 ? `Uploaded ${items[0].fileName}` : `Uploaded ${countFiles(uploaded)}`;
        toast.success(summary);
        void notifyFinished("Upload complete", summary);
      }
      if (uploaded > 0) await refreshFolder(folder);
    },
    [enqueue, runTransfer, refreshFolder],
  );

  const retryTransfer = useCallback(
    async (item: TransferItem) => {
      try {
        await runTransfer(item);
        if (item.direction === "upload") await refreshFolder(parentPath(item.remotePath));
      } catch {
        // The transfer list shows it
      }
    },
    [runTransfer, refreshFolder],
  );

  const cancelTransfer = useCallback(
    (item: TransferItem) => {
      if (item.status === "pending") {
        cancelledRef.current.add(item.id);
        updateTransfer(item.id, { status: "cancelled" });
      } else {
        invoke("cancel_transfer", { transferId: item.id }).catch((err) =>
          toastError("Couldn't cancel the transfer", err),
        );
      }
    },
    [updateTransfer],
  );

  const clearFinishedTransfers = useCallback(() => {
    setTransfers((prev) => prev.filter(isTransferActive));
  }, []);

  return {
    status,
    connectionError,
    sessionId,
    currentPath,
    entries,
    listError,
    loading,
    transfers,
    connect,
    openCurrentFolder,
    navigateTo: listDir,
    navigateUp,
    mkdir,
    rename,
    deleteFile,
    deleteDir,
    readFile,
    writeFile,
    listNames,
    download,
    upload,
    uploadMany,
    retryTransfer,
    cancelTransfer,
    refresh,
    clearFinishedTransfers,
  };
}

export type FileManagerSession = ReturnType<typeof useFileManager>;

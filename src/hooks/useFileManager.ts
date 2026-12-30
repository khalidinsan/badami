import { useState, useCallback, useRef, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { v4 as uuidv4 } from "uuid";
import { announceFolderChanges, onFolderChanges } from "@/components/server/files/folderChanges";
import { useFileBrowser } from "@/components/server/files/useFileBrowser";
import { useFileTransfers } from "@/hooks/useFileTransfers";
import type { FileEntry } from "@/types/server";
import type { ServerCredentialRow } from "@/types/db";
import { toastError } from "@/lib/errors";
import {
  createRemoteFile,
  createRemoteLink,
  isSessionLost,
  joinRemotePath,
  measureRemoteFiles,
  normalizePath,
  parentPath,
  readRemoteFile,
  readRemoteImage,
  remoteFileDetails,
  sftpStatusEvent,
  writeRemoteFile,
} from "@/lib/remoteFiles";
import { connectFiles, filesProtocol } from "@/lib/serverConnect";
import { serverErrorText } from "@/lib/serverErrors";
import { connectionReporter } from "@/lib/serverSessionActivity";
import { useServerStore } from "@/stores/serverStore";

export type FileManagerStatus = "idle" | "connecting" | "connected" | "disconnected";

export function useFileManager({
  server,
  sessionTabId,
  startPath,
}: {
  server: ServerCredentialRow;
  sessionTabId: string;
  /** Folder to open first. The server's own start folder when there is none. */
  startPath?: string;
}) {
  const [sessionId] = useState(() => uuidv4());
  const [status, setStatus] = useState<FileManagerStatus>("idle");
  /** Why the last connection failed or ended */
  const [connectionError, setConnectionError] = useState<unknown>(null);
  const [listError, setListError] = useState<unknown>(null);
  /** The wanted folder couldn't be opened, so this one is shown */
  const [elsewhere, setElsewhere] = useState<{ wanted: string; path: string; reason: unknown } | null>(null);
  /** Home folder of the user on the server, when it is known */
  const [home, setHome] = useState<string | null>(null);

  const protocol = filesProtocol(server);

  const statusRef = useRef<FileManagerStatus>("idle");
  const mountedRef = useRef(true);
  // The row can be edited while the session is open; use it when connecting.
  const serverRef = useRef(server);
  serverRef.current = server;
  const [connection] = useState(() => connectionReporter(sessionTabId, () => serverRef.current));
  /** For retries from the Island, which outlive a render */
  const connectRef = useRef(async () => {});

  const updateStatus = useCallback((next: FileManagerStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const loseConnection = useCallback(
    (reason: unknown) => {
      setConnectionError(reason);
      updateStatus("disconnected");
      connection.failed(reason, true, () => void connectRef.current());
    },
    [connection, updateStatus],
  );

  /** Watch a remote call for a lost connection. */
  const guard = useCallback(
    async <T>(call: Promise<T>): Promise<T> => {
      try {
        return await call;
      } catch (err) {
        if (isSessionLost(err) && statusRef.current === "connected") {
          loseConnection(err);
        }
        throw err;
      }
    },
    [loseConnection],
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

  const listFolder = useCallback(
    (path: string) => run<FileEntry[]>("list_dir", { path }),
    [run],
  );
  const browser = useFileBrowser(startPath || server.initial_directory || "/", listFolder);
  const { now, openNearest, refresh: refreshList } = browser;

  /**
   * Open a folder, or the nearest one above it when it's not there, and say so.
   * Rejects when nothing can be opened.
   */
  const settle = useCallback(
    async (folder: string) => {
      setElsewhere(null);
      const other = await openNearest(folder);
      if (!other) return;
      setElsewhere({ wanted: folder, ...other });
    },
    [openNearest],
  );

  /** Read the folder on screen again. Shows a failure itself. */
  const refresh = useCallback(async () => {
    try {
      await refreshList().catch((err) => {
        if (isSessionLost(err)) throw err;
        // It may have been deleted or moved.
        return settle(now.current.path);
      });
    } catch (err) {
      if (!isSessionLost(err)) toastError("Couldn't refresh the file list", serverErrorText(err));
    }
  }, [now, refreshList, settle]);

  useEffect(() => {
    let running = false;
    let again = false;
    /** Many files can arrive during one listing, which then only needs one more. */
    const refreshSoon = async () => {
      again = true;
      if (running) return;
      running = true;
      while (again) {
        again = false;
        await refresh();
      }
      running = false;
    };
    return onFolderChanges((serverId, folders) => {
      if (serverId !== serverRef.current.id || statusRef.current !== "connected") return;
      const { path, opening } = now.current;
      if (folders.includes(path) || (opening !== null && folders.includes(opening))) void refreshSoon();
    });
  }, [now, refresh]);
  /** Every session on this server that shows one of these folders reads it again. */
  const changed = useCallback(
    (folders: string[]) => announceFolderChanges(serverRef.current.id, folders),
    [],
  );

  const transfers = useFileTransfers({
    sessionId,
    sessionTabId,
    protocol,
    serverId: useCallback(() => serverRef.current.id, []),
    guard,
    isOpen: useCallback(() => mountedRef.current, []),
    onChanged: changed,
  });

  /** Open the folder the session was in, or the nearest one that is there. */
  const openCurrentFolder = useCallback(async () => {
    setListError(null);
    try {
      let folder = now.current.path;
      if (protocol === "sftp") {
        // Without it, only the usual home folders are protected and "~" can't be opened.
        const start = await guard(remoteFileDetails(sessionId, ".")).catch((err) => {
          if (isSessionLost(err)) throw err;
          return null;
        });
        const userHome = start?.realPath ?? null;
        setHome(userHome);
        folder = folder.replace(/^~(?=\/|$)/, userHome ?? "");
      }
      await settle(normalizePath(folder));
    } catch (err) {
      setListError(err);
    }
  }, [guard, now, protocol, sessionId, settle]);

  /** Never rejects: see `status` and `connectionError`. */
  const connect = useCallback(async () => {
    if (statusRef.current === "connecting" || statusRef.current === "connected") return;
    updateStatus("connecting");
    setConnectionError(null);
    connection.started(now.current.entries !== null);
    const target = serverRef.current;
    try {
      await connectFiles(target, sessionId);
    } catch (err) {
      if (!mountedRef.current) return;
      setConnectionError(err);
      updateStatus("disconnected");
      connection.failed(err, false, () => void connectRef.current());
      return;
    }
    // Closed while connecting: nobody else would end this session.
    if (!mountedRef.current) return disconnectSession();

    updateStatus("connected");
    connection.connected();
    void useServerStore.getState().touchServerConnected(target.id);
    await openCurrentFolder();
  }, [sessionId, connection, now, updateStatus, disconnectSession, openCurrentFolder]);
  connectRef.current = connect;

  const { forgetAll } = transfers;
  useEffect(() => {
    mountedRef.current = true;
    const listening = listen<{ connected: boolean; error: string | null }>(
      sftpStatusEvent(sessionId),
      ({ payload }) => {
        if (payload.connected || statusRef.current !== "connected") return;
        loseConnection(payload.error);
      },
    );
    return () => {
      mountedRef.current = false;
      listening.then((unlisten) => unlisten()).catch(() => {});
      disconnectSession();
      connection.closed();
      forgetAll();
    };
  }, [sessionId, connection, loseConnection, disconnectSession, forgetAll]);

  // ── Changes that are done at once ──────────────────────────────────

  /** Run a change and read the folder again, also when it failed: the list may be out of date. */
  const change = useCallback(
    async <T,>(folder: string, work: Promise<T>): Promise<T> => {
      try {
        return await work;
      } finally {
        changed([folder]);
      }
    },
    [changed],
  );

  const mkdir = useCallback(
    (folder: string, name: string) =>
      change(folder, run("mkdir", { path: joinRemotePath(folder, name) })),
    [change, run],
  );

  const createFile = useCallback(
    (folder: string, name: string) =>
      change(folder, guard(createRemoteFile(sessionId, joinRemotePath(folder, name), ""))),
    [change, guard, sessionId],
  );

  const createLink = useCallback(
    (folder: string, name: string, target: string) =>
      change(folder, guard(createRemoteLink(sessionId, target, joinRemotePath(folder, name)))),
    [change, guard, sessionId],
  );

  /** Resolves to the new path. */
  const rename = useCallback(
    async (oldPath: string, newName: string): Promise<string> => {
      const folder = parentPath(oldPath);
      const newPath = joinRemotePath(folder, newName);
      if (newPath === oldPath) return newPath;
      // Many FTP servers replace an existing file without a word
      const { path, entries } = now.current;
      if (folder === path && entries?.some((e) => e.name === newName)) {
        throw new Error(`${newName} already exists.`);
      }
      await change(folder, run("rename", { oldPath, newPath }));
      return newPath;
    },
    [change, now, run],
  );

  /** FTP only: SFTP deletes with a task. A folder has to be empty. */
  const deleteOne = useCallback(
    (entry: FileEntry) =>
      run(entry.kind === "directory" ? "rmdir" : "delete_file", { path: entry.path }),
    [run],
  );

  // ── Reading, SFTP only ─────────────────────────────────────────────

  const readFile = useCallback(
    (path: string) => guard(readRemoteFile(sessionId, path)),
    [guard, sessionId],
  );
  const writeFile = useCallback(
    (path: string, content: string, expectedMtime?: number) =>
      guard(writeRemoteFile(sessionId, path, content, expectedMtime)),
    [guard, sessionId],
  );
  const readImage = useCallback(
    (path: string) => guard(readRemoteImage(sessionId, path)),
    [guard, sessionId],
  );
  const details = useCallback(
    (path: string) => guard(remoteFileDetails(sessionId, path)),
    [guard, sessionId],
  );
  const measure = useCallback(
    (taskId: string, paths: string[]) => guard(measureRemoteFiles(sessionId, taskId, paths)),
    [guard, sessionId],
  );

  /** Names in a remote folder, fresh from the server. */
  const listNames = useCallback(
    async (folder: string) => new Set((await listFolder(folder)).map((e) => e.name)),
    [listFolder],
  );

  return {
    ...transfers,
    status,
    connectionError,
    sessionId,
    protocol,
    home,
    browser,
    listError,
    elsewhere,
    forgetElsewhere: useCallback(() => setElsewhere(null), []),
    connect,
    openCurrentFolder,
    refresh,
    changed,
    mkdir,
    createFile,
    createLink,
    rename,
    deleteOne,
    readFile,
    writeFile,
    readImage,
    details,
    measure,
    listNames,
  };
}

export type FileManagerSession = ReturnType<typeof useFileManager>;

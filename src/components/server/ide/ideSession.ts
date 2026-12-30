import { createContext, useContext } from "react";
import { useStore } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { IDisposable } from "monaco-editor";
import { toast } from "sonner";
import { askFileConflict, askUnsaved, confirmAction } from "@/lib/confirm";
import { toastError } from "@/lib/errors";
import {
  createRemoteFile,
  deleteRemoteFolder,
  isFileConflict,
  isSessionLost,
  readRemoteFile,
  runRemoteCommand,
  sftpStatusEvent,
  shellQuote,
  writeRemoteFile,
  type CommandResult,
  type RemoteFile,
} from "@/lib/remoteFiles";
import { resolveServerAuth } from "@/lib/serverAuth";
import { serverErrorText } from "@/lib/serverErrors";
import { connectionReporter } from "@/lib/serverSessionActivity";
import { createIdeAgentStore, type IdeAgentState } from "@/stores/ideAgentStore";
import { baseName, createIdeStore, isWithin, type IdeState } from "@/stores/ideStore";
import { useSettingsStore } from "@/stores/settingsStore";
import type { ServerCredentialRow } from "@/types/db";
import type { FileEntry } from "@/types/server";

export type IdeSession = ReturnType<typeof createIdeSession>;

type Monaco = typeof import("monaco-editor");

const MODEL_SCHEME = "badami-ide";

/** Monaco address of a file. The session is part of it, so two servers never share a model. */
export const modelUri = (sessionId: string, path: string) =>
  `${MODEL_SCHEME}://${sessionId}/${encodeURIComponent(path)}`;

const normalizeEol = (text: string) => text.replace(/\r\n?/g, "\n");
/** Monaco uses one kind of line ending per file, so those differences don't count. */
const sameText = (a: string, b: string) => a === b || normalizeEol(a) === normalizeEol(b);

/**
 * One IDE tab: its connections, open files, and agent. Nothing in here is
 * shared with other sessions, not even with one on the same server.
 */
export function createIdeSession(id: string, initialServer: ServerCredentialRow) {
  let server = initialServer;
  const sftpId = `ide-${id}`;
  const sshId = `ide-ssh-${id}`;
  const folderSetting = `ide_workdir_${server.id}`;
  const lastFolder = useSettingsStore.getState().getSetting(folderSetting);
  const store = createIdeStore();
  if (lastFolder.startsWith("/")) store.setState({ workingDir: lastFolder });
  const get = store.getState;
  const findTab = (path: string) => get().tabs.find((t) => t.path === path);

  // ── Connections ───────────────────────────────────────────────────

  const reporter = connectionReporter(id, () => server);

  let alive = false;
  let stopListening = () => {};
  let connecting: Promise<void> | null = null;
  /** Counts SFTP connections, to tell a stale failure from a new one */
  let connection = 0;
  /** The shell connection, open or being opened */
  let shell: Promise<void> | null = null;

  const closeConnections = () => {
    invoke("sftp_disconnect", { sessionId: sftpId }).catch(() => {});
    invoke("ssh_disconnect", { sessionId: sshId }).catch(() => {});
  };

  async function open(command: "sftp_connect" | "ssh_connect", extra: Record<string, unknown>) {
    if (!alive) throw new Error("The session was closed");
    const auth = await resolveServerAuth(server);
    await invoke(command, {
      host: server.host,
      port: server.port ?? 22,
      username: server.username ?? "root",
      ...auth,
      keepaliveSecs:
        Number(useSettingsStore.getState().getSetting("ssh_keepalive_interval", "30")) || 30,
      ...extra,
    });
    if (!alive) {
      // The tab was closed while this was connecting.
      closeConnections();
      throw new Error("The session was closed");
    }
  }

  function openShell(): Promise<void> {
    if (!shell) {
      const attempt = open("ssh_connect", { sessionId: sshId, cols: 80, rows: 24 });
      shell = attempt;
      attempt.catch(() => {
        if (shell === attempt) shell = null;
      });
    }
    return shell;
  }

  /** Connect or reconnect. Calls made while one is running share it. */
  function connect(): Promise<void> {
    connecting ??= (async () => {
      const again = get().connectedOnce;
      if (alive) reporter.started(again);
      store.setState((s) => ({ status: s.connectedOnce ? "reconnecting" : "connecting" }));
      try {
        await open("sftp_connect", { sessionId: sftpId });
        connection++;
        store.setState({ status: "connected", connectionError: null, connectedOnce: true });
        reporter.connected();
        // Files work without the shell. Whatever needs it tries again and reports why.
        openShell().catch(() => {});
      } catch (err) {
        store.setState({ status: "disconnected", connectionError: err });
        if (alive) reporter.failed(err, again, () => void connect().catch(() => {}));
        throw err;
      } finally {
        connecting = null;
      }
    })();
    return connecting;
  }

  /** Run an SFTP call, reconnecting once when the connection turns out to be gone. */
  async function withSftp<T>(call: () => Promise<T>): Promise<T> {
    if (get().status !== "connected") await connect();
    const used = connection;
    try {
      return await call();
    } catch (err) {
      if (!isSessionLost(err)) throw err;
      if (used === connection) await connect();
      return call();
    }
  }

  async function exec(command: string): Promise<CommandResult> {
    const used = openShell();
    await used;
    try {
      return await runRemoteCommand(sshId, command);
    } catch (err) {
      if (isSessionLost(err) && shell === used) shell = null;
      throw err;
    }
  }

  /** Run a command that changes nothing, so it can safely run again after a lost connection. */
  async function query(command: string): Promise<CommandResult> {
    try {
      return await exec(command);
    } catch (err) {
      if (!isSessionLost(err)) throw err;
      return exec(command);
    }
  }

  /** Start the session. `stop` undoes it. */
  function start() {
    alive = true;
    const listeners = [
      listen<{ connected: boolean; error: string | null }>(sftpStatusEvent(sftpId), (event) => {
        if (event.payload.connected || connecting || get().status !== "connected") return;
        connect().catch(() => {});
      }),
      listen<string>(`ssh-status-${sshId}`, (event) => {
        if (event.payload !== "connected") shell = null;
      }),
    ];
    stopListening = () => {
      for (const listener of listeners) listener.then((stop) => stop()).catch(() => {});
    };
    connect().catch(() => {});
  }

  function stop() {
    alive = false;
    reporter.closed();
    shell = null;
    stopListening();
    agent.getState().stop();
    closeConnections();
    disposeModels(() => true);
    modelListener?.dispose();
    modelListener = null;
  }

  // ── Editor text ───────────────────────────────────────────────────

  let monaco: Monaco | null = null;
  let modelListener: IDisposable | null = null;
  let resolveMonaco: (value: Monaco) => void;
  const monacoReady = new Promise<Monaco>((resolve) => (resolveMonaco = resolve));

  const isOwnModel = (uri: { scheme: string; authority: string }) =>
    uri.scheme === MODEL_SCHEME && uri.authority === id;

  /** Keep the tabs in step with their Monaco models. Call before the first model is made. */
  function attachMonaco(instance: Monaco) {
    if (modelListener) return;
    monaco = instance;
    modelListener = instance.editor.onDidCreateModel((model) => {
      if (!isOwnModel(model.uri)) return;
      const path = model.uri.path.slice(1);
      model.onDidChangeContent(() => {
        // Keeps the line endings and byte order mark of the file
        const text = model.getValue(instance.editor.EndOfLinePreference.TextDefined, true);
        get().updateContent(path, text);
      });
    });
    resolveMonaco(instance);
  }

  function disposeModels(unused: (path: string) => boolean) {
    for (const model of monaco?.editor.getModels() ?? []) {
      if (isOwnModel(model.uri) && unused(model.uri.path.slice(1))) model.dispose();
    }
  }

  // A closed file must not come back with its discarded text.
  store.subscribe((s, previous) => {
    if (s.tabs === previous.tabs || s.tabs.length > previous.tabs.length) return;
    const open = new Set(s.tabs.map((t) => t.path));
    if (previous.tabs.some((t) => !open.has(t.path))) disposeModels((path) => !open.has(path));
  });

  /** Replace the text of an open file as one step that undo can take back. */
  function replaceText(instance: Monaco, path: string, text: string) {
    const tab = findTab(path);
    if (!tab) throw new Error(`${baseName(path)} was closed`);
    const uri = instance.Uri.parse(modelUri(id, path));
    const model =
      instance.editor.getModel(uri) ??
      instance.editor.createModel(tab.content, tab.language, uri);
    model.pushStackElement();
    // The model keeps a byte order mark on its own.
    const edit = { range: model.getFullModelRange(), text: text.replace(/^\uFEFF/, "") };
    model.pushEditOperations([], [edit], () => null);
    model.pushStackElement();
  }

  /** Show the server's version in an open tab. */
  async function loadServerVersion(path: string, file: RemoteFile) {
    const tab = findTab(path);
    if (!tab) return;
    if (!sameText(tab.content, file.content)) replaceText(await monacoReady, path, file.content);
    const loaded = findTab(path);
    if (loaded) get().markSaved(path, loaded.content, file.mtime);
  }

  // ── Opening and saving ────────────────────────────────────────────

  const reads = new Map<string, Promise<RemoteFile>>();
  let lastOpen = 0;

  /** Read a file. A double click asks three times, so running reads are shared. */
  function readFile(path: string): Promise<RemoteFile> {
    let read = reads.get(path);
    if (!read) {
      read = withSftp(() => readRemoteFile(sftpId, path)).finally(() => reads.delete(path));
      reads.set(path, read);
    }
    return read;
  }

  /** Bring an open file up to date, unless it has edits of its own. */
  async function refreshFile(path: string) {
    const before = findTab(path);
    if (!before || before.isDirty) return;
    const file = await withSftp(() => readRemoteFile(sftpId, path));
    const now = findTab(path);
    // Edited or saved in the meantime: what was read is out of date.
    if (!now || now.isDirty || now.saving || now.originalContent !== before.originalContent) return;
    await loadServerVersion(path, file);
  }

  /** Open a file, or show its tab. Only the file asked for last gets shown. */
  async function openFile(path: string, preview = false): Promise<void> {
    const request = ++lastOpen;
    if (findTab(path)) {
      store.setState({ openingPath: null });
      if (!preview) get().promoteTab(path);
      get().setActiveFile(path);
      // Failing is fine: the tab keeps its text and saving checks for changes.
      await refreshFile(path).catch(() => {});
      return;
    }
    store.setState({ openingPath: path });
    try {
      const file = await readFile(path);
      if (request === lastOpen && alive) get().openFile(path, file, preview);
    } catch (err) {
      if (request !== lastOpen || !alive) return;
      toastError(`Couldn't open ${baseName(path)}`, serverErrorText(err), () =>
        void openFile(path, preview),
      );
    } finally {
      if (request === lastOpen) store.setState({ openingPath: null });
    }
  }

  const saves = new Map<string, Promise<boolean>>();

  /** Save one file to its own path. False when it wasn't saved, and the user knows why. */
  function saveFile(path: string): Promise<boolean> {
    let running = saves.get(path);
    if (!running) {
      running = writeTab(path).finally(() => {
        saves.delete(path);
        get().setSaving(path, false);
      });
      saves.set(path, running);
    }
    return running;
  }

  async function writeTab(path: string): Promise<boolean> {
    const tab = findTab(path);
    if (!tab?.isDirty) return true;
    get().setSaving(path, true);
    const { content } = tab;
    let expectedMtime: number | undefined = tab.mtime;
    while (true) {
      try {
        const { mtime } = await withSftp(() =>
          writeRemoteFile(sftpId, path, content, expectedMtime),
        );
        get().markSaved(path, content, mtime);
        return true;
      } catch (err) {
        if (!isFileConflict(err)) {
          toastError(`Couldn't save ${tab.name}`, serverErrorText(err), () => void saveFile(path));
          return false;
        }
      }

      let current: RemoteFile | null = null;
      let readError: unknown;
      try {
        current = await withSftp(() => readRemoteFile(sftpId, path));
      } catch (err) {
        readError = err;
      }
      if (current?.content === content) {
        // An earlier attempt did arrive before its connection dropped.
        get().markSaved(path, content, current.mtime);
        return true;
      }
      const answer = await askFileConflict(tab.name);
      if (answer === "cancel") return false;
      if (answer === "reload") {
        if (current) await loadServerVersion(path, current);
        else toastError(`Couldn't reload ${tab.name}`, serverErrorText(readError));
        return false;
      }
      // Overwrites the version the question was about. A newer one asks again.
      expectedMtime = current?.mtime;
    }
  }

  let askingToLeave = false;

  /** Offer to save edits before these files close. False keeps them open. */
  async function confirmLeave(paths = get().tabs.map((t) => t.path)): Promise<boolean> {
    const dirty = paths.map(findTab).filter((t) => t?.isDirty);
    if (dirty.length === 0) return true;
    if (askingToLeave) return false;
    askingToLeave = true;
    try {
      const answer = await askUnsaved(
        dirty.length === 1 ? dirty[0]!.name : `${dirty.length} files`,
      );
      if (answer !== "save") return answer === "discard";
      for (const { path } of dirty.map((t) => t!)) {
        // Again when something was typed during the save
        while (findTab(path)?.isDirty) if (!(await saveFile(path))) return false;
      }
      return true;
    } finally {
      askingToLeave = false;
    }
  }

  async function closeFiles(paths: string[]) {
    if (await confirmLeave(paths)) get().closeTabs(paths);
  }

  function openFolder(dir: string) {
    store.setState({ workingDir: dir });
    void useSettingsStore.getState().saveSetting(folderSetting, dir);
  }

  /** Leave the current folder. The agent stops with it, since its panel goes away. */
  async function leaveFolder() {
    if (!(await confirmLeave())) return;
    agent.getState().stop();
    get().closeTabs(get().tabs.map((t) => t.path));
    store.setState({ workingDir: null });
  }

  // ── Files and folders ─────────────────────────────────────────────

  async function listDir(path: string): Promise<FileEntry[]> {
    const items = await withSftp(() =>
      invoke<FileEntry[]>("sftp_list_dir", { sessionId: sftpId, path }),
    );
    return items.sort((a, b) =>
      a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "directory" ? -1 : 1,
    );
  }

  /** The folder to pick from first: the last one, or else where the shell starts. */
  async function initialDir(): Promise<string> {
    const last = useSettingsStore.getState().getSetting(folderSetting);
    return last.startsWith("/") ? last : homeDir();
  }

  /** Folder the shell starts in, or the root when there is no shell. */
  async function homeDir(): Promise<string> {
    const home = await query("pwd")
      .then((r) => r.stdout.trim())
      .catch(() => "");
    return home.startsWith("/") ? home : "/";
  }

  async function assertNameFree(dir: string, name: string) {
    if ((await listDir(dir)).some((e) => e.name === name)) {
      throw new Error(`${name} already exists in this folder.`);
    }
  }

  const childPath = (dir: string, name: string) => `${dir.replace(/\/$/, "")}/${name}`;
  const openFilesIn = (path: string) => get().tabs.filter((t) => isWithin(t.path, path));
  const savesIn = (path: string) => Promise.all(openFilesIn(path).map((t) => saves.get(t.path)));

  async function createFile(path: string, content: string) {
    await withSftp(() => createRemoteFile(sftpId, path, content));
    get().refreshTree();
  }

  async function createFolder(dir: string, name: string) {
    await assertNameFree(dir, name);
    await withSftp(() =>
      invoke("sftp_mkdir", { sessionId: sftpId, path: childPath(dir, name) }),
    );
  }

  /** Rename a file or folder. Open files keep their edits and follow the new name. */
  async function renameEntry(path: string, dir: string, name: string) {
    await assertNameFree(dir, name);
    await savesIn(path);
    const newPath = childPath(dir, name);
    await withSftp(() =>
      invoke("sftp_rename", { sessionId: sftpId, oldPath: path, newPath }),
    );
    get().renamePath(path, newPath);
  }

  /** Delete after asking. False when the user kept it. */
  async function deleteEntry(entry: FileEntry): Promise<boolean> {
    const isFolder = entry.kind === "directory";
    const unsaved = openFilesIn(entry.path).filter((t) => t.isDirty).length;
    const confirmed = await confirmAction({
      title: `Delete ${entry.name}?`,
      description: [
        `${entry.path} on ${server.name} will be deleted${isFolder ? " with everything in it" : ""}. This can't be undone.`,
        unsaved > 0 &&
          (isFolder
            ? `Unsaved changes in ${unsaved} open file${unsaved === 1 ? "" : "s"} will be lost too.`
            : "Your unsaved changes to it will be lost too."),
      ]
        .filter(Boolean)
        .join("\n"),
      confirmLabel: isFolder ? "Delete folder" : "Delete file",
      destructive: true,
    });
    if (!confirmed) return false;
    await savesIn(entry.path);
    await withSftp(() =>
      isFolder
        ? deleteRemoteFolder(sftpId, entry.path)
        : invoke<void>("sftp_delete_file", { sessionId: sftpId, path: entry.path }),
    );
    get().closeTabs(openFilesIn(entry.path).map((t) => t.path));
    return true;
  }

  // ── Agent ─────────────────────────────────────────────────────────

  const agent = createIdeAgentStore({
    serverName: () => server.name,
    workingDir: () => get().workingDir ?? "/",
    activeFile: () => {
      const { activeFile } = get();
      const tab = activeFile ? findTab(activeFile) : undefined;
      return tab ? { path: tab.path, content: tab.content } : null;
    },
    listDir,
    query,
    createFile,

    /** What the user sees: unsaved edits when there are any, otherwise the server's version. */
    readText: async (path) => {
      const tab = findTab(path);
      if (tab?.isDirty) return tab.content;
      return (await withSftp(() => readRemoteFile(sftpId, path))).content;
    },

    runCommand: async (command, dir) => {
      try {
        return await exec(`cd ${shellQuote(dir)} || exit 1\n${command}`);
      } finally {
        // The command may have changed anything.
        get().refreshTree();
        const { activeFile } = get();
        if (activeFile) refreshFile(activeFile).catch(() => {});
      }
    },

    applyEdit: async ({ path, base, content }) => {
      const open = findTab(path);
      if (open && !open.isDirty) await refreshFile(path);
      else if (!open) get().openFile(path, await withSftp(() => readRemoteFile(sftpId, path)));
      const instance = await monacoReady;
      const tab = findTab(path);
      if (!tab) throw new Error(`${baseName(path)} was closed`);
      get().setActiveFile(path);
      if (!sameText(tab.content, base)) return false;
      replaceText(instance, path, content);
      return true;
    },
  });

  return {
    id,
    store,
    agent,
    setServer: (row: ServerCredentialRow) => {
      server = row;
    },
    serverName: () => server.name,
    start,
    stop,
    connect,
    query,
    attachMonaco,
    openFile,
    saveFile,
    confirmLeave,
    closeFiles,
    openFolder,
    leaveFolder,
    listDir,
    initialDir,
    homeDir,
    createFile: (dir: string, name: string) => createFile(childPath(dir, name), ""),
    createFolder,
    renameEntry,
    deleteEntry,
    copyPath: (text: string) =>
      navigator.clipboard.writeText(text).then(
        () => toast.success("Path copied"),
        (err) => toastError("Couldn't copy the path", err),
      ),
  };
}

export const IdeSessionContext = createContext<IdeSession | null>(null);

export function useIdeSession(): IdeSession {
  const session = useContext(IdeSessionContext);
  if (!session) throw new Error("useIdeSession needs an IdeSessionContext");
  return session;
}

export const useIdeStore = <T,>(selector: (state: IdeState) => T): T =>
  useStore(useIdeSession().store, selector);

export const useIdeAgent = <T,>(selector: (state: IdeAgentState) => T): T =>
  useStore(useIdeSession().agent, selector);

import { createElement, useEffect, useRef, useState } from "react";
import { Copy, Link, Scissors } from "lucide-react";
import { toast } from "sonner";
import type { FileEditor } from "@/hooks/useFileEditor";
import type { FileManagerSession } from "@/hooks/useFileManager";
import { toastError } from "@/lib/errors";
import { baseName, isSessionLost, isWithin, joinRemotePath, normalizePath, parentPath } from "@/lib/remoteFiles";
import { explainRefusal, serverErrorText } from "@/lib/serverErrors";
import type { ServerCredentialRow } from "@/types/db";
import type { FileEntry, FileTask, FileTaskResult } from "@/types/server";
import { setFileClipboard, useFileClipboard } from "./clipboard";
import { isArchive, isImage } from "./format";
import { freeLocalPaths } from "./localNames";
import { whyProtected } from "./protectedPaths";
import type { ExternalEditor } from "./useExternalEditor";

/** What the user is asked or shown. One at a time. */
export type FileDialogState =
  | { type: "newFile" | "newFolder" | "link" | "downloadUrl"; folder: string }
  | { type: "rename" | "extract"; entry: FileEntry }
  | { type: "image" | "text"; entry: FileEntry }
  | { type: "cannotOpen"; entry: FileEntry; reason: string }
  | { type: "delete" | "compress" | "permissions" | "properties"; entries: FileEntry[] };

export type ConflictAnswer = "replace" | "keepBoth" | "skip";

/** Names that are taken, and a task that waits for what to do with them */
export interface PendingConflict {
  task: FileTask;
  names: string;
  answer: (answer: ConflictAnswer | null) => void;
}

const MAX_PREVIEW = 1024 * 1024;

/** The first copy says where it can go, the next ones don't have to */
let toldAboutPaste = false;

export function useFileActions(
  fm: FileManagerSession,
  editor: FileEditor,
  external: ExternalEditor,
  server: ServerCredentialRow,
) {
  const { browser } = fm;
  const ssh = fm.protocol === "sftp";
  const [dialog, setDialog] = useState<FileDialogState | null>(null);
  const [conflicts, setConflicts] = useState<PendingConflict[]>([]);
  /** What is running on an entry, by path */
  const [busy, setBusy] = useState<Record<string, string>>({});
  const busyRef = useRef(new Set<string>());

  const showError = (title: string, err: unknown) => {
    // The page says that the connection is lost
    if (isSessionLost(err)) return;
    const { text, raw } = explainRefusal(err, { username: server.username, action: "read" });
    toastError(title, raw && !text.includes(raw) ? `${text}\n${raw}` : text);
  };

  /** Run something on one entry, once at a time. */
  const whileBusy = async (path: string, label: string, action: () => Promise<unknown>) => {
    if (busyRef.current.has(path)) return;
    busyRef.current.add(path);
    setBusy((prev) => ({ ...prev, [path]: label }));
    try {
      await action();
    } finally {
      busyRef.current.delete(path);
      setBusy(({ [path]: _done, ...rest }) => rest);
    }
  };

  /** Files that have another path now stay open where they are. */
  const follow = (from: string, to: string) => {
    editor.follow(from, to);
    external.follow(from, to);
  };

  // ── Work on the server ─────────────────────────────────────────────

  const askConflict = (task: FileTask, names: string) =>
    new Promise<ConflictAnswer | null>((resolve) => {
      const pending: PendingConflict = {
        task,
        names,
        answer: (answer) => {
          setConflicts((prev) => prev.filter((c) => c !== pending));
          resolve(answer);
        },
      };
      setConflicts((prev) => [...prev, pending]);
    });

  /** Run a task and ask what to do with names that are taken. Null when it didn't happen. */
  const perform = async (task: FileTask): Promise<FileTaskResult | null> => {
    let result = await fm.runTask(task);
    while (result && "exists" in result) {
      const answer = await askConflict(task, result.exists);
      if (!answer) return null;
      task = task.kind === "downloadUrl" ? { ...task, replace: true } : ({ ...task, conflict: answer } as FileTask);
      result = await fm.runTask(task);
    }
    if (!result) return null;
    // What is new here is shown, once the folder has been read again
    const made = result.created[0];
    if (made && parentPath(made) === browser.now.current.path) browser.reveal(made);
    if (task.kind === "delete") {
      editor.drop(task.paths);
      external.drop(task.paths);
    } else if (task.kind === "move") {
      for (const path of task.paths) {
        const moved = joinRemotePath(task.toDir, baseName(path));
        if (result.created.includes(moved)) follow(path, moved);
      }
    }
    return result;
  };
  const performRef = useRef(perform);
  performRef.current = perform;
  const { onRetryTask } = fm;
  useEffect(() => onRetryTask((task) => void performRef.current(task)), [onRetryTask]);

  /** Say why these can't be changed. False when they can. */
  const refuse = (paths: string[], what: string): boolean => {
    for (const path of paths) {
      const reason = whyProtected(path, fm.home);
      if (!reason) continue;
      toast.error(`${baseName(path)} can't be ${what}`, { description: reason });
      return true;
    }
    return false;
  };

  /** Copy or move into a folder. */
  const transfer = async (kind: "copy" | "move", all: string[], toDir: string) => {
    // Moving something to where it is changes nothing.
    const paths = kind === "move" ? all.filter((path) => parentPath(path) !== toDir) : all;
    if (paths.length === 0) {
      toast.info("Nothing to move", { description: `These items are in ${toDir} already.` });
      return null;
    }
    if (kind === "move" && refuse(paths, "moved")) return null;
    const own = paths.find((path) => isWithin(toDir, path));
    if (own) {
      toast.error(`${baseName(own)} can't be ${kind === "copy" ? "copied" : "moved"} into itself`, {
        description: "Choose a folder outside of it.",
      });
      return null;
    }
    const duplicate = kind === "copy" && paths.every((path) => parentPath(path) === toDir);
    return perform({ kind, paths, toDir, conflict: duplicate ? "keepBoth" : "fail" });
  };

  const paste = async (toDir = browser.path) => {
    const { clipboard } = useFileClipboard.getState();
    if (!clipboard || clipboard.serverId !== server.id) return;
    const paths = clipboard.entries.map((e) => e.path);
    const result = await transfer(clipboard.mode === "cut" ? "move" : "copy", paths, toDir);
    // What was cut is gone from where it was
    if (result && clipboard.mode === "cut" && useFileClipboard.getState().clipboard === clipboard) {
      setFileClipboard(null);
    }
  };

  const toClipboard = (mode: "copy" | "cut", entries: FileEntry[]) => {
    if (mode === "cut" && refuse(entries.map((e) => e.path), "moved")) return;
    setFileClipboard({ serverId: server.id, mode, entries });
    if (toldAboutPaste) return;
    toldAboutPaste = true;
    const what = entries.length === 1 ? entries[0].name : `${entries.length} items`;
    toast.success(`${mode === "copy" ? "Copied" : "Cut"} ${what}`, {
      description: "Paste it in any folder of this server",
      icon: createElement(mode === "copy" ? Copy : Scissors),
    });
  };

  // ── Opening ────────────────────────────────────────────────────────

  const navigate = (target: string, select?: string) => {
    const path = normalizePath(target.replace(/^~(?=\/|$)/, fm.home ?? "~"), browser.path);
    browser.navigateTo(path, select).catch((err) => {
      if (/no such file/i.test(serverErrorText(err)) && !isSessionLost(err)) {
        toast.warning(`Nothing is at ${path}`, { description: `You are still in ${browser.now.current.path}` });
      } else showError(`Couldn't open ${path}`, err);
      // The folder may be gone, so the list is out of date.
      fm.changed([parentPath(path)]);
    });
  };

  const travel = (by: -1 | 1) =>
    void browser.travel(by).catch((err) => showError("Couldn't open that folder", err));

  /** Open a file in the editor. The server decides whether it is text. */
  const edit = (entry: FileEntry, line?: number) =>
    whileBusy(entry.path, "Opening", () => editor.open(entry.path, line)).catch((err) => {
      const reason = serverErrorText(err);
      if (/too large|isn't a UTF-8 text file/.test(reason)) {
        setDialog({ type: "cannotOpen", entry, reason });
        return;
      }
      showError(`Couldn't open ${entry.name}`, err);
      fm.changed([parentPath(entry.path)]);
    });

  const preview = (entry: FileEntry) => {
    if (isImage(entry.name)) {
      setDialog({ type: "image", entry });
      return;
    }
    if (entry.size > MAX_PREVIEW) {
      setDialog({ type: "cannotOpen", entry, reason: `${entry.name} is too large to preview. The limit is 1 MB.` });
      return;
    }
    setDialog({ type: "text", entry });
  };

  const openFile = (entry: FileEntry, line?: number) => {
    if (!ssh) {
      setDialog({
        type: "cannotOpen",
        entry,
        reason: "Files on an FTP server can't be edited in Badami.",
      });
    } else if (line === undefined && isImage(entry.name)) preview(entry);
    else if (line === undefined && isArchive(entry.name)) setDialog({ type: "extract", entry });
    else void edit(entry, line);
  };

  /** Where a link leads. Null, with a message, when it leads nowhere. */
  const followLink = async (entry: FileEntry) => {
    const details = await fm.details(entry.path);
    if (details.targetKind) return details;
    toast.error(`${entry.name} is a broken link`, {
      description: `It points to ${details.linkTarget ?? "a path"}, which isn't there.`,
    });
    return null;
  };

  const open = (entry: FileEntry, line?: number) => {
    if (entry.kind === "directory") navigate(entry.path);
    else if (entry.kind === "file") openFile(entry, line);
    else {
      void whileBusy(entry.path, "Opening", async () => {
        // FTP doesn't tell where a link leads. Only a folder can be opened anyway.
        const details = ssh ? await followLink(entry) : { targetKind: "directory" };
        if (!details) return;
        if (details.targetKind === "directory") await browser.navigateTo(entry.path);
        // Not at once: this entry is still busy.
        else setTimeout(() => openFile(entry, line));
      }).catch((err) => {
        if (ssh || isSessionLost(err)) showError(`Couldn't open ${entry.name}`, err);
        else setDialog({ type: "cannotOpen", entry, reason: `${entry.name} isn't a link to a folder.` });
      });
    }
  };

  // ── Downloads ──────────────────────────────────────────────────────

  const download = async (entries: FileEntry[]) => {
    try {
      const { open: choose, save } = await import("@tauri-apps/plugin-dialog");
      const items: { name: string; remotePath: string; folder: boolean }[] = [];
      for (const entry of entries) {
        const details = ssh && entry.kind === "symlink" ? await followLink(entry) : null;
        if (ssh && entry.kind === "symlink" && !details) continue;
        const folder = (details?.targetKind ?? entry.kind) === "directory";
        // The content of a folder is only found at its real path: links in it are left out.
        const remotePath = (folder && details?.realPath) || entry.path;
        items.push({ name: entry.name, remotePath, folder });
      }
      if (items.length === 0) return;
      let localPaths: string[];
      if (items.length === 1 && !items[0].folder) {
        const path = await save({ defaultPath: items[0].name });
        if (!path) return;
        localPaths = [path];
      } else {
        const folder = await choose({ directory: true, title: "Choose where to save" });
        if (!folder) return;
        localPaths = await freeLocalPaths(folder, items.map((i) => i.name));
      }
      void fm.transferMany(
        items.map(({ remotePath, folder }, i) => ({
          direction: "download",
          localPath: localPaths[i],
          remotePath,
          folder: folder ? "replace" : undefined,
        })),
      );
    } catch (err) {
      showError("Couldn't start the download", err);
    }
  };

  // ── The rest ───────────────────────────────────────────────────────

  const rename = (entry: FileEntry) => {
    if (!refuse([entry.path], "renamed")) setDialog({ type: "rename", entry });
  };

  const renameTo = async (entry: FileEntry, name: string) => {
    const path = await fm.rename(entry.path, name);
    follow(entry.path, path);
    browser.reveal(path);
  };

  const remove = (entries: FileEntry[]) => {
    if (!refuse(entries.map((e) => e.path), "deleted")) setDialog({ type: "delete", entries });
  };

  const copyPaths = (entries: { path: string }[]) => {
    const text = entries.map((e) => e.path).join("\n");
    navigator.clipboard.writeText(text).then(
      () =>
        toast.success(entries.length === 1 ? "Copied the path" : `Copied ${entries.length} paths`, {
          description: entries.length === 1 ? text : undefined,
          icon: createElement(Link),
        }),
      (err) => toastError("Couldn't copy the path", err),
    );
  };

  return {
    dialog,
    setDialog,
    conflict: conflicts.length > 0 ? conflicts[0] : null,
    busy,
    perform,
    transfer,
    paste,
    toClipboard,
    navigate,
    travel,
    open,
    edit,
    preview,
    download,
    rename,
    renameTo,
    remove,
    copyPaths,
  };
}

export type FileActions = ReturnType<typeof useFileActions>;

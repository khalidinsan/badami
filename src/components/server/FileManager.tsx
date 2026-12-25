import { useEffect, useState, useCallback, useRef } from "react";
import { AnimatePresence } from "framer-motion";
import {
  ArrowUp,
  FolderPlus,
  Upload,
  RefreshCw,
  Loader2,
  WifiOff,
  Wifi,
  Home,
  ChevronRight,
  EyeOff,
  Eye,
  FolderOpen,
  FileUp,
  History,
  Terminal,
  Search,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { FileEntryRow } from "./FileEntryRow";
import { TransferQueue } from "./TransferQueue";
import { TransferHistory } from "./TransferHistory";
import { FileSearchPanel } from "./FileSearchPanel";
import { FileEditorModal } from "./FileEditorModal";
import {
  isTransferActive,
  useFileManager,
  type LocalFile,
} from "@/hooks/useFileManager";
import { isDirty, useFileEditor } from "@/hooks/useFileEditor";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import { useTabActive, useTabKeydown } from "@/components/layout/TabActive";
import { confirmAction } from "@/lib/confirm";
import { toastError } from "@/lib/errors";
import { detectClientPlatform } from "@/lib/platform";
import { useUnsavedWork } from "@/lib/quit";
import { isFileConflict } from "@/lib/remoteFiles";
import { openInCodeEditor } from "@/lib/osOpen";
import type { ServerCredentialRow } from "@/types/db";
import type { FileEntry } from "@/types/server";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { useSettingsStore } from "@/stores/settingsStore";
import { useServerSessionStore } from "@/stores/serverSessionStore";
import { classifyConnectionError, serverErrorText } from "@/lib/serverErrors";
import { v4 as uuidv4 } from "uuid";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

interface FileManagerProps {
  server: ServerCredentialRow;
  sessionTabId: string;
  onOpenTerminal?: (path: string) => void;
}

/** A remote file open in the user's code editor. Saving it there uploads it. */
interface WatchedFile {
  watchId: string;
  remotePath: string;
  local: LocalFile;
  /** Version on the server that the local copy is based on. Unknown on FTP. */
  mtime?: number;
  uploading: boolean;
  /** Saved again during the upload */
  changedAgain: boolean;
}

interface PendingUpload {
  folder: string;
  files: LocalFile[];
  /** Names that are taken on the server */
  existing: Set<string>;
}

const showError = (title: string, err: unknown) => toastError(title, serverErrorText(err));

export function FileManager({ server, sessionTabId, onOpenTerminal }: FileManagerProps) {
  const { getSetting } = useSettingsStore();
  const showHidden = getSetting("file_manager_show_hidden", "false") === "true";
  const [showHiddenLocal, setShowHiddenLocal] = useState(showHidden);
  const [selectedEntry, setSelectedEntry] = useState<FileEntry | null>(null);
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [mkdirName, setMkdirName] = useState("");
  const [renameTarget, setRenameTarget] = useState<FileEntry | null>(null);
  const [renameName, setRenameName] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<FileEntry | null>(null);
  /** A create, rename or delete is running */
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [previewContent, setPreviewContent] = useState<string | null>(null);
  const [previewName, setPreviewName] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [pendingUpload, setPendingUpload] = useState<PendingUpload | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const dropZoneRef = useRef<HTMLDivElement>(null);
  const { isActive } = useTabActive();

  const fm = useFileManager({ server });
  const editor = useFileEditor(fm);
  // Always current, for callbacks that outlive a render
  const fmRef = useRef(fm);
  fmRef.current = fm;
  const { connect } = fm;
  const connected = fm.status === "connected";

  // In a timeout, so that StrictMode's extra mount in development doesn't
  // open a second connection.
  useEffect(() => {
    const timer = setTimeout(() => void connect(), 0);
    return () => clearTimeout(timer);
  }, [connect]);

  const setSessionStatus = useServerSessionStore((s) => s.setStatus);
  useEffect(() => setSessionStatus(sessionTabId, fm.status), [setSessionStatus, sessionTabId, fm.status]);

  // ── Files open in the user's code editor ───────────────────────────

  /** By remote path */
  const watchedRef = useRef(new Map<string, WatchedFile>());
  const openingRef = useRef(new Set<string>());
  const uploadTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  /** Saves waiting to be uploaded, for the question before closing */
  const [waitingUploads, setWaitingUploads] = useState(0);

  const uploadWatched = useCallback(async (file: WatchedFile, overwrite = false) => {
    if (file.uploading) {
      file.changedAgain = true;
      return;
    }
    file.uploading = true;
    const { name } = file.local;
    let conflict = false;
    try {
      do {
        file.changedAgain = false;
        const done = await fmRef.current.upload(
          file.local,
          file.remotePath,
          overwrite ? undefined : file.mtime,
        );
        if (!done) return;
        overwrite = false;
        file.mtime = done.version?.mtime;
        toast.success(`Uploaded ${name} to ${server.name}`);
      } while (file.changedAgain);
    } catch (err) {
      conflict = isFileConflict(err);
      if (!conflict) {
        toastError(`Couldn't upload ${name} to ${server.name}`, serverErrorText(err), () =>
          void uploadWatched(file),
        );
      }
    } finally {
      file.uploading = false;
    }
    if (!conflict) return;
    const replace = await confirmAction({
      title: `${name} changed on ${server.name}`,
      description:
        "Someone or something else changed this file since you opened it in your code editor. Overwrite it with your version?",
      confirmLabel: "Overwrite",
      cancelLabel: "Don't upload",
      destructive: true,
    });
    if (replace) void uploadWatched(file, true);
  }, [server.name]);

  useEffect(() => {
    const watched = watchedRef.current;
    const timers = uploadTimersRef.current;
    const listening = listen<{ watch_id: string }>("file-watch-changed", ({ payload }) => {
      const file = [...watched.values()].find((f) => f.watchId === payload.watch_id);
      if (!file) return;
      // Editors can write a file in several steps
      clearTimeout(timers.get(file.watchId));
      timers.set(
        file.watchId,
        setTimeout(() => {
          timers.delete(file.watchId);
          setWaitingUploads(timers.size);
          void uploadWatched(file);
        }, 800),
      );
      setWaitingUploads(timers.size);
    });
    return () => {
      listening.then((unlisten) => unlisten()).catch(() => {});
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      if (watched.size === 0) return;
      for (const { watchId } of watched.values()) {
        invoke("unwatch_file", { watchId }).catch(() => {});
      }
      const names = [...watched.values()].map((f) => f.local.name).join(", ");
      watched.clear();
      toast.info(`Changes to ${names} are no longer uploaded`, {
        description: `The Files session on ${server.name} was closed.`,
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the session ends
  }, []);

  const handleOpenInEditor = async (entry: FileEntry) => {
    if (openingRef.current.has(entry.path)) return;
    openingRef.current.add(entry.path);
    try {
      const open = watchedRef.current.get(entry.path);
      if (open) {
        await openInCodeEditor(open.local.path);
        return;
      }
      const path = await invoke<string>("ensure_temp_dir", { filename: entry.name });
      const done = await fm.download(entry.path, path);
      if (!done) return;
      const watchId = uuidv4();
      // Before the editor opens the file, so that no save is missed
      await invoke("watch_file", { watchId, path });
      watchedRef.current.set(entry.path, {
        watchId,
        remotePath: entry.path,
        local: { path, name: entry.name },
        mtime: done.version?.mtime,
        uploading: false,
        changedAgain: false,
      });
      await openInCodeEditor(path);
      toast.info(`Opened ${entry.name} in your code editor`, {
        description: `Each time you save it, it is uploaded to ${server.name}.`,
      });
    } catch (err) {
      showError(`Couldn't open ${entry.name} in a code editor`, err);
    } finally {
      openingRef.current.delete(entry.path);
    }
  };

  // ── Closing the session ────────────────────────────────────────────

  const setCloseGuard = useServerSessionStore((s) => s.setCloseGuard);
  const hasTransfers = fm.transfers.some(isTransferActive) || waitingUploads > 0;
  useUnsavedWork(hasTransfers ? `the file transfers on ${server.name}` : null);
  const dirtyPaths = editor.tabs.filter(isDirty).map((t) => t.path);
  const closeEditors = editor.close;
  const dirtyKey = dirtyPaths.join("\n");
  useEffect(() => {
    if (!hasTransfers && !dirtyKey) return;
    setCloseGuard(sessionTabId, async () => {
      if (dirtyKey) {
        useServerSessionStore.getState().setActiveTab(sessionTabId);
        if (!(await closeEditors(dirtyKey.split("\n")))) return false;
      }
      return (
        !hasTransfers ||
        confirmAction({
          title: "Stop the running transfers?",
          description: `Files are still being transferred to or from ${server.name}. Closing the session stops them.`,
          confirmLabel: "Stop and close",
          cancelLabel: "Keep open",
          destructive: true,
        })
      );
    });
    return () => setCloseGuard(sessionTabId, null);
  }, [setCloseGuard, sessionTabId, hasTransfers, dirtyKey, closeEditors, server.name]);

  // ── Uploads ────────────────────────────────────────────────────────

  /** Check the files, then upload them or ask first. */
  const prepareUpload = async (paths: string[], alwaysAsk: boolean) => {
    const folder = fm.currentPath;
    try {
      const items = await invoke<(LocalFile & { is_dir: boolean })[]>("inspect_local_paths", { paths });
      const files = items.filter((f) => !f.is_dir);
      const folders = items.filter((f) => f.is_dir);
      if (folders.length > 0) {
        toast.error("Folders can't be uploaded", {
          description: `Skipped ${folders.map((f) => f.name).join(", ")}. Open the folder and choose the files in it.`,
        });
      }
      if (files.length === 0) return;
      const taken = await fm.listNames(folder);
      const existing = new Set(files.map((f) => f.name).filter((name) => taken.has(name)));
      if (alwaysAsk || existing.size > 0) {
        setPendingUpload({ folder, files, existing });
        setUploadOpen(true);
      } else {
        void fm.uploadMany(files, folder);
      }
    } catch (err) {
      showError(`Couldn't check the files in ${folder}`, err);
    }
  };

  const confirmUpload = (files: LocalFile[]) => {
    if (!pendingUpload || !uploadOpen) return;
    setUploadOpen(false);
    void fm.uploadMany(files, pendingUpload.folder);
  };

  const handleUpload = async () => {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({ multiple: true });
      if (selected) await prepareUpload(Array.isArray(selected) ? selected : [selected], false);
    } catch (err) {
      showError("Couldn't choose files", err);
    }
  };

  const handleDrop = (paths: string[]) => {
    if (uploadOpen || paths.length === 0) return;
    if (!connected) {
      toast.error(`Not connected to ${server.name}`, {
        description: "Reconnect, then drop the files again.",
      });
      return;
    }
    void prepareUpload(paths, true);
  };
  const handleDropRef = useRef(handleDrop);
  handleDropRef.current = handleDrop;

  // Every session gets these events; only the visible one may react.
  useEffect(() => {
    if (!isActive) return;
    const listening = getCurrentWebview().onDragDropEvent(({ payload }) => {
      const rect = dropZoneRef.current?.getBoundingClientRect();
      if (!rect || payload.type === "leave") {
        setIsDragging(false);
        return;
      }
      // Tauri calls it physical, but only Windows reports physical pixels.
      const scale = detectClientPlatform() === "windows" ? window.devicePixelRatio : 1;
      const x = payload.position.x / scale;
      const y = payload.position.y / scale;
      const inside = x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
      setIsDragging(inside && payload.type !== "drop");
      if (inside && payload.type === "drop") handleDropRef.current(payload.paths);
    });
    return () => {
      setIsDragging(false);
      listening.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [isActive]);

  // ── Opening files ──────────────────────────────────────────────────

  const handleEditFile = async (entry: FileEntry) => {
    try {
      await editor.open(entry.path);
    } catch (err) {
      showError(`Couldn't open ${entry.name}`, err);
    }
  };

  useTabKeydown((e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "f" && !e.defaultPrevented && connected && server.protocol === "ssh") {
      e.preventDefault();
      setSearchOpen((o) => !o);
    }
  });

  // Filter hidden files
  const entries = fm.entries ?? [];
  const visibleEntries = showHiddenLocal ? entries : entries.filter((e) => !e.is_hidden);

  // Navigation
  const navigate = (path: string) => {
    fm.navigateTo(path).catch((err) => showError(`Couldn't open ${path}`, err));
  };
  const handleNavigate = (entry: FileEntry) => {
    if (entry.kind === "directory" || entry.kind === "symlink") navigate(entry.path);
  };

  // Download via Tauri dialog
  const handleDownload = async (entry: FileEntry) => {
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const localPath = await save({ defaultPath: entry.name });
      if (!localPath) return;
      if (await fm.download(entry.path, localPath)) toast.success(`Downloaded ${entry.name}`);
    } catch (err) {
      showError(`Couldn't download ${entry.name}`, err);
    }
  };

  // Preview (SFTP only, text files < 1MB)
  const handlePreview = async (entry: FileEntry) => {
    if (entry.size > 1024 * 1024) {
      toast.error(`${entry.name} is too large to preview`, {
        description: "The limit is 1 MB. Download the file instead.",
      });
      return;
    }
    try {
      const { content } = await fm.readFile(entry.path);
      setPreviewContent(content);
      setPreviewName(entry.name);
    } catch (err) {
      showError(`Couldn't preview ${entry.name}`, err);
    }
  };

  /** Run a dialog's action. The dialog stays open, with the reason, when it fails. */
  const runDialogAction = async (action: () => Promise<void>, done: string, close: () => void) => {
    if (busy) return;
    setBusy(true);
    setDialogError(null);
    try {
      await action();
      toast.success(done);
      close();
    } catch (err) {
      setDialogError(serverErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  const checkName = (name: string) => {
    if (name.includes("/")) throw new Error("A name can't contain a slash.");
  };

  const openMkdir = () => {
    setMkdirName("");
    setDialogError(null);
    setMkdirOpen(true);
  };
  const openRename = (entry: FileEntry) => {
    setRenameName(entry.name);
    setDialogError(null);
    setRenameTarget(entry);
  };
  const openDelete = (entry: FileEntry) => {
    setDialogError(null);
    setDeleteTarget(entry);
  };

  const handleMkdir = () => {
    const name = mkdirName.trim();
    if (!name) return;
    void runDialogAction(
      async () => {
        checkName(name);
        await fm.mkdir(name);
      },
      `Created ${name}`,
      () => setMkdirOpen(false),
    );
  };

  const handleRename = () => {
    const name = renameName.trim();
    if (!renameTarget || !name) return;
    void runDialogAction(
      async () => {
        checkName(name);
        await fm.rename(renameTarget.path, name);
      },
      `Renamed to ${name}`,
      () => setRenameTarget(null),
    );
  };

  const handleDelete = () => {
    if (!deleteTarget) return;
    const { path, name, kind } = deleteTarget;
    void runDialogAction(
      () => (kind === "directory" ? fm.deleteDir(path) : fm.deleteFile(path)),
      `Deleted ${name}`,
      () => setDeleteTarget(null),
    );
  };

  // Breadcrumb parts
  const pathParts = fm.currentPath.split("/").filter(Boolean);
  const [editingPath, setEditingPath] = useState(false);
  const [pathInput, setPathInput] = useState(fm.currentPath);
  const pathInputRef = useRef<HTMLInputElement>(null);

  // Sync pathInput when currentPath changes externally
  useEffect(() => {
    if (!editingPath) {
      setPathInput(fm.currentPath);
    }
  }, [fm.currentPath, editingPath]);

  const handlePathSubmit = () => {
    const target = pathInput.trim() || "/";
    setEditingPath(false);
    if (target !== fm.currentPath) navigate(target);
  };

  const handlePathKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      handlePathSubmit();
    }
    if (e.key === "Escape") {
      setEditingPath(false);
      setPathInput(fm.currentPath);
    }
  };

  const startEditingPath = () => {
    setEditingPath(true);
    setPathInput(fm.currentPath);
    setTimeout(() => pathInputRef.current?.select(), 0);
  };

  const uploadFiles = pendingUpload?.files ?? [];
  const conflicts = pendingUpload?.existing.size ?? 0;
  const connectionProblem = classifyConnectionError(fm.connectionError ?? "Not connected.");
  const StatusIcon = fm.status === "connected" ? Wifi : fm.status === "connecting" ? Loader2 : WifiOff;

  return (
    <div className="relative flex h-full flex-col">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border/40 bg-card/50 px-3 py-1.5">
        <div className="flex items-center gap-2">
          <div
            className={cn(
              "flex items-center gap-1.5 text-[11px] font-medium",
              fm.status === "connected"
                ? "text-green-500"
                : fm.status === "connecting"
                  ? "text-yellow-500"
                  : "text-muted-foreground/50",
            )}
          >
            <StatusIcon className={cn("h-3 w-3", fm.status === "connecting" && "animate-spin")} />
            <span className="capitalize">{fm.status}</span>
          </div>
          <span className="text-[11px] text-muted-foreground">
            {server.name} — {server.protocol.toUpperCase()}
          </span>
        </div>
      </div>

      {/* Toolbar */}
      <div className="flex items-center gap-1 border-b border-border/40 bg-card/30 px-2 py-1">
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          onClick={() => fm.navigateUp().catch((e) => showError("Couldn't open the parent folder", e))}
          aria-label="Parent folder"
          title="Parent folder"
          disabled={fm.currentPath === "/" || fm.status !== "connected"}
        >
          <ArrowUp className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          onClick={() => navigate("/")}
          aria-label="Top folder"
          title="Top folder"
          disabled={fm.status !== "connected"}
        >
          <Home className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          onClick={() => fm.refresh().catch((e) => showError("Couldn't refresh the file list", e))}
          aria-label="Refresh"
          title="Refresh"
          disabled={fm.status !== "connected"}
        >
          <RefreshCw className={cn("h-3.5 w-3.5", fm.loading && "animate-spin")} />
        </Button>

        {/* Breadcrumb — click to edit */}
        {editingPath ? (
          <div className="flex flex-1 items-center px-1">
            <Input
              ref={pathInputRef}
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              onKeyDown={handlePathKeyDown}
              onBlur={handlePathSubmit}
              className="h-6 text-xs font-mono"
              autoFocus
            />
          </div>
        ) : (
          <div
            className="flex flex-1 items-center gap-0.5 overflow-hidden px-2 cursor-text rounded hover:bg-muted/30 transition-colors"
            onClick={startEditingPath}
          >
            <button
              className="shrink-0 text-[12px] text-muted-foreground hover:text-foreground"
              onClick={(e) => {
                e.stopPropagation();
                navigate("/");
              }}
            >
              /
            </button>
            {pathParts.map((part, i) => {
              const fullPath = "/" + pathParts.slice(0, i + 1).join("/");
              return (
                <span key={fullPath} className="flex items-center gap-0.5">
                  <ChevronRight className="h-3 w-3 text-muted-foreground/40" />
                  <button
                    className="truncate text-[12px] text-muted-foreground hover:text-foreground"
                    onClick={(e) => {
                      e.stopPropagation();
                      navigate(fullPath);
                    }}
                  >
                    {part}
                  </button>
                </span>
              );
            })}
          </div>
        )}

        {/* Right toolbar */}
        {onOpenTerminal && server.protocol === "ssh" && (
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            onClick={() => onOpenTerminal(fm.currentPath)}
            disabled={fm.status !== "connected"}
            aria-label="Open in Terminal"
          title="Open in Terminal"
          >
            <Terminal className="h-3.5 w-3.5" />
          </Button>
        )}
        {server.protocol === "ssh" && (
          <Button
            variant="ghost"
            size="icon"
            className={cn("h-7 w-7", searchOpen && "text-primary")}
            onClick={() => setSearchOpen(!searchOpen)}
            disabled={fm.status !== "connected"}
            aria-label="Search files (⌘F)"
          title="Search files (⌘F)"
          >
            <Search className="h-3.5 w-3.5" />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          onClick={() => setHistoryOpen(!historyOpen)}
          aria-label="Transfer history"
          title="Transfer history"
        >
          <History className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          onClick={() => setShowHiddenLocal(!showHiddenLocal)}
          aria-label={showHiddenLocal ? "Hide hidden files" : "Show hidden files"}
          title={showHiddenLocal ? "Hide hidden files" : "Show hidden files"}
        >
          {showHiddenLocal ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          onClick={openMkdir}
          disabled={fm.status !== "connected"}
          aria-label="New folder"
          title="New folder"
        >
          <FolderPlus className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          onClick={handleUpload}
          disabled={fm.status !== "connected"}
          aria-label="Upload file"
          title="Upload file"
        >
          <Upload className="h-3.5 w-3.5" />
        </Button>
      </div>

      {/* Lost connection: the files stay visible */}
      {fm.entries && !connected && (
        <div
          role="status"
          className="flex items-center gap-2 border-b border-border/40 bg-yellow-500/10 px-3 py-1.5 text-xs"
        >
          <WifiOff className="h-3.5 w-3.5 shrink-0 text-yellow-500" />
          <span className="min-w-0 flex-1 text-muted-foreground">
            {fm.status === "connecting"
              ? `Reconnecting to ${server.name}...`
              : `${connectionProblem.title}. ${connectionProblem.detail}`}
          </span>
          <Button
            size="sm"
            variant="outline"
            className="h-6 text-xs"
            onClick={() => void connect()}
            disabled={fm.status === "connecting"}
          >
            Reconnect
          </Button>
        </div>
      )}

      {/* File list — drop zone */}
      <div
        ref={dropZoneRef}
        className={cn(
          "flex-1 overflow-hidden relative",
          isDragging && "ring-2 ring-inset ring-primary/50 bg-primary/5",
        )}
      >
        {isDragging && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-primary/5 pointer-events-none">
            <FileUp className="mb-2 h-8 w-8 text-primary/60" />
            <p className="text-sm font-medium text-primary/80">
              Drop files to upload to {fm.currentPath} on {server.name}
            </p>
          </div>
        )}
        <ScrollArea className="h-full">
        {!fm.entries ? (
          fm.status === "disconnected" ? (
            <ErrorState
              title={connectionProblem.title}
              error={connectionProblem.detail}
              onRetry={() => void connect()}
            />
          ) : fm.listError ? (
            <ErrorState
              title={`Couldn't open ${fm.currentPath}`}
              error={serverErrorText(fm.listError)}
              onRetry={() => void fm.openCurrentFolder()}
            />
          ) : (
            <LoadingState label={connected ? "Loading files..." : `Connecting to ${server.name}...`} />
          )
        ) : visibleEntries.length === 0 ? (
          <EmptyState
            icon={FolderOpen}
            title="Empty folder"
            description={
              entries.length > 0
                ? `${entries.length} hidden ${entries.length === 1 ? "item" : "items"}. Use the eye button to show ${entries.length === 1 ? "it" : "them"}.`
                : "Drop files here to upload them."
            }
          />
        ) : (
          <div className="p-1.5">
            {visibleEntries.map((entry) => (
              <FileEntryRow
                key={entry.path}
                entry={entry}
                selected={selectedEntry?.path === entry.path}
                onNavigate={handleNavigate}
                onSelect={setSelectedEntry}
                onRename={openRename}
                onDelete={openDelete}
                onDownload={handleDownload}
                onPreview={server.protocol === "ssh" ? handlePreview : undefined}
                onOpenInEditor={handleOpenInEditor}
                onEditFile={server.protocol === "ssh" ? handleEditFile : undefined}
              />
            ))}
          </div>
        )}
      </ScrollArea>

        {/* Search panel — absolute overlay */}
        <AnimatePresence>
          {searchOpen && server.protocol === "ssh" && (
            <FileSearchPanel
              sessionId={fm.sessionId}
              currentPath={fm.currentPath}
              onOpenFile={handleEditFile}
              onNavigate={(path) => {
                navigate(path);
                setSearchOpen(false);
              }}
              onClose={() => setSearchOpen(false)}
            />
          )}
        </AnimatePresence>
      </div>

      {/* Transfer queue */}
      {fm.transfers.length > 0 && (
        <TransferQueue
          transfers={fm.transfers}
          onClear={fm.clearFinishedTransfers}
          onCancel={fm.cancelTransfer}
          onRetry={(item) => void fm.retryTransfer(item)}
        />
      )}

      {/* Transfer history */}
      <TransferHistory
        serverId={server.id}
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
      />

      {/* Mkdir dialog */}
      <AlertDialog open={mkdirOpen} onOpenChange={(o) => !busy && setMkdirOpen(o)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>New Folder</AlertDialogTitle>
            <AlertDialogDescription>
              Create a new folder in {fm.currentPath}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input
            autoFocus
            value={mkdirName}
            onChange={(e) => setMkdirName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleMkdir()}
            placeholder="Folder name"
          />
          {dialogError && (
            <p role="alert" className="text-xs text-destructive">
              {dialogError}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button onClick={handleMkdir} disabled={busy || !mkdirName.trim()}>
              {busy ? "Creating..." : "Create"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Rename dialog */}
      <AlertDialog open={!!renameTarget} onOpenChange={(o) => !o && !busy && setRenameTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Rename</AlertDialogTitle>
            <AlertDialogDescription>
              Rename &quot;{renameTarget?.name}&quot;
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input
            autoFocus
            value={renameName}
            onChange={(e) => setRenameName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleRename()}
            placeholder="New name"
          />
          {dialogError && (
            <p role="alert" className="text-xs text-destructive">
              {dialogError}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button onClick={handleRename} disabled={busy || !renameName.trim()}>
              {busy ? "Renaming..." : "Rename"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete dialog */}
      <AlertDialog open={!!deleteTarget} onOpenChange={(o) => !o && !busy && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleteTarget?.kind === "directory" ? "folder" : "file"}</AlertDialogTitle>
            <AlertDialogDescription>
              Delete <span className="font-mono text-foreground">{deleteTarget?.path}</span> from{" "}
              {server.name}? This can&apos;t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {dialogError && (
            <p role="alert" className="text-xs text-destructive">
              {dialogError}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button variant="destructive" onClick={handleDelete} disabled={busy}>
              {busy ? "Deleting..." : "Delete"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Preview dialog */}
      <AlertDialog open={previewContent !== null} onOpenChange={(o) => !o && setPreviewContent(null)}>
        <AlertDialogContent className="max-w-2xl max-h-[80vh]">
          <AlertDialogHeader>
            <AlertDialogTitle className="font-mono text-sm">{previewName}</AlertDialogTitle>
          </AlertDialogHeader>
          <ScrollArea className="max-h-[60vh]">
            <pre className="whitespace-pre-wrap break-all rounded-lg bg-muted/50 p-4 text-xs font-mono">
              {previewContent}
            </pre>
          </ScrollArea>
          <AlertDialogFooter>
            <AlertDialogCancel>Close</AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Upload confirmation */}
      <AlertDialog open={uploadOpen} onOpenChange={setUploadOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {conflicts > 0
                ? conflicts === 1
                  ? "1 file already exists"
                  : `${conflicts} files already exist`
                : `Upload ${uploadFiles.length} file${uploadFiles.length === 1 ? "" : "s"}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {conflicts > 0 ? "Replacing overwrites the version on the server. " : ""}
              Uploading to <span className="font-mono text-foreground">{pendingUpload?.folder}</span> on{" "}
              <span className="font-medium text-foreground">{server.name}</span>.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="max-h-40 overflow-auto rounded-lg bg-muted/50 p-3">
            {uploadFiles.map((f) => (
              <div key={f.path} className="flex items-center gap-2 py-0.5 text-xs text-muted-foreground">
                <FileUp className="h-3 w-3 shrink-0" />
                <span className="min-w-0 flex-1 truncate" title={f.path}>{f.name}</span>
                {pendingUpload?.existing.has(f.name) && (
                  <span className="shrink-0 text-yellow-500">Already exists</span>
                )}
              </div>
            ))}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            {conflicts > 0 && conflicts < uploadFiles.length && (
              <Button
                variant="outline"
                onClick={() =>
                  confirmUpload(uploadFiles.filter((f) => !pendingUpload?.existing.has(f.name)))
                }
              >
                Skip existing
              </Button>
            )}
            <Button
              variant={conflicts > 0 ? "destructive" : "default"}
              onClick={() => confirmUpload(uploadFiles)}
            >
              {conflicts > 0 ? "Replace" : "Upload"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {editor.tabs.length > 0 && <FileEditorModal editor={editor} serverName={server.name} />}
    </div>
  );
}

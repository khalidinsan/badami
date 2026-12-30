import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, Eye, FolderSearch, Upload } from "lucide-react";
import { useTabActive, useTabKeydown } from "@/components/layout/TabActive";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EASE_OUT } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { EmptyState } from "@/components/ui/view-state";
import { isDirty, useFileEditor } from "@/hooks/useFileEditor";
import { useFileManager } from "@/hooks/useFileManager";
import { isTransferActive } from "@/hooks/useFileTransfers";
import { confirmAction, useConfirmStore } from "@/lib/confirm";
import { isMacOS } from "@/lib/platform";
import { useUnsavedWork } from "@/lib/quit";
import { baseName, parentPath } from "@/lib/remoteFiles";
import { explainRefusal } from "@/lib/serverErrors";
import { cn } from "@/lib/utils";
import { useServerSessionStore } from "@/stores/serverSessionStore";
import { useSettingsStore } from "@/stores/settingsStore";
import type { ServerCredentialRow } from "@/types/db";
import type { FileEntry } from "@/types/server";
import { FileEditorModal } from "./FileEditorModal";
import { setFileClipboard, useFileClipboard } from "./files/clipboard";
import { FileDialogs } from "./files/FileDialogs";
import { FileFooter } from "./files/FileFooter";
import { HIDDEN_CHOSEN, SHOW_HIDDEN } from "./files/hiddenFiles";
import { FileMenu } from "./files/FileMenu";
import { entryMenu, folderMenu, type FileCommands, type MenuContext } from "./files/fileMenus";
import { FileTable } from "./files/FileTable";
import { FileToolbar } from "./files/FileToolbar";
import { onFolderChanges } from "./files/folderChanges";
import { plural } from "./files/format";
import { NOTHING } from "./files/selection";
import { ConnectionLost, SessionConnecting } from "./files/SessionConnecting";
import { loadSort, nextSort, saveSort, sortEntries, type SortKey } from "./files/sorting";
import { useExternalEditor } from "./files/useExternalEditor";
import { useFileActions } from "./files/useFileActions";
import { useFileUploads } from "./files/useFileUploads";
import { isCounted, useFolderSizes } from "./files/useFolderSizes";
import { useFreeSpace } from "./files/useFreeSpace";
import { useRowDrag } from "./files/useRowDrag";
import { LoadFailed } from "./LoadFailed";
import { FileSearchPanel } from "./FileSearchPanel";
import { TransferHistory } from "./TransferHistory";
import { TransferQueue } from "./TransferQueue";

interface FileManagerProps {
  server: ServerCredentialRow;
  sessionTabId: string;
  onOpenTerminal?: (path: string) => void;
}

const ROW_WIDTHS = ["w-24", "w-32", "w-20", "w-28", "w-40", "w-36", "w-24", "w-32"];
const NO_PATHS: ReadonlySet<string> = new Set();
const NO_ENTRIES: FileEntry[] = [];

/** Rows in the shape of the list, for the first time a folder loads */
function FileRowsSkeleton() {
  return (
    <div role="status" className="view-state-delayed p-1.5">
      <span className="sr-only">Loading files</span>
      {ROW_WIDTHS.map((width, i) => (
        <div key={i} className="flex h-9 items-center gap-2.5 px-3">
          <Skeleton className="size-4 rounded-md" />
          <Skeleton className={cn("h-3.5", width)} />
          <Skeleton className="ml-auto h-3 w-14" />
        </div>
      ))}
    </div>
  );
}

export function FileManager({ server, sessionTabId, onOpenTerminal }: FileManagerProps) {
  const { isActive } = useTabActive();
  const [startPath] = useState(
    () => useServerSessionStore.getState().tabs.find((t) => t.id === sessionTabId)?.initialCdPath,
  );
  const fm = useFileManager({ server, sessionTabId, startPath });
  const { browser, connect } = fm;
  const { selection, setSelection } = browser;
  const ssh = fm.protocol === "sftp";
  const connected = fm.status === "connected";

  const editor = useFileEditor(fm);
  const external = useExternalEditor(fm, server.name);
  const actions = useFileActions(fm, editor, external, server);
  const sizes = useFolderSizes(fm.measure);
  const dropZoneRef = useRef<HTMLDivElement>(null);
  const uploads = useFileUploads(fm, server.name, dropZoneRef, isActive);
  const space = useFreeSpace(fm.sessionId, browser.path, browser.entries, ssh && connected);

  const showHidden = useSettingsStore((s) => s.getSetting(SHOW_HIDDEN, "false")) === "true";
  /** The file tree in Code follows it. */
  const setShowHidden = (show: boolean) =>
    void useSettingsStore
      .getState()
      .saveSetting(SHOW_HIDDEN, String(show))
      .then((saved) => saved && useSettingsStore.getState().saveSetting(HIDDEN_CHOSEN, "true"));
  const toggleHidden = () => setShowHidden(!showHidden);
  const [sort, setSort] = useState(loadSort);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);

  // In a timeout, so that StrictMode's extra mount in development doesn't
  // open a second connection.
  useEffect(() => {
    const timer = setTimeout(() => void connect(), 0);
    return () => clearTimeout(timer);
  }, [connect]);

  useEffect(() => {
    const { setReconnect } = useServerSessionStore.getState();
    setReconnect(sessionTabId, () => void connect());
    return () => setReconnect(sessionTabId, null);
  }, [sessionTabId, connect]);

  const setSessionStatus = useServerSessionStore((s) => s.setStatus);
  useEffect(() => setSessionStatus(sessionTabId, fm.status), [setSessionStatus, sessionTabId, fm.status]);

  // To open it there again after a restart
  const shownFolder = browser.entries ? browser.path : null;
  useEffect(() => {
    if (shownFolder) useServerSessionStore.getState().setFolder(sessionTabId, shownFolder);
  }, [sessionTabId, shownFolder]);

  // ── What is shown and selected ─────────────────────────────────────

  const all = browser.entries ?? NO_ENTRIES;
  // Only the order by size depends on what was counted.
  const sortSizes = sort.key === "size" ? sizes.sizes : null;
  const entries = useMemo(() => {
    const visible = showHidden ? all : all.filter((e) => !e.is_hidden);
    return sortEntries(visible, sort, (entry) => {
      if (entry.kind !== "directory") return entry.size;
      const size = sortSizes?.get(entry.path);
      return isCounted(size) ? size.size : -1;
    });
  }, [all, showHidden, sort, sortSizes]);
  const selected = useMemo(
    () => (selection.paths.size === 0 ? NO_ENTRIES : entries.filter((e) => selection.paths.has(e.path))),
    [entries, selection.paths],
  );

  const { forget: forgetSizes } = sizes;
  useEffect(
    () => onFolderChanges((serverId, folders) => serverId === server.id && forgetSizes(folders)),
    [forgetSizes, server.id],
  );

  const clipboard = useFileClipboard((s) => (s.clipboard?.serverId === server.id ? s.clipboard : null));
  const cut = useMemo(
    () => (clipboard?.mode === "cut" ? new Set(clipboard.entries.map((e) => e.path)) : NO_PATHS),
    [clipboard],
  );

  const drag = useRowDrag(scrollerRef, (paths, folder, copy) => {
    void actions.transfer(copy ? "copy" : "move", paths, folder);
  });

  // ── What can be done ───────────────────────────────────────────────

  const { setDialog } = actions;
  const folder = browser.path;
  const measure = (wanted: FileEntry[]) =>
    void sizes.count(wanted.filter((e) => e.kind === "directory").map((e) => e.path));
  /** The folder on screen, as an entry of the one above it */
  const folderEntry = (): FileEntry => ({
    name: baseName(folder),
    path: folder,
    kind: "directory",
    size: 0,
    size_formatted: "",
    permissions: "",
    mode: null,
    owner: "",
    group: "",
    modified: 0,
    modified_at: "",
    is_hidden: false,
  });
  const commands: FileCommands = {
    open: actions.open,
    edit: (entry) => void actions.edit(entry),
    preview: actions.preview,
    openInCodeEditor: (entry) => void external.open(entry.path),
    openInTab: (path) => useServerSessionStore.getState().addTab(server, "files", path),
    openInTerminal: ssh ? onOpenTerminal : undefined,
    download: (wanted) => void actions.download(wanted),
    copy: (wanted) => actions.toClipboard("copy", wanted),
    cut: (wanted) => actions.toClipboard("cut", wanted),
    paste: (target) => void actions.paste(target),
    compress: (wanted) => setDialog({ type: "compress", entries: wanted }),
    extract: (entry) => setDialog({ type: "extract", entry }),
    measure,
    rename: actions.rename,
    permissions: (wanted) => setDialog({ type: "permissions", entries: wanted }),
    copyPaths: actions.copyPaths,
    properties: (wanted) =>
      setDialog({ type: "properties", entries: wanted.length > 0 ? wanted : [folderEntry()] }),
    remove: actions.remove,
    newFile: () => setDialog({ type: "newFile", folder }),
    newFolder: () => setDialog({ type: "newFolder", folder }),
    newLink: () => setDialog({ type: "link", folder }),
    uploadFiles: () => void uploads.choose(false),
    uploadFolder: () => void uploads.choose(true),
    downloadUrl: () => setDialog({ type: "downloadUrl", folder }),
    refresh: () => {
      sizes.forgetAll();
      void fm.refresh();
    },
  };
  const context: MenuContext = { ssh, connected, serverName: server.name, pasteCount: clipboard?.entries.length ?? 0, folder };

  const goUp = () => {
    if (folder !== "/") actions.navigate(parentPath(folder), folder);
  };
  /** For the keys of the list, which also reach it while the connection is lost */
  const online =
    <A extends unknown[]>(run: (...args: A) => void) =>
    (...args: A) => {
      if (connected) run(...args);
    };
  const tableCommands = {
    open: online(actions.open),
    rename: online(actions.rename),
    remove: online(() => selected.length > 0 && actions.remove(selected)),
    copy: online(() => ssh && selected.length > 0 && actions.toClipboard("copy", selected)),
    cut: online(() => ssh && selected.length > 0 && actions.toClipboard("cut", selected)),
    paste: online(() => ssh && void actions.paste()),
    up: online(goUp),
    measure: online((entry: FileEntry) => measure([entry])),
    stopMeasure: (entry: FileEntry) => sizes.stop(entry.path),
    menu: setMenuAt,
  };

  // ── The keyboard ───────────────────────────────────────────────────

  /** The editor covers the list. Minimized, it doesn't. */
  const [editorShown, setEditorShown] = useState(false);
  const dialogOpen = actions.dialog !== null || actions.conflict !== null || uploads.pending !== null;
  /** Something else needs the keys now: a dialog would take them back and select its whole field */
  const keysTaken = useRef(false);
  keysTaken.current = dialogOpen || editorShown;
  const focusList = useCallback(() => {
    if (!keysTaken.current) listRef.current?.focus({ preventScroll: true });
  }, []);

  // The list gets the keys back after a dialog, and in a folder that just opened,
  // also from the button that opened it. Never from where the user types.
  useEffect(() => {
    if (!isActive || dialogOpen || editorShown) return;
    if (!document.activeElement?.matches("input, textarea")) focusList();
  }, [isActive, dialogOpen, editorShown, browser.path, focusList]);

  useTabKeydown((e) => {
    const mod = isMacOS() ? e.metaKey && !e.ctrlKey : e.ctrlKey;
    if (!mod || e.altKey || e.defaultPrevented || !connected) return;
    // Not under something that covers the list. The editor has shortcuts of its own.
    if (dialogOpen || editorShown || useConfirmStore.getState().queue.length > 0) return;
    if (e.key === "f" && !e.shiftKey && ssh) setSearchOpen((open) => !open);
    else if (e.key === "[" && browser.canGoBack) actions.travel(-1);
    else if (e.key === "]" && browser.canGoForward) actions.travel(1);
    else if (e.key.toLowerCase() === "n" && e.shiftKey) commands.newFolder();
    else return;
    e.preventDefault();
  });

  // ── Closing the session ────────────────────────────────────────────

  const running = fm.transfers.filter(isTransferActive);
  const runningCount = running.length + external.waiting;
  useUnsavedWork(runningCount > 0 ? `the file work on ${server.name}` : null);
  const setCloseGuard = useServerSessionStore((s) => s.setCloseGuard);
  const closeEditors = editor.close;
  const dirtyKey = editor.tabs
    .filter(isDirty)
    .map((t) => t.id)
    .join("\n");
  useEffect(() => {
    if (runningCount === 0 && !dirtyKey) return;
    setCloseGuard(sessionTabId, async () => {
      if (dirtyKey) {
        useServerSessionStore.getState().setActiveTab(sessionTabId);
        if (!(await closeEditors(dirtyKey.split("\n")))) return false;
      }
      return (
        runningCount === 0 ||
        confirmAction({
          title: "Stop what is still running?",
          description: `${plural(runningCount, "transfer or task", "transfers or tasks")} on ${server.name} ${runningCount === 1 ? "isn't" : "aren't"} finished. Closing the session stops ${runningCount === 1 ? "it" : "them"}.`,
          confirmLabel: "Stop and close",
          cancelLabel: "Keep open",
          destructive: true,
          icon: Upload,
          tone: "amber",
        })
      );
    });
    return () => setCloseGuard(sessionTabId, null);
  }, [setCloseGuard, sessionTabId, runningCount, dirtyKey, closeEditors, server.name]);

  // ── The page ───────────────────────────────────────────────────────

  const changeSort = (key: SortKey) => {
    const next = nextSort(sort, key);
    setSort(next);
    saveSort(next);
  };

  const emptyFolder =
    all.length > 0 ? (
      <EmptyState
        art="projects"
        title="Only hidden files here"
        description={`${plural(all.length, "hidden item")} ${all.length === 1 ? "is" : "are"} not shown.`}
        action={
          <Button variant="secondary" onClick={toggleHidden}>
            <Eye />
            Show hidden files
          </Button>
        }
      />
    ) : (
      <EmptyState
        art="projects"
        title="This folder is empty"
        description="Drop files here to upload them."
        action={
          connected && (
            <Button onClick={commands.uploadFiles}>
              <Upload />
              Upload files
            </Button>
          )
        }
      />
    );
  const lostLine =
    fm.status === "connected" ? "connected" : fm.status === "connecting" ? "connecting" : ("lost" as const);

  return (
    <div className="surface-card @container relative flex h-full flex-col overflow-hidden">
      {!browser.entries && !connected ? (
        <SessionConnecting
          server={server}
          sessionTabId={sessionTabId}
          connecting={fm.status !== "disconnected"}
          error={fm.connectionError}
          next={{ label: "Open the folder", detail: folder }}
          onRetry={() => void connect()}
        />
      ) : (
        <>
          <FileToolbar
            browser={browser}
            serverId={server.id}
            home={fm.home}
            commands={commands}
            context={context}
            dropTarget={drag.target}
            searchOpen={searchOpen}
            onToggleSearch={() => setSearchOpen(!searchOpen)}
            showHidden={showHidden}
            onToggleHidden={toggleHidden}
            historyOpen={historyOpen}
            onToggleHistory={() => setHistoryOpen(!historyOpen)}
            onNavigate={actions.navigate}
            onTravel={actions.travel}
            onUp={goUp}
            onMenuClosed={focusList}
          />

          {/* Lost connection: the files stay visible */}
          <ConnectionLost
            server={server}
            status={lostLine}
            error={fm.connectionError}
            onReconnect={() => void connect()}
          />
          <NoticeSlot className="px-3 pb-2">
            {fm.elsewhere && fm.elsewhere.path === browser.path && (
              <Notice
                tone="warning"
                icon={FolderSearch}
                title={`Couldn't open ${fm.elsewhere.wanted}`}
                action={
                  <Button size="sm" variant="ghost" className="text-blue-ink" onClick={fm.forgetElsewhere}>
                    Got it
                  </Button>
                }
              >
                {explainRefusal(fm.elsewhere.reason, { username: server.username, action: "read" }).text} This is{" "}
                {fm.elsewhere.path} instead.
              </Notice>
            )}
          </NoticeSlot>

          {/* File list, and where files can be dropped */}
          <div ref={dropZoneRef} className="relative min-h-0 flex-1 overflow-hidden">
            <AnimatePresence>
              {uploads.isDragging && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.98 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, transition: { duration: 0.12 } }}
                  transition={{ duration: 0.2, ease: EASE_OUT }}
                  className="pointer-events-none absolute inset-2 z-10 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary bg-blue-soft/95 px-6 text-center text-blue-ink"
                >
                  <Upload className="size-8" />
                  <p className="font-display text-xl font-bold text-foreground">
                    {connected ? "Drop to upload" : "Not connected"}
                  </p>
                  <p className="max-w-full text-[13px] break-words">
                    {connected
                      ? `To ${folder} on ${server.name}. Badami asks before it replaces a file.`
                      : "Reconnect, then drop the files again."}
                  </p>
                </motion.div>
              )}
            </AnimatePresence>

            {!browser.entries ? (
              fm.listError ? (
                <LoadFailed
                  className="h-full overflow-y-auto"
                  title="Couldn't open this folder"
                  error={fm.listError}
                  username={server.username}
                  onRetry={() => void fm.openCurrentFolder()}
                  // Every folder above it was tried too, so the way back is the list of servers
                  actions={
                    <Button variant="secondary" onClick={() => useServerSessionStore.getState().setVisible(false)}>
                      <ArrowLeft />
                      Go to servers
                    </Button>
                  }
                />
              ) : (
                <FileRowsSkeleton />
              )
            ) : entries.length === 0 ? (
              <div
                className={cn("h-full overflow-y-auto transition-opacity", browser.opening && "opacity-60 delay-[120ms]")}
                onContextMenu={(e) => setMenuAt({ x: e.clientX, y: e.clientY })}
              >
                {emptyFolder}
              </div>
            ) : (
              <FileTable
                entries={entries}
                browser={browser}
                sort={sort}
                onSort={changeSort}
                sizes={sizes.sizes}
                busy={actions.busy}
                cut={cut}
                offline={!connected}
                ssh={ssh}
                commands={tableCommands}
                drag={drag}
                listRef={listRef}
                scrollerRef={scrollerRef}
              />
            )}
          </div>

          <AnimatePresence initial={false}>
            {historyOpen && (
              <TransferHistory key="history" serverId={server.id} serverName={server.name} onClose={() => setHistoryOpen(false)} />
            )}
            {fm.transfers.length > 0 && (
              <TransferQueue
                key="queue"
                transfers={fm.transfers}
                username={server.username}
                onClear={fm.clearFinishedTransfers}
                onCancel={fm.cancelTransfer}
                onRetry={fm.retry}
              />
            )}
          </AnimatePresence>

          {browser.entries && (
            <FileFooter
              entries={entries}
              selected={selected}
              sizes={sizes.sizes}
              space={space}
              commands={commands}
              context={context}
              onStopMeasure={(entry) => sizes.stop(entry.path)}
              onForgetPaste={() => setFileClipboard(null)}
              onClear={() => {
                setSelection(NOTHING);
                focusList();
              }}
              onDone={focusList}
            />
          )}

          <AnimatePresence>
            {searchOpen && ssh && (
              <FileSearchPanel
                sessionId={fm.sessionId}
                currentPath={folder}
                onOpen={(entry) => {
                  if (entry.kind === "directory") setSearchOpen(false);
                  actions.open(entry);
                }}
                onOpenLine={(path, line) =>
                  void actions.edit({ ...folderEntry(), kind: "file", path, name: baseName(path) }, line)
                }
                onShow={(path) => {
                  setSearchOpen(false);
                  if (baseName(path).startsWith(".")) setShowHidden(true);
                  actions.navigate(parentPath(path), path);
                }}
                onClose={() => {
                  setSearchOpen(false);
                  focusList();
                }}
              />
            )}
          </AnimatePresence>

          <FileMenu
            at={menuAt}
            menu={() => (selected.length > 0 ? entryMenu(selected, commands, context) : folderMenu(commands, context))}
            onClose={() => {
              setMenuAt(null);
              // Not only when it has faded out: the next key may come before that.
              requestAnimationFrame(focusList);
            }}
            onClosed={focusList}
          />
        </>
      )}

      <FileDialogs
        fm={fm}
        editor={editor}
        external={external}
        actions={actions}
        uploads={uploads}
        sizes={sizes}
        serverName={server.name}
        username={server.username}
      />
      <FileEditorModal
        editor={editor}
        serverName={server.name}
        onCopyPath={(path) => actions.copyPaths([{ path }])}
        onShown={setEditorShown}
      />
    </div>
  );
}

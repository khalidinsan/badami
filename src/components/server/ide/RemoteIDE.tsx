import { useCallback, useEffect, useMemo, useState } from "react";
import { Bot, Loader2, PanelLeft, WifiOff } from "lucide-react";
import { useCloseInnerTab, useTabKeydown } from "@/components/layout/TabActive";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import { useShowing } from "@/lib/currentView";
import { isMacOS } from "@/lib/platform";
import { useUnsavedWork } from "@/lib/quit";
import { serverErrorText } from "@/lib/serverErrors";
import { cn } from "@/lib/utils";
import { useServerSessionStore } from "@/stores/serverSessionStore";
import type { ServerCredentialRow } from "@/types/db";
import { FolderPicker } from "./FolderPicker";
import { IdeAiSidebar } from "./IdeAiSidebar";
import { IdeEditor } from "./IdeEditor";
import { IdeFileTree } from "./IdeFileTree";
import { IdeQuickOpen } from "./IdeQuickOpen";
import { IdeStatusBar } from "./IdeStatusBar";
import { createIdeSession, IdeSessionContext, useIdeAgent, useIdeSession, useIdeStore } from "./ideSession";

interface Props {
  server: ServerCredentialRow;
  sessionTabId: string;
}

export function RemoteIDE({ server, sessionTabId }: Props) {
  const [session] = useState(() => createIdeSession(sessionTabId, server));

  // Used the next time it connects
  useEffect(() => session.setServer(server), [session, server]);

  useEffect(() => {
    const { setCloseGuard } = useServerSessionStore.getState();
    setCloseGuard(sessionTabId, () => session.confirmLeave());
    session.start();
    return () => {
      setCloseGuard(sessionTabId, null);
      session.stop();
    };
  }, [session, sessionTabId]);

  return (
    <IdeSessionContext value={session}>
      {/* The IDE is dark in every theme. */}
      <div className="dark h-full bg-[#1e1e1e]">
        <Ide host={server.host} />
      </div>
    </IdeSessionContext>
  );
}

function Ide({ host }: { host: string }) {
  const session = useIdeSession();
  const status = useIdeStore((s) => s.status);
  const connectedOnce = useIdeStore((s) => s.connectedOnce);
  const connectionError = useIdeStore((s) => s.connectionError);
  const workingDir = useIdeStore((s) => s.workingDir);
  const unsaved = useIdeStore((s) =>
    s.tabs
      .filter((t) => t.isDirty)
      .map((t) => t.name)
      .join(", "),
  );
  useUnsavedWork(unsaved || null);

  useEffect(
    () => useServerSessionStore.getState().setStatus(session.id, status),
    [session, status],
  );

  const retry = () => void session.connect().catch(() => {});

  if (!connectedOnce) {
    return status === "disconnected" ? (
      <ErrorState
        className="h-full"
        title={`Couldn't connect to ${host}`}
        error={serverErrorText(connectionError)}
        onRetry={retry}
      />
    ) : (
      <LoadingState className="h-full" label={`Connecting to ${host}...`} />
    );
  }

  return (
    <div className="flex h-full flex-col">
      {status !== "connected" && (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 bg-yellow-900/50 px-3 py-1 text-[11px] text-yellow-300"
        >
          {status === "disconnected" ? (
            <>
              <WifiOff className="h-3 w-3 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                Not connected to {host}. {serverErrorText(connectionError)}
              </span>
              <button
                onClick={retry}
                className="shrink-0 rounded px-1.5 py-0.5 font-medium hover:bg-white/10"
              >
                Reconnect
              </button>
            </>
          ) : (
            <>
              <Loader2 className="h-3 w-3 shrink-0 animate-spin" /> Reconnecting to {host}...
            </>
          )}
        </div>
      )}
      <div className="min-h-0 flex-1">
        {workingDir ? <Workspace key={workingDir} workingDir={workingDir} /> : <FolderPicker />}
      </div>
    </div>
  );
}

function Workspace({ workingDir }: { workingDir: string }) {
  const session = useIdeSession();
  const activeTab = useIdeStore((s) => s.tabs.find((t) => t.path === s.activeFile));
  useShowing(
    activeTab
      ? { kind: "remote_file", title: activeTab.path, details: { unsaved_changes: activeTab.isDirty } }
      : null,
  );
  const sidebarOpen = useIdeStore((s) => s.sidebarOpen);
  const aiSidebarOpen = useIdeStore((s) => s.aiSidebarOpen);
  const agentRunning = useIdeAgent((s) => s.running);
  const agentWaiting = useIdeAgent((s) =>
    s.messages.some((m) => (m.approval ?? m.edit)?.status === "pending"),
  );
  const { toggleSidebar, toggleAiSidebar } = session.store.getState();
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [quickOpen, setQuickOpen] = useState(false);
  const [fileDragging, setFileDragging] = useState(false);
  const [reveal, setReveal] = useState<{ path: string } | null>(null);
  const [treeWidth, setTreeWidth] = useState(220);
  const [aiWidth, setAiWidth] = useState(320);
  const mac = useMemo(isMacOS, []);

  const handleCursor = useCallback((line: number, col: number) => setCursor({ line, col }), []);

  // Reads the store when a key is pressed, so it always acts on the file on screen.
  useTabKeydown((e) => {
    const { tabs, activeFile, setActiveFile } = session.store.getState();
    const key = e.key.toLowerCase();
    if (e.ctrlKey && key === "tab") {
      if (tabs.length > 1) {
        const index = tabs.findIndex((t) => t.path === activeFile);
        const next = (index + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length;
        setActiveFile(tabs[next].path);
      }
    } else if (!(mac ? e.metaKey : e.ctrlKey) || e.altKey) {
      return;
    } else if (key === "s" && !e.shiftKey) {
      if (activeFile) void session.saveFile(activeFile);
    } else if (key === "p" && !e.shiftKey) {
      setQuickOpen(true);
    } else if (key === "b") {
      if (e.shiftKey) toggleAiSidebar();
      else toggleSidebar();
    } else {
      return;
    }
    e.preventDefault();
  });

  useCloseInnerTab(() => {
    if (quickOpen) {
      setQuickOpen(false);
      return true;
    }
    const { activeFile } = session.store.getState();
    if (!activeFile) return false;
    void session.closeFiles([activeFile]);
    return true;
  });

  const openFromAgent = (path: string) => {
    setReveal({ path });
    void session.openFile(path);
  };

  const toolbarButton = (active: boolean) =>
    cn("relative rounded p-1 hover:bg-white/10", active && "bg-white/10");

  return (
    <div className="relative flex h-full flex-col bg-[#1e1e1e]">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-[#252526] bg-[#333333] px-2">
        <button
          onClick={toggleSidebar}
          aria-label="Toggle file tree"
          aria-pressed={sidebarOpen}
          title="Toggle file tree"
          className={toolbarButton(sidebarOpen)}
        >
          <PanelLeft className="h-3.5 w-3.5 text-[#ccc]" />
        </button>
        <button
          onClick={toggleAiSidebar}
          aria-label={
            agentWaiting
              ? "Toggle AI agent. It is waiting for you."
              : agentRunning
                ? "Toggle AI agent. It is working."
                : "Toggle AI agent"
          }
          aria-pressed={aiSidebarOpen}
          title={
            agentWaiting
              ? "The AI agent is waiting for you"
              : agentRunning
                ? "The AI agent is working"
                : "Toggle AI agent"
          }
          className={toolbarButton(aiSidebarOpen)}
        >
          <Bot className="h-3.5 w-3.5 text-[#ccc]" />
          {(agentWaiting || agentRunning) && (
            <span
              className={cn(
                "absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full",
                agentWaiting ? "bg-yellow-400" : "animate-pulse bg-[#0a84ff]",
              )}
            />
          )}
        </button>
        <span className="ml-2 truncate text-[11px] text-[#888]" title={workingDir}>
          {workingDir}
        </span>
        <button
          onClick={() => void session.leaveFolder()}
          className="ml-auto shrink-0 rounded px-1.5 py-0.5 text-[10px] text-[#888] hover:bg-white/10 hover:text-white"
        >
          Change folder
        </button>
      </div>

      <div className="flex flex-1 overflow-hidden">
        {sidebarOpen && (
          <>
            <div style={{ width: treeWidth }} className="shrink-0 overflow-auto bg-[#252526]">
              <IdeFileTree
                workingDir={workingDir}
                reveal={reveal}
                onAttachFile={(path, name) => {
                  session.agent.getState().attach({ path, name });
                  if (!session.store.getState().aiSidebarOpen) toggleAiSidebar();
                }}
                onDragStateChange={setFileDragging}
              />
            </div>
            <ResizeHandle
              onResize={(delta) => setTreeWidth((w) => Math.max(150, Math.min(400, w + delta)))}
            />
          </>
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <IdeEditor onCursorChange={handleCursor} />
          <IdeStatusBar tab={activeTab} line={cursor.line} col={cursor.col} />
        </div>
        {aiSidebarOpen && (
          <>
            <ResizeHandle
              onResize={(delta) => setAiWidth((w) => Math.max(250, Math.min(500, w - delta)))}
            />
            <div style={{ width: aiWidth }} className="shrink-0">
              <IdeAiSidebar showDropZone={fileDragging} onOpenFile={openFromAgent} />
            </div>
          </>
        )}
      </div>
      {quickOpen && <IdeQuickOpen workingDir={workingDir} onClose={() => setQuickOpen(false)} />}
    </div>
  );
}

function ResizeHandle({ onResize }: { onResize: (delta: number) => void }) {
  const handlePointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    let lastX = e.clientX;
    const handleMove = (ev: PointerEvent) => {
      const delta = ev.clientX - lastX;
      lastX = ev.clientX;
      onResize(delta);
    };
    const handleUp = () => {
      document.removeEventListener("pointermove", handleMove);
      document.removeEventListener("pointerup", handleUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    document.addEventListener("pointermove", handleMove);
    document.addEventListener("pointerup", handleUp);
  };

  return (
    <div
      className="w-[3px] shrink-0 cursor-col-resize transition-colors hover:bg-[#0a84ff]/50 active:bg-[#0a84ff]"
      onPointerDown={handlePointerDown}
    />
  );
}

import { useCallback, useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { FolderOpen, PanelLeft, Search, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useCloseInnerTab, useTabKeydown } from "@/components/layout/TabActive";
import { useShowing } from "@/lib/currentView";
import { isMacOS } from "@/lib/platform";
import { useUnsavedWork } from "@/lib/quit";
import { cn } from "@/lib/utils";
import { useServerSessionStore } from "@/stores/serverSessionStore";
import type { ServerCredentialRow } from "@/types/db";
import { ConnectionLost, SessionConnecting } from "../files/SessionConnecting";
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
      <div className="surface-card h-full overflow-hidden">
        <Ide server={server} />
      </div>
    </IdeSessionContext>
  );
}

function Ide({ server }: { server: ServerCredentialRow }) {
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
    return (
      <SessionConnecting
        server={server}
        sessionTabId={session.id}
        connecting={status !== "disconnected"}
        error={connectionError}
        next={{ label: "Open the code editor", detail: workingDir ?? "You choose a folder" }}
        onRetry={retry}
      />
    );
  }

  return (
    <div className="flex h-full flex-col">
      {status !== "connected" && (
        <div className="shrink-0 pt-3">
          <ConnectionLost
            server={server}
            reconnecting={status !== "disconnected"}
            error={connectionError}
            onReconnect={retry}
          />
        </div>
      )}
      <div className="min-h-0 flex-1">
        {workingDir ? <Workspace key={workingDir} workingDir={workingDir} /> : <FolderPicker />}
      </div>
    </div>
  );
}

/** A side panel slides in from its own edge. */
const panel = (from: number) => ({
  initial: { opacity: 0, x: from },
  animate: { opacity: 1, x: 0 },
  transition: { type: "spring" as const, stiffness: 420, damping: 34 },
});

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

  return (
    <div className="relative flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-1 px-3 py-2.5">
        <Button
          variant={sidebarOpen ? "secondary" : "ghost"}
          size="icon-sm"
          onClick={toggleSidebar}
          aria-label="Toggle file tree"
          aria-pressed={sidebarOpen}
          title={`Toggle file tree (${mac ? "⌘B" : "Ctrl+B"})`}
        >
          <PanelLeft />
        </Button>
        <span className="min-w-0 truncate px-2 font-mono text-xs text-ink-2" title={workingDir}>
          {workingDir}
        </span>
        <Button variant="ghost" size="sm" onClick={() => void session.leaveFolder()}>
          <FolderOpen />
          Change folder
        </Button>
        <Button
          className="ml-auto"
          variant="ghost"
          size="sm"
          onClick={() => setQuickOpen(true)}
          title={`Go to a file (${mac ? "⌘P" : "Ctrl+P"})`}
        >
          <Search />
          Go to file
        </Button>
        <Button
          variant={aiSidebarOpen ? "secondary" : "ghost"}
          size="sm"
          onClick={toggleAiSidebar}
          aria-label={
            agentWaiting
              ? "Toggle AI agent. It is waiting for you."
              : agentRunning
                ? "Toggle AI agent. It is working."
                : "Toggle AI agent"
          }
          aria-pressed={aiSidebarOpen}
          title={`Toggle AI agent (${mac ? "⌘⇧B" : "Ctrl+Shift+B"})`}
        >
          {agentRunning && !agentWaiting ? <Spinner /> : <Sparkles />}
          AI agent
          {(agentWaiting || agentRunning) && (
            <span
              className={cn(
                "text-[11px] font-medium",
                agentWaiting ? "text-almond-ink" : "text-muted-foreground",
              )}
            >
              {agentWaiting ? "needs your answer" : "working"}
            </span>
          )}
        </Button>
      </div>

      <div className="flex flex-1 overflow-hidden">
        {sidebarOpen && (
          <>
            <motion.div
              {...panel(-16)}
              style={{ width: treeWidth }}
              className="min-w-[130px] overflow-auto border-r border-border"
            >
              <IdeFileTree
                workingDir={workingDir}
                reveal={reveal}
                onAttachFile={(path, name) => {
                  session.agent.getState().attach({ path, name });
                  if (!session.store.getState().aiSidebarOpen) toggleAiSidebar();
                }}
                onDragStateChange={setFileDragging}
              />
            </motion.div>
            <ResizeHandle
              onResize={(delta) => setTreeWidth((w) => Math.max(150, Math.min(400, w + delta)))}
            />
          </>
        )}
        <div className="flex min-h-0 min-w-[220px] flex-1 flex-col overflow-hidden">
          <IdeEditor onCursorChange={handleCursor} />
        </div>
        {aiSidebarOpen && (
          <>
            <ResizeHandle
              onResize={(delta) => setAiWidth((w) => Math.max(250, Math.min(500, w - delta)))}
            />
            <motion.div {...panel(16)} style={{ width: aiWidth }} className="min-w-[230px]">
              <IdeAiSidebar showDropZone={fileDragging} onOpenFile={openFromAgent} />
            </motion.div>
          </>
        )}
      </div>
      <IdeStatusBar tab={activeTab} line={cursor.line} col={cursor.col} />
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
      document.body.style.webkitUserSelect = "";
    };
    document.body.style.cursor = "col-resize";
    document.body.style.webkitUserSelect = "none";
    document.addEventListener("pointermove", handleMove);
    document.addEventListener("pointerup", handleUp);
  };

  return (
    <div
      className="-mx-0.5 z-10 w-1 shrink-0 cursor-col-resize transition-colors hover:bg-primary/40 active:bg-primary"
      onPointerDown={handlePointerDown}
    />
  );
}

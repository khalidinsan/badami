import { useMemo, useState } from "react";
import {
  ArrowLeft,
  X,
  Plus,
  Terminal,
  FolderOpen,
  Code2,
  Loader2,
  Server,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useShowing } from "@/lib/currentView";
import { cn } from "@/lib/utils";
import { SshTerminal } from "./SshTerminal";
import { FileManager } from "./FileManager";
import { RemoteIDE } from "./ide";
import type { ServerCredentialRow } from "@/types/db";
import type { SshConnectionStatus } from "@/hooks/useSshSession";
import { TabActiveProvider, useTabActive } from "@/components/layout/TabActive";
import { useServerSessionStore, type SessionTab, type SessionType } from "@/stores/serverSessionStore";
import { useServerStore } from "@/stores/serverStore";

function StatusDot({ status }: { status: SshConnectionStatus }) {
  if (status === "connecting" || status === "reconnecting")
    return <Loader2 className="h-2.5 w-2.5 animate-spin text-yellow-500" aria-label="Connecting" />;
  const connected = status === "connected";
  return (
    <span
      role="img"
      aria-label={connected ? "Connected" : "Not connected"}
      className={cn(
        "h-1.5 w-1.5 rounded-full",
        connected ? "bg-green-500" : "bg-muted-foreground/30",
      )}
    />
  );
}

const SESSION_NAMES: Record<SessionType, string> = {
  terminal: "terminal",
  files: "files",
  ide: "editor",
};

const VIEWS: Record<SessionType, string> = { terminal: "terminal", files: "file manager", ide: "code editor" };

/** Inside the session's own `TabActiveProvider`, so only the visible one counts. */
function ShowServer({ server, view }: { server: ServerCredentialRow; view: SessionType }) {
  useShowing({ kind: "server", id: server.id, title: server.name, details: { view: VIEWS[view] } });
  return null;
}

/** One session. Hidden ones stay mounted, so they must know they are hidden. */
function SessionPane({ tab }: { tab: SessionTab }) {
  const { addTab, setStatus } = useServerSessionStore.getState();
  // The latest row, so that reconnecting uses edited settings
  const row = useServerStore((s) => s.servers.find((r) => r.id === tab.server.id));
  const server = row ?? tab.server;
  const { tabId, isActive: pageActive } = useTabActive();
  const selected = useServerSessionStore((s) => s.activeTabId === tab.id);
  const isActive = pageActive && selected;
  const active = useMemo(() => ({ tabId, isActive }), [tabId, isActive]);

  return (
    <div
      className={cn(
        "absolute inset-0",
        selected ? "visible z-10" : "invisible pointer-events-none z-0",
      )}
    >
      <TabActiveProvider value={active}>
        <ShowServer server={server} view={tab.type} />
        {tab.type === "terminal" ? (
          <SshTerminal
            server={server}
            onStatusChange={(s) => setStatus(tab.id, s)}
            onOpenFileManager={() => addTab(server, "files")}
            initialCdPath={tab.initialCdPath}
          />
        ) : tab.type === "ide" ? (
          <RemoteIDE server={server} sessionTabId={tab.id} />
        ) : (
          <FileManager
            server={server}
            sessionTabId={tab.id}
            onOpenTerminal={(path) => addTab(server, "terminal", path)}
          />
        )}
      </TabActiveProvider>
    </div>
  );
}

export function ServerSessionTabs() {
  const servers = useServerStore((s) => s.servers);
  const { tabs, activeTabId, addTab, closeTab, setActiveTab, setVisible } = useServerSessionStore();
  const [addPopoverOpen, setAddPopoverOpen] = useState(false);

  const addFromPopover = (server: ServerCredentialRow, type: SessionType) => {
    addTab(server, type);
    setAddPopoverOpen(false);
  };

  return (
    <div className="flex h-full flex-col">
      {/* Tab bar */}
      <div className="flex items-center border-b border-border/40 bg-card/50">
        {/* Back button */}
        <button
          onClick={() => setVisible(false)}
          title="Back to the server list. Sessions stay connected."
          className="flex items-center gap-1.5 border-r border-border/30 px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground transition-colors"
        >
          <ArrowLeft className="h-3 w-3" />
          Servers
        </button>

        {/* Tabs */}
        <div className="flex flex-1 items-center overflow-x-auto">
          {tabs.map((tab) => (
            <div
              key={tab.id}
              className={cn(
                "group flex shrink-0 items-center border-r border-border/30 pr-2 text-xs transition-colors",
                activeTabId === tab.id
                  ? "bg-background text-foreground"
                  : "text-muted-foreground hover:bg-background/50 hover:text-foreground",
              )}
            >
              <button
                onClick={() => setActiveTab(tab.id)}
                aria-pressed={activeTabId === tab.id}
                className="flex items-center gap-1.5 py-1.5 pl-3 pr-1"
              >
                <StatusDot status={tab.status} />
                {tab.type === "terminal" ? (
                  <Terminal className="h-3 w-3 shrink-0" />
                ) : tab.type === "ide" ? (
                  <Code2 className="h-3 w-3 shrink-0" />
                ) : (
                  <FolderOpen className="h-3 w-3 shrink-0" />
                )}
                <span className="max-w-[120px] truncate">{tab.server.name}</span>
              </button>
              <button
                onClick={() => void closeTab(tab.id)}
                aria-label={`Close the ${SESSION_NAMES[tab.type]} session on ${tab.server.name}`}
                className="rounded p-0.5 opacity-0 transition-opacity hover:bg-muted focus-visible:opacity-100 group-hover:opacity-100"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </div>
          ))}
        </div>

        {/* Add tab */}
        <div className="flex items-center px-2">
          <Popover open={addPopoverOpen} onOpenChange={setAddPopoverOpen}>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="icon" className="h-6 w-6" aria-label="Open a session">
                <Plus className="h-3 w-3" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-64 p-2">
              <p className="mb-2 px-2 text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
                Open Session
              </p>
              {servers.length === 0 ? (
                <p className="px-2 py-3 text-xs text-muted-foreground">
                  No servers available
                </p>
              ) : (
                <div className="space-y-1">
                  {servers.map((s) => (
                    <div
                      key={s.id}
                      className="flex items-center justify-between rounded-md px-2 py-1.5 hover:bg-muted/50"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Server
                          className="h-3.5 w-3.5 shrink-0"
                          style={{ color: s.color ?? "#6b7280" }}
                        />
                        <span className="truncate text-xs font-medium">
                          {s.name}
                        </span>
                      </div>
                      <div className="flex items-center gap-1 shrink-0 ml-2">
                        {s.protocol === "ssh" && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-6 gap-1 px-1.5 text-[10px]"
                            onClick={() => addFromPopover(s, "terminal")}
                          >
                            <Terminal className="h-3 w-3" />
                            SSH
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 gap-1 px-1.5 text-[10px]"
                          onClick={() => addFromPopover(s, "files")}
                        >
                          <FolderOpen className="h-3 w-3" />
                          Files
                        </Button>
                        {s.protocol === "ssh" && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-6 gap-1 px-1.5 text-[10px]"
                            onClick={() => addFromPopover(s, "ide")}
                          >
                            <Code2 className="h-3 w-3" />
                            IDE
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </PopoverContent>
          </Popover>
        </div>
      </div>

      {/* Content panels */}
      <div className="relative flex-1 overflow-hidden">
        {tabs.map((tab) => (
          <SessionPane key={tab.id} tab={tab} />
        ))}
      </div>
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, X, Plus, Terminal, FolderOpen, Code2, History } from "lucide-react";
import { AppTile } from "@/components/ui/app-tile";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { useShowing } from "@/lib/currentView";
import { cn } from "@/lib/utils";
import { SshTerminal } from "./SshTerminal";
import { FileManager } from "./FileManager";
import { RemoteIDE } from "./ide";
import { sessionLabel, sessionTone } from "./session/sessionStatus";
import { useLastSessions } from "./session/useLastSessions";
import type { ServerCredentialRow } from "@/types/db";
import { TabActiveProvider, useTabActive } from "@/components/layout/TabActive";
import { useServerSessionStore, type SessionTab, type SessionType } from "@/stores/serverSessionStore";
import { useServerStore } from "@/stores/serverStore";

const DOTS = {
  ok: "bg-success",
  failed: "bg-danger",
  idle: "border-[1.5px] border-muted-foreground",
} as const;

function StatusMark({ tab }: { tab: SessionTab }) {
  const tone = sessionTone(tab);
  const label = sessionLabel(tab);
  return (
    <span role="img" aria-label={label} title={label} className="grid size-3 shrink-0 place-items-center">
      {tone === "ok" || tone === "failed" || tone === "idle" ? (
        <span className={cn("size-2 rounded-full", DOTS[tone])} />
      ) : (
        <Spinner className={cn("size-3", tone === "slow" ? "text-warning" : "text-primary")} />
      )}
    </span>
  );
}

const TYPE_ICONS = { terminal: Terminal, files: FolderOpen, ide: Code2 };
const TYPE_OPTIONS: { value: SessionType; label: string }[] = [
  { value: "terminal", label: "Terminal" },
  { value: "files", label: "Files" },
  { value: "ide", label: "Code" },
];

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
  const { addTab, closeTab, setStatus, setFolder, showSession } = useServerSessionStore.getState();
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
        "absolute inset-0 px-6 pb-6",
        selected ? "visible z-10" : "invisible pointer-events-none z-0",
      )}
    >
      <TabActiveProvider value={active}>
        <ShowServer server={server} view={tab.type} />
        {tab.type === "terminal" ? (
          <SshTerminal
            sessionId={tab.id}
            server={server}
            onStatusChange={(s) => setStatus(tab.id, s)}
            onFolderChange={(folder) => setFolder(tab.id, folder)}
            onOpenFileManager={() => addTab(server, "files")}
            onShow={() => showSession(tab.id)}
            onClose={() => void closeTab(tab.id)}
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
  const { tabs, activeTabId, openSession, addTab, closeTab, setActiveTab, setVisible } =
    useServerSessionStore();
  const [addPopoverOpen, setAddPopoverOpen] = useState(false);
  const lastSessions = useLastSessions();
  const active = tabs.find((t) => t.id === activeTabId);
  const server = active && (servers.find((s) => s.id === active.server.id) ?? active.server);

  const stripRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    stripRef.current
      ?.querySelector(`[data-session="${activeTabId}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId]);

  const addFromPopover = (target: ServerCredentialRow, type: SessionType) => {
    addTab(target, type);
    setAddPopoverOpen(false);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center pl-6">
        <Button
          variant="outline"
          size="icon-sm"
          onClick={() => setVisible(false)}
          aria-label="Back to the server list"
          title="Back to the server list. Sessions stay connected."
        >
          <ArrowLeft />
        </Button>
        {active && server && (
          <PageHeader
            className="min-w-0 flex-1 pl-3"
            title={server.name}
            subtitle={`${server.username}@${server.host}:${server.port}`}
            actions={
              <>
                {server.protocol === "ssh" && (
                  <Segmented
                    label="View"
                    value={active.type}
                    onChange={(type) => type !== active.type && openSession(server, type)}
                    options={TYPE_OPTIONS}
                  />
                )}
                <Button variant="ghost" size="sm" onClick={() => void closeTab(active.id)}>
                  <X />
                  Close session
                </Button>
              </>
            }
          />
        )}
      </div>

      {/* Sessions */}
      <div className="flex shrink-0 items-center gap-1.5 px-6 pt-0.5 pb-3">
        <div ref={stripRef} className="flex min-w-0 items-center gap-1.5 overflow-x-auto py-0.5">
          {tabs.map((tab) => {
            const Icon = TYPE_ICONS[tab.type];
            const selected = activeTabId === tab.id;
            return (
              <div
                key={tab.id}
                data-session={tab.id}
                className={cn(
                  "flex h-8 shrink-0 items-center rounded-full pr-1.5 text-[13px] transition-colors duration-150",
                  selected
                    ? "bg-card font-semibold text-blue-ink shadow-sm dark:bg-blue-soft"
                    : "text-ink-2 hover:bg-foreground/5 hover:text-foreground",
                )}
              >
                <button
                  onClick={() => setActiveTab(tab.id)}
                  aria-pressed={selected}
                  className="flex h-full items-center gap-1.5 rounded-full pr-1 pl-2.5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <StatusMark tab={tab} />
                  <Icon className="size-3.5 shrink-0" />
                  <span className="max-w-[140px] truncate">{tab.server.name}</span>
                </button>
                <button
                  onClick={() => void closeTab(tab.id)}
                  aria-label={`Close the ${SESSION_NAMES[tab.type]} session on ${tab.server.name}`}
                  className="grid size-5 place-items-center rounded-full opacity-70 outline-none transition-opacity hover:bg-foreground/10 hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X className="size-3" />
                </button>
              </div>
            );
          })}
        </div>

        <Popover open={addPopoverOpen} onOpenChange={setAddPopoverOpen}>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Open a session" title="Open a session">
              <Plus />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="max-h-(--radix-popover-content-available-height) w-80 overflow-y-auto bg-popover! p-2">
            {lastSessions.names.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  lastSessions.reopen();
                  setAddPopoverOpen(false);
                }}
                className="mb-1 flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left outline-none hover:bg-track focus-visible:ring-2 focus-visible:ring-ring"
              >
                <History className="mx-1 size-4 shrink-0 text-blue-ink" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium">
                    Reopen last session{lastSessions.names.length === 1 ? "" : "s"}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">{lastSessions.names.join(", ")}</span>
                </span>
              </button>
            )}
            <p className="px-2 pt-1 pb-2 text-[11px] font-semibold text-muted-foreground">Open a session</p>
            {servers.length === 0 ? (
              <p className="px-2 pb-2 text-[13px] text-muted-foreground">No servers saved</p>
            ) : (
              servers.map((s) => (
                <div key={s.id} className="flex items-center gap-2 rounded-xl px-2 py-1.5 hover:bg-track">
                  <AppTile name="servers" className="size-6" />
                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{s.name}</span>
                  {TYPE_OPTIONS.filter((o) => o.value === "files" || s.protocol === "ssh").map((o) => {
                    const Icon = TYPE_ICONS[o.value];
                    return (
                      <Button
                        key={o.value}
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`${o.label} on ${s.name}`}
                        title={o.label}
                        onClick={() => addFromPopover(s, o.value)}
                      >
                        <Icon />
                      </Button>
                    );
                  })}
                </div>
              ))
            )}
          </PopoverContent>
        </Popover>
      </div>

      {/* Content panels */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {tabs.map((tab) => (
          <SessionPane key={tab.id} tab={tab} />
        ))}
      </div>
    </div>
  );
}

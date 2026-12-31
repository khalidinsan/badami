import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, CircleX, Code2, FolderOpen, History, Plus, RotateCw, SquareX, Terminal, X } from "lucide-react";
import { AppTile } from "@/components/ui/app-tile";
import { Art } from "@/components/ui/art";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { SearchField } from "@/components/ui/field";
import type { MenuDef } from "@/components/ui/menu";
import { EASE_OUT, GLIDE } from "@/components/ui/motion";
import { PageHeader } from "@/components/ui/page-header";
import {
  Popover,
  PopoverContent,
  PopoverLabel,
  PopoverRow,
  PopoverRows,
  PopoverSeparator,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { Tip } from "@/components/ui/tooltip";
import { useShowing } from "@/lib/currentView";
import { cn } from "@/lib/utils";
import { SshTerminal } from "./SshTerminal";
import { FileManager } from "./FileManager";
import { RemoteIDE } from "./ide";
import { openServerForm } from "./openServerForm";
import { serverAddress } from "./ServerCard";
import { sessionLabel, sessionTone } from "./session/sessionStatus";
import { useLastSessions } from "./session/useLastSessions";
import type { ServerCredentialRow } from "@/types/db";
import { TabActiveProvider, useTabActive } from "@/components/layout/TabActive";
import {
  isInPlace,
  SERVERS_PAGE,
  shownSession,
  useServerSessionStore,
  type SessionTab,
  type SessionType,
} from "@/stores/serverSessionStore";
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
    <span role="img" aria-label={label} className="grid size-3 shrink-0 place-items-center">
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
  const selected = useServerSessionStore((s) => shownSession(s, s.place) === tab.id);
  const isActive = pageActive && selected;
  const active = useMemo(() => ({ tabId, isActive }), [tabId, isActive]);

  return (
    <div
      className={cn(
        "absolute inset-0 px-6 pb-6",
        selected ? "visible z-10 animate-[ov-fade-in_160ms_ease-out]" : "invisible pointer-events-none z-0",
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

const TAB_NAMES: Record<SessionType, string> = { terminal: "Terminal", files: "Files", ide: "Code" };
const OPEN_LABELS: Record<SessionType, string> = {
  terminal: "Open terminal",
  files: "Open files",
  ide: "Open code editor",
};

const viewsOf = (server: Pick<ServerCredentialRow, "protocol">) =>
  TYPE_OPTIONS.filter((o) => o.value === "files" || server.protocol === "ssh");

/** `tabs` are the ones beside it. A project leaves the sessions of other servers alone. */
function tabMenu(tab: SessionTab, server: ServerCredentialRow, tabs: SessionTab[]): MenuDef {
  const { openSession, setActiveTab, closeTab, closeTabs, reconnect } = useServerSessionStore.getState();
  const others = tabs.filter((t) => t.id !== tab.id).map((t) => t.id);
  return {
    header: {
      lead: TYPE_ICONS[tab.type],
      title: `${TAB_NAMES[tab.type]} on ${server.name}`,
      subtitle: `${sessionLabel(tab)}${tab.folder ? `, in ${tab.folder}` : ""}`,
    },
    groups: [
      {
        items: [
          (tab.status === "disconnected" || tab.status === "idle") && {
            label: "Reconnect",
            icon: RotateCw,
            onSelect: () => {
              setActiveTab(tab.id);
              reconnect(tab.id);
            },
          },
          ...viewsOf(server)
            .filter((o) => o.value !== tab.type)
            .map((o) => ({
              label: OPEN_LABELS[o.value],
              icon: TYPE_ICONS[o.value],
              onSelect: () => openSession(server, o.value),
            })),
        ],
      },
      {
        items: [
          { label: "Close session", icon: X, onSelect: () => void closeTab(tab.id) },
          others.length > 0 && {
            label: "Close others",
            icon: SquareX,
            onSelect: () => {
              setActiveTab(tab.id);
              void closeTabs(others);
            },
          },
          others.length > 0 && {
            label: "Close all",
            icon: CircleX,
            onSelect: () => void closeTabs(tabs.map((t) => t.id)),
          },
        ],
      },
    ],
  };
}

/** From this many servers on, the list has a search field */
const SEARCH_FROM = 7;

/** Choose a server and a view. Always starts a new session. */
function OpenSessionList({ onDone }: { onDone: () => void }) {
  const { tabs, place, addTab } = useServerSessionStore();
  const servers = useServerStore((s) => s.servers).filter((s) => isInPlace(s, place));
  const lastSessions = useLastSessions(place);
  const [query, setQuery] = useState("");
  const listRef = useRef<HTMLDivElement>(null);

  if (servers.length === 0) {
    return (
      <div className="flex flex-col items-center gap-1 px-6 pt-4 pb-5 text-center">
        <Art name="server" className="size-28" />
        <p className="font-display text-[17px] font-semibold">No servers yet</p>
        <p className="mb-2 text-[13px] text-ink-2">Add one, then open a session here.</p>
        <Button
          onClick={() => {
            onDone();
            openServerForm({ projectId: place === SERVERS_PAGE ? undefined : place });
          }}
        >
          <Plus />
          Add server
        </Button>
      </div>
    );
  }

  const open = (server: ServerCredentialRow, type: SessionType) => {
    addTab(server, type);
    onDone();
  };
  const words = query.trim().toLowerCase();
  const found = servers.filter((s) => `${s.name} ${s.host} ${s.username}`.toLowerCase().includes(words));

  const move = (e: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-main]") ?? [])];
    if (!step || rows.length === 0) return;
    e.preventDefault();
    const at = rows.findIndex((row) => row.parentElement!.contains(e.target as Node));
    rows[at < 0 ? (step > 0 ? 0 : rows.length - 1) : (at + step + rows.length) % rows.length].focus();
  };

  return (
    <div ref={listRef} onKeyDown={move}>
      {servers.length >= SEARCH_FROM && (
        <SearchField
          value={query}
          onChange={setQuery}
          label="Find a server"
          autoFocus
          onKeyDown={(e) => {
            if (e.key === "Enter" && found[0]) open(found[0], viewsOf(found[0])[0].value);
          }}
          className="mb-1.5"
        />
      )}
      <PopoverRows onKeyDown={undefined}>
        {lastSessions.names.length > 0 && !words && (
          <>
            <PopoverRow
              data-main=""
              icon={History}
              sub={lastSessions.names.join(", ")}
              onClick={() => {
                lastSessions.reopen();
                onDone();
              }}
            >
              {lastSessions.names.length === 1
                ? "Reopen last session"
                : `Reopen last ${lastSessions.names.length} sessions`}
            </PopoverRow>
            <PopoverSeparator />
          </>
        )}
        <PopoverLabel>Open a session</PopoverLabel>
        {found.length === 0 && <p className="px-2.5 pt-1 pb-2 text-[13px] text-ink-2">No servers match. Try another word.</p>}
        {found.map((s) => {
          const openCount = tabs.filter((t) => t.server.id === s.id).length;
          const views = viewsOf(s);
          return (
            <div
              key={s.id}
              data-row=""
              className="group/server relative z-[1] flex min-h-12 items-center gap-2.5 rounded-[10px] px-2.5 py-1.5"
            >
              <button
                type="button"
                data-main=""
                aria-label={`${OPEN_LABELS[views[0].value]} on ${s.name}`}
                onClick={() => open(s, views[0].value)}
                className="absolute inset-0 rounded-[10px] outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-100"
              />
              <AppTile name="servers" className="size-7" />
              <span className="pointer-events-none min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="truncate text-[13px] leading-[18px] font-semibold">{s.name}</span>
                  {openCount > 0 && <Badge variant="success">{openCount} open</Badge>}
                </span>
                <span className="block truncate text-xs leading-4 text-muted-foreground">{serverAddress(s)}</span>
              </span>
              <span className="relative flex shrink-0 gap-1">
                {views.map((o) => {
                  const Icon = TYPE_ICONS[o.value];
                  return (
                    <Button
                      key={o.value}
                      variant="secondary"
                      size="sm"
                      className="h-7 px-2.5 text-xs group-focus-within/server:bg-card group-hover/server:bg-card [&_svg]:size-3.5"
                      aria-label={`${o.label} on ${s.name}`}
                      onClick={() => open(s, o.value)}
                    >
                      <Icon />
                      {o.label}
                    </Button>
                  );
                })}
              </span>
            </div>
          );
        })}
      </PopoverRows>
    </div>
  );
}

export function ServerSessionTabs() {
  const servers = useServerStore((s) => s.servers);
  const store = useServerSessionStore();
  const { openSession, closeTab, setActiveTab, showList } = store;
  const activeTabId = shownSession(store, store.place);
  const tabs = store.tabs.filter((t) => isInPlace(t.server, store.place));
  const [addPopoverOpen, setAddPopoverOpen] = useState(false);
  const pillId = useId();
  const active = tabs.find((t) => t.id === activeTabId);
  const server = active && (servers.find((s) => s.id === active.server.id) ?? active.server);

  const stripRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    stripRef.current
      ?.querySelector(`[data-session="${activeTabId}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center pl-6">
        <Tip label="Back to the server list. Sessions stay connected.">
          <Button variant="outline" size="icon-sm" onClick={() => showList()} aria-label="Back to the server list">
            <ArrowLeft />
          </Button>
        </Tip>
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
        <div ref={stripRef} className="relative flex min-w-0 items-center gap-1.5 overflow-x-auto py-0.5">
          <AnimatePresence initial={false} mode="popLayout">
            {tabs.map((tab) => {
              const Icon = TYPE_ICONS[tab.type];
              const selected = activeTabId === tab.id;
              const row = servers.find((s) => s.id === tab.server.id) ?? tab.server;
              // Two tabs of one server differ by their folder
              const folder = tab.folder && (tab.folder.split("/").filter(Boolean).pop() ?? "/");
              return (
                <motion.div
                  key={tab.id}
                  data-session={tab.id}
                  layout="position"
                  initial={{ opacity: 0, scale: 0.9 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.95, transition: { duration: 0.2 } }}
                  transition={{ duration: 0.26, ease: EASE_OUT }}
                  className="shrink-0"
                >
                  <ContextMenu>
                    <ContextMenuTrigger asChild>
                      <div
                        className={cn(
                          "relative flex h-8 items-center rounded-full pr-1.5 text-[13px] transition-colors duration-150",
                          selected
                            ? "font-semibold text-blue-ink"
                            : "text-ink-2 hover:bg-foreground/5 hover:text-foreground",
                        )}
                      >
                        {selected && (
                          <motion.span
                            aria-hidden
                            layoutId={pillId}
                            layoutDependency={activeTabId}
                            transition={GLIDE}
                            className="absolute inset-0 rounded-full bg-card shadow-sm dark:bg-blue-soft"
                          />
                        )}
                        <button
                          onClick={() => setActiveTab(tab.id)}
                          aria-pressed={selected}
                          className="relative flex h-full items-center gap-1.5 rounded-full pr-1 pl-2.5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <StatusMark tab={tab} />
                          <Icon className="size-3.5 shrink-0" />
                          <span className="max-w-[140px] truncate">{row.name}</span>
                          {folder && (
                            <span className="max-w-24 truncate text-xs font-normal text-muted-foreground">{folder}</span>
                          )}
                        </button>
                        <button
                          onClick={() => void closeTab(tab.id)}
                          aria-label={`Close the ${SESSION_NAMES[tab.type]} session on ${row.name}`}
                          className="relative grid size-5 place-items-center rounded-full opacity-70 outline-none transition-opacity hover:bg-foreground/10 hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <X className="size-3" />
                        </button>
                      </div>
                    </ContextMenuTrigger>
                    <ContextMenuContent menu={() => tabMenu(tab, row, tabs)} />
                  </ContextMenu>
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>

        <Popover open={addPopoverOpen} onOpenChange={setAddPopoverOpen}>
          <Tip label="Open a session">
            <PopoverTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="Open a session">
                <Plus />
              </Button>
            </PopoverTrigger>
          </Tip>
          <PopoverContent align="start" className={cn("bg-popover! p-1.5", servers.length > 0 && "w-[500px]")}>
            <OpenSessionList onDone={() => setAddPopoverOpen(false)} />
          </PopoverContent>
        </Popover>
      </div>

      {/* Content panels */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {/* All of them, so that they stay connected while a project shows only its own */}
        {store.tabs.map((tab) => (
          <SessionPane key={tab.id} tab={tab} />
        ))}
      </div>
    </div>
  );
}

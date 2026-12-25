import { useEffect, useState, useMemo } from "react";
import { Command } from "cmdk";
import Fuse from "fuse.js";
import {
  AlertCircle,
  Loader2,
  FolderKanban,
  CheckSquare,
  FileText,
  Search,
  ArrowRight,
  KeyRound,
  Server,
  Globe,
  Zap,
  Database,
  HardDrive,
  Stethoscope,
  Play,
  Square,
} from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { EmptyState, LoadingState } from "@/components/ui/view-state";
import { toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import * as projectQueries from "@/db/queries/projects";
import * as taskQueries from "@/db/queries/tasks";
import * as credentialQueries from "@/db/queries/credentials";
import * as serverQueries from "@/db/queries/servers";
import * as apiQueries from "@/db/queries/api";
import * as dbClientQueries from "@/db/queries/dbClient";
import { db } from "@/db/client";
import { invoke } from "@tauri-apps/api/core";
import { isMacOS } from "@/lib/platform";
import { useSettingsStore } from "@/stores/settingsStore";
import { LOCAL_DEV_ENABLED_SETTING_KEY } from "@/types/localDev";

// ── Types ───────────────────────────────────────────────────────────

interface SearchItem {
  id: string;
  type: "project" | "task" | "page" | "credential" | "server" | "api_collection" | "api_request" | "db_connection" | "command";
  title: string;
  subtitle?: string;
  /** Opened with `useOpenTarget` in the main window */
  route: string;
}

type CategoryFilter = "all" | "projects" | "tasks" | "servers" | "credentials" | "api" | "database" | "commands";

// ── Recent items (localStorage) ─────────────────────────────────────

const RECENT_KEY = "badami_search_recent";
const MAX_RECENT = 10;

function getRecentItems(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
  } catch { return []; }
}

function addRecentItem(id: string) {
  const recent = getRecentItems().filter((r) => r !== id);
  recent.unshift(id);
  localStorage.setItem(RECENT_KEY, JSON.stringify(recent.slice(0, MAX_RECENT)));
}

// ── Commands (quick actions) ────────────────────────────────────────

const COMMANDS: SearchItem[] = [
  { id: "cmd-new-project", type: "command", title: "New Project", subtitle: "Create a new project", route: "/projects?create=1" },
  { id: "cmd-new-task", type: "command", title: "New Task", subtitle: "Create a new task", route: "/tasks?create=1" },
  { id: "cmd-planning", type: "command", title: "Go to Planning", subtitle: "Daily planning & calendar", route: "/planning" },
  { id: "cmd-projects", type: "command", title: "Go to Projects", subtitle: "All projects", route: "/projects" },
  { id: "cmd-tasks", type: "command", title: "Go to Tasks", subtitle: "Task management", route: "/tasks" },
  { id: "cmd-servers", type: "command", title: "Go to Servers", subtitle: "SSH & FTP servers", route: "/servers" },
  { id: "cmd-credentials", type: "command", title: "Go to Credentials", subtitle: "Credential vault", route: "/credentials" },
  { id: "cmd-api", type: "command", title: "Go to API", subtitle: "REST API tool", route: "/api" },
  { id: "cmd-database", type: "command", title: "Go to Database", subtitle: "Database client", route: "/database" },
  { id: "cmd-ai", type: "command", title: "Go to AI Chat", subtitle: "Chat with an AI model", route: "/ai" },
  { id: "cmd-stats", type: "command", title: "Go to Statistics", subtitle: "Focus & pomodoro stats", route: "/stats" },
  { id: "cmd-settings", type: "command", title: "Go to Settings", subtitle: "App settings", route: "/settings" },
  { id: "cmd-about", type: "command", title: "About Badami", subtitle: "Version & info", route: "/about" },
];

// Local Dev is macOS-only and can be turned off, as in the sidebar.
const LOCAL_DEV_COMMANDS: SearchItem[] = [
  { id: "cmd-ld-open", type: "command", title: "Go to Local Dev", subtitle: "Local nginx / PHP-FPM / MariaDB stack", route: "/local-dev" },
  { id: "cmd-ld-start-stack", type: "command", title: "Local Dev: Start stack", subtitle: "Start all web and database services", route: "/local-dev?run=start" },
  { id: "cmd-ld-stop-stack", type: "command", title: "Local Dev: Stop stack", subtitle: "Stop all services", route: "/local-dev?run=stop" },
  { id: "cmd-ld-doctor", type: "command", title: "Local Dev: Open Doctor", subtitle: "Diagnostics and repairs", route: "/local-dev?run=doctor" },
];

// ── Data ────────────────────────────────────────────────────────────

const selected = (page: string, id: string) => `/${page}?selected=${encodeURIComponent(id)}`;
const project = (path: string, name?: string) =>
  name ? `${path}?title=${encodeURIComponent(name)}` : path;

/** Loaded separately, so that one failure doesn't hide the rest. */
const SOURCES: { label: string; load: () => Promise<SearchItem[]> }[] = [
  {
    label: "projects",
    load: async () =>
      (await projectQueries.getProjects()).map((p) => ({
        id: p.id,
        type: "project",
        title: p.name,
        subtitle: p.status,
        route: project(`/projects/${p.id}`, p.name),
      })),
  },
  {
    label: "tasks",
    load: async () =>
      (await taskQueries.getTasks()).map((t) => ({
        id: t.id,
        type: "task",
        title: t.title,
        subtitle: t.status,
        route: selected("tasks", t.id),
      })),
  },
  {
    label: "pages",
    load: async () => {
      const rows = await db
        .selectFrom("pages")
        .leftJoin("projects", "projects.id", "pages.project_id")
        .select([
          "pages.id",
          "pages.title",
          "pages.category",
          "pages.project_id",
          "projects.name as project_name",
        ])
        .orderBy("pages.created_at", "desc")
        .execute();
      return rows.map((p) => ({
        id: p.id,
        type: "page",
        title: p.title,
        subtitle: [p.project_name, p.category].filter(Boolean).join(" · "),
        route: project(`/projects/${p.project_id}/pages/${p.id}`, p.project_name ?? undefined),
      }));
    },
  },
  {
    label: "credentials",
    load: async () =>
      (await credentialQueries.getAllCredentials()).map((c) => ({
        id: c.id,
        type: "credential",
        title: c.name,
        subtitle: [c.type, c.username, c.service_name, c.url].filter(Boolean).join(" · "),
        route: selected("credentials", c.id),
      })),
  },
  {
    label: "servers",
    load: async () =>
      (await serverQueries.getAllServers()).map((s) => ({
        id: s.id,
        type: "server",
        title: s.name,
        subtitle: `${s.protocol.toUpperCase()} · ${s.host}:${s.port}`,
        route: selected("servers", s.id),
      })),
  },
  {
    label: "API collections",
    load: async () =>
      (await apiQueries.getAllCollections()).map((c) => ({
        id: c.id,
        type: "api_collection",
        title: c.name,
        subtitle: c.description ?? undefined,
        route: selected("api", c.id),
      })),
  },
  {
    label: "API requests",
    load: async () => {
      const rows = await db
        .selectFrom("api_requests")
        .select(["id", "name", "method", "url"])
        .orderBy("created_at", "desc")
        .execute();
      return rows.map((r) => ({
        id: r.id,
        type: "api_request",
        title: r.name,
        subtitle: `${r.method} · ${r.url}`,
        route: selected("api", r.id),
      }));
    },
  },
  {
    label: "database connections",
    load: async () =>
      (await dbClientQueries.getConnections()).map((d) => ({
        id: d.id,
        type: "db_connection",
        title: d.name,
        subtitle: d.engine === "sqlite" ? "SQLITE" : `${d.engine.toUpperCase()} · ${d.host}:${d.port}`,
        route: selected("database", d.id),
      })),
  },
];

const FUSE_OPTIONS = {
  keys: [{ name: "title", weight: 2 }, { name: "subtitle", weight: 1 }],
  threshold: 0.35,
};

const CATEGORY_TYPES: Record<Exclude<CategoryFilter, "all">, SearchItem["type"][]> = {
  projects: ["project", "page"],
  tasks: ["task"],
  servers: ["server"],
  credentials: ["credential"],
  api: ["api_collection", "api_request"],
  database: ["db_connection"],
  commands: ["command"],
};

const PREFIXES: Record<string, CategoryFilter> = {
  ">": "commands",
  "#": "tasks",
  "@": "servers",
  "/": "projects",
};

// ── Component ───────────────────────────────────────────────────────

type CommandPaletteProps =
  | {
      open: boolean;
      onOpenChange: (open: boolean) => void;
      onNavigate: (route: string) => void;
      isWindow?: false;
    }
  | { isWindow: true; onClose: () => void };

export function CommandPalette(props: CommandPaletteProps) {
  if (props.isWindow) {
    const openInMain = async (route: string) => {
      try {
        await invoke("navigate_main_window", { path: route });
        props.onClose();
      } catch (err) {
        toastError("Couldn't open it in the main window", err);
      }
    };
    return (
      <div className="flex h-screen flex-col overflow-hidden bg-background">
        <PaletteContent isWindow onOpen={openInMain} onClose={props.onClose} />
      </div>
    );
  }

  const { open, onOpenChange, onNavigate } = props;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="top-[12vh] block translate-y-0 border-0 bg-transparent p-0 shadow-none sm:max-w-[560px]"
      >
        <DialogTitle className="sr-only">Search</DialogTitle>
        <DialogDescription className="sr-only">
          Search your items or run a command
        </DialogDescription>
        <PaletteContent
          onOpen={(route) => {
            onOpenChange(false);
            onNavigate(route);
          }}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function PaletteContent({
  isWindow = false,
  onOpen,
  onClose,
}: {
  isWindow?: boolean;
  onOpen: (route: string) => void;
  onClose: () => void;
}) {
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<SearchItem[]>([]);
  const [failed, setFailed] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [category, setCategory] = useState<CategoryFilter>("all");
  const localDevEnabled = useSettingsStore(
    (s) => isMacOS() && (s.settings[LOCAL_DEV_ENABLED_SETTING_KEY] ?? "true") !== "false",
  );

  const prefix = PREFIXES[search.trimStart()[0]];
  const effectiveCategory = prefix ?? category;
  const effectiveSearch = prefix ? search.trimStart().slice(1).trim() : search.trim();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void Promise.allSettled(SOURCES.map((source) => source.load())).then((results) => {
      if (cancelled) return;
      setFound(results.flatMap((r) => (r.status === "fulfilled" ? r.value : [])));
      setFailed(
        results.flatMap((r, i) => {
          if (r.status === "fulfilled") return [];
          console.error(`Search: couldn't load ${SOURCES[i].label}`, r.reason);
          return [SOURCES[i].label];
        }),
      );
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const pool = useMemo(() => {
    const items = [...found, ...(localDevEnabled ? LOCAL_DEV_COMMANDS : []), ...COMMANDS];
    if (effectiveCategory === "all") return items;
    const types = CATEGORY_TYPES[effectiveCategory];
    return items.filter((i) => types.includes(i.type));
  }, [found, localDevEnabled, effectiveCategory]);

  const fuse = useMemo(() => new Fuse(pool, FUSE_OPTIONS), [pool]);

  const filtered = useMemo(() => {
    if (effectiveSearch) return fuse.search(effectiveSearch, { limit: 25 }).map((r) => r.item);
    // Recent items first, then the rest
    const recentIds = getRecentItems();
    const recent = recentIds.flatMap((id) => pool.find((i) => i.id === id) ?? []);
    return [...recent, ...pool.filter((i) => !recentIds.includes(i.id))].slice(0, 25);
  }, [effectiveSearch, fuse, pool]);

  const handleSelect = (item: SearchItem) => {
    addRecentItem(item.id);
    onOpen(item.route);
  };

  const getIcon = (type: string, id?: string) => {
    // Local Dev commands get domain-specific icons so they stand out from
    // the generic "navigate" command set.
    if (id === "cmd-ld-open") return <HardDrive className="h-4 w-4 shrink-0 text-sky-500" />;
    if (id === "cmd-ld-start-stack") return <Play className="h-4 w-4 shrink-0 text-emerald-500" />;
    if (id === "cmd-ld-stop-stack") return <Square className="h-4 w-4 shrink-0 text-red-500" />;
    if (id === "cmd-ld-doctor") return <Stethoscope className="h-4 w-4 shrink-0 text-amber-500" />;
    switch (type) {
      case "project": return <FolderKanban className="h-4 w-4 shrink-0 text-blue-500" />;
      case "task": return <CheckSquare className="h-4 w-4 shrink-0 text-orange-500" />;
      case "page": return <FileText className="h-4 w-4 shrink-0 text-purple-500" />;
      case "credential": return <KeyRound className="h-4 w-4 shrink-0 text-amber-500" />;
      case "server": return <Server className="h-4 w-4 shrink-0 text-emerald-500" />;
      case "api_collection": return <Globe className="h-4 w-4 shrink-0 text-sky-500" />;
      case "api_request": return <Zap className="h-4 w-4 shrink-0 text-violet-500" />;
      case "db_connection": return <Database className="h-4 w-4 shrink-0 text-teal-500" />;
      case "command": return <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground" />;
      default: return null;
    }
  };

  const getTypeLabel = (type: string) => {
    switch (type) {
      case "project": return "Project";
      case "task": return "Task";
      case "page": return "Page";
      case "credential": return "Credential";
      case "server": return "Server";
      case "api_collection": return "Collection";
      case "api_request": return "Request";
      case "db_connection": return "Database";
      case "command": return "Command";
      default: return type;
    }
  };

  const categories: { key: CategoryFilter; label: string; icon: React.ReactNode }[] = [
    { key: "all", label: "All", icon: <Search className="h-3 w-3" /> },
    { key: "projects", label: "Projects", icon: <FolderKanban className="h-3 w-3" /> },
    { key: "tasks", label: "Tasks", icon: <CheckSquare className="h-3 w-3" /> },
    { key: "servers", label: "Servers", icon: <Server className="h-3 w-3" /> },
    { key: "credentials", label: "Credentials", icon: <KeyRound className="h-3 w-3" /> },
    { key: "api", label: "API", icon: <Globe className="h-3 w-3" /> },
    { key: "database", label: "Database", icon: <Database className="h-3 w-3" /> },
    { key: "commands", label: "Commands", icon: <ArrowRight className="h-3 w-3" /> },
  ];

  return (
    <Command
      className={cn(
        "flex h-full flex-col overflow-hidden bg-popover/95 backdrop-blur-xl",
        isWindow
          ? "rounded-lg border border-border/30 shadow-lg"
          : "rounded-2xl border border-border/40 shadow-2xl ring-1 ring-black/[0.04]",
      )}
      shouldFilter={false}
      onKeyDown={(e) => {
        if (isWindow && e.key === "Escape") onClose();
      }}
    >
      {/* Search input */}
      <div className="flex items-center gap-3 border-b border-border/40 px-4">
        <Search className="h-4 w-4 shrink-0 text-muted-foreground/60" />
        <Command.Input
          autoFocus
          value={search}
          onValueChange={setSearch}
          placeholder="Search or type > for commands, # tasks, @ servers, / projects..."
          className="flex-1 bg-transparent py-3.5 text-sm font-medium outline-none placeholder:text-muted-foreground/40"
        />
        {!isWindow && (
          <kbd className="shrink-0 rounded-lg border border-border/50 bg-muted/40 px-2 py-0.5 text-[10px] font-medium text-muted-foreground/60">
            ESC
          </kbd>
        )}
      </div>

      {/* Category filter tabs */}
      <div className="flex items-center gap-0.5 overflow-x-auto overflow-y-hidden border-b border-border/30 px-3 py-1.5" style={{ scrollbarWidth: "none" }}>
        {categories.map((cat) => (
          <button
            key={cat.key}
            aria-pressed={effectiveCategory === cat.key}
            // Keep the focus in the search field
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => { setCategory(cat.key); if (prefix) setSearch(effectiveSearch); }}
            className={cn(
              "flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium transition-colors",
              effectiveCategory === cat.key
                ? "bg-primary/10 text-primary"
                : "text-muted-foreground/60 hover:text-muted-foreground hover:bg-muted/40",
            )}
          >
            {cat.icon}
            {cat.label}
          </button>
        ))}
      </div>

      <Command.List
        className={cn(
          "flex-1 overflow-auto px-2 py-2",
          isWindow ? "max-h-[calc(100vh-140px)]" : "max-h-[min(380px,50vh)]",
        )}
      >
        {filtered.length === 0 &&
          (loading ? (
            <LoadingState compact />
          ) : (
            <EmptyState
              compact
              icon={Search}
              title={failed.length > 0 ? "No results in what could be loaded" : "No results found"}
              description="Try a different search or category"
            />
          ))}

        {/* Results grouped by type */}
        {filtered.length > 0 && (() => {
          // Group items by type
          const groups = new Map<string, SearchItem[]>();
          for (const item of filtered) {
            const key = item.type;
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key)!.push(item);
          }

          return Array.from(groups.entries()).map(([type, groupItems]) => (
            <Command.Group key={type} heading={getTypeLabel(type) + "s"}>
              {groupItems.map((item) => (
                <Command.Item
                  key={`${item.type}-${item.id}`}
                  value={`${item.type}-${item.id}`}
                  onSelect={() => handleSelect(item)}
                  className="flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition-all duration-150 select-none hover:bg-accent/60 data-[selected=true]:bg-accent"
                >
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-muted/60">
                    {getIcon(item.type, item.id)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium leading-snug">{item.title}</p>
                    {item.subtitle && (
                      <p className="truncate text-xs leading-snug text-muted-foreground/60">{item.subtitle}</p>
                    )}
                  </div>
                  <span className="shrink-0 rounded-lg bg-muted/50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/50">
                    {getTypeLabel(item.type)}
                  </span>
                </Command.Item>
              ))}
            </Command.Group>
          ));
        })()}
      </Command.List>

      {loading && filtered.length > 0 && (
        <p role="status" className="view-state-delayed flex items-center gap-2 px-4 py-2 text-xs text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" />
          Loading your items...
        </p>
      )}
      {failed.length > 0 && !loading && (
        <div role="alert" className="flex items-center gap-2 border-t border-border/40 px-4 py-2 text-xs text-muted-foreground">
          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-destructive" />
          <span className="min-w-0 flex-1">Couldn&apos;t load {failed.join(", ")}.</span>
          <button className="shrink-0 font-medium text-primary hover:underline" onClick={() => setAttempt((n) => n + 1)}>
            Retry
          </button>
        </div>
      )}

      {/* Footer hints */}
      <div className="flex items-center gap-4 border-t border-border/40 px-4 py-2">
        <span className="flex items-center gap-1.5 text-[10px] text-muted-foreground/40">
          <kbd className="rounded border border-border/40 bg-muted/30 px-1 py-px font-mono text-[10px]">↑↓</kbd>
          navigate
        </span>
        <span className="flex items-center gap-1.5 text-[10px] text-muted-foreground/40">
          <kbd className="rounded border border-border/40 bg-muted/30 px-1 py-px font-mono text-[10px]">↵</kbd>
          open
        </span>
        <span className="flex items-center gap-1.5 text-[10px] text-muted-foreground/40">
          <kbd className="rounded border border-border/40 bg-muted/30 px-1 py-px font-mono text-[10px]">esc</kbd>
          close
        </span>
        <span className="ml-auto flex items-center gap-1.5 text-[10px] text-muted-foreground/40">
          <kbd className="rounded border border-border/40 bg-muted/30 px-1 py-px font-mono text-[10px]">&gt;</kbd>
          commands
          <kbd className="rounded border border-border/40 bg-muted/30 px-1 py-px font-mono text-[10px]">#</kbd>
          tasks
          <kbd className="rounded border border-border/40 bg-muted/30 px-1 py-px font-mono text-[10px]">@</kbd>
          servers
        </span>
      </div>
    </Command>
  );
}

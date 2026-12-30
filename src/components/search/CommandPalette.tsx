import { Fragment, useEffect, useState, useMemo } from "react";
import { Command } from "cmdk";
import Fuse from "fuse.js";
import {
  AlertCircle,
  FolderKanban,
  CheckSquare,
  FileText,
  Layers,
  Plus,
  Search,
  Sparkles,
  SquareTerminal,
  KeyRound,
  Server,
  Zap,
  Database,
  Stethoscope,
  Play,
  Square,
  type LucideIcon,
} from "lucide-react";
import { askAi } from "@/components/home/askAi";
import { TYPE_META } from "@/components/credentials/credentialMeta";
import { itemName } from "@/components/credentials/itemFilter";
import { AppTile, type TileName } from "@/components/ui/app-tile";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { EmptyState, LoadingState } from "@/components/ui/view-state";
import { VaultLocked } from "@/components/credentials/VaultLocked";
import { useVault } from "@/hooks/useVault";
import { toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import * as projectQueries from "@/db/queries/projects";
import * as taskQueries from "@/db/queries/tasks";
import * as serverQueries from "@/db/queries/servers";
import * as apiQueries from "@/db/queries/api";
import * as dbClientQueries from "@/db/queries/dbClient";
import { db } from "@/db/client";
import { invoke } from "@tauri-apps/api/core";
import { isMacOS } from "@/lib/platform";
import { isVaultLocked, listItems } from "@/lib/vaultItems";
import { useSettingsStore } from "@/stores/settingsStore";
import type { CredentialType } from "@/types/credential";
import { LOCAL_DEV_ENABLED_SETTING_KEY } from "@/types/localDev";

// ── Types ───────────────────────────────────────────────────────────

interface SearchItem {
  id: string;
  type: "project" | "task" | "page" | "credential" | "server" | "api_collection" | "api_request" | "db_connection" | "command";
  title: string;
  subtitle?: string;
  /** Opened with `openTarget` in the main window */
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

const QUICK_ACCESS: SearchItem = {
  id: "cmd-quick-access",
  type: "command",
  title: "Open Quick Access",
  subtitle: "Find a login and type or copy it",
  route: "/quick-access",
};

const COMMANDS: SearchItem[] = [
  { id: "cmd-new-project", type: "command", title: "New project", subtitle: "Create a new project", route: "/projects?create=1" },
  { id: "cmd-new-task", type: "command", title: "New task", subtitle: "Create a new task", route: "/tasks?create=1" },
  { id: "cmd-home", type: "command", title: "Go to Home", subtitle: "Today, what is open, and what you did last", route: "/home" },
  { id: "cmd-planning", type: "command", title: "Go to Planning", subtitle: "Daily planning and calendar", route: "/planning" },
  { id: "cmd-projects", type: "command", title: "Go to Projects", subtitle: "All projects", route: "/projects" },
  { id: "cmd-tasks", type: "command", title: "Go to Tasks", subtitle: "Task management", route: "/tasks" },
  { id: "cmd-servers", type: "command", title: "Go to Servers", subtitle: "SSH and FTP servers", route: "/servers" },
  { id: "cmd-credentials", type: "command", title: "Go to Credentials", subtitle: "Credential vault", route: "/credentials" },
  { id: "cmd-api", type: "command", title: "Go to API", subtitle: "REST API tool", route: "/api" },
  { id: "cmd-database", type: "command", title: "Go to Database", subtitle: "Database client", route: "/database" },
  { id: "cmd-ai", type: "command", title: "Go to AI Chat", subtitle: "Chat with an AI model", route: "/ai" },
  { id: "cmd-stats", type: "command", title: "Go to Statistics", subtitle: "Focus and pomodoro stats", route: "/stats" },
  QUICK_ACCESS,
  { id: "cmd-settings", type: "command", title: "Go to Settings", subtitle: "App settings", route: "/settings" },
  { id: "cmd-about", type: "command", title: "About Badami", subtitle: "Version and info", route: "/about" },
];

// Local Dev is macOS-only and can be turned off, as in the sidebar.
const LOCAL_DEV_COMMANDS: SearchItem[] = [
  { id: "cmd-ld-open", type: "command", title: "Go to Local Dev", subtitle: "Local nginx, PHP-FPM, and MariaDB", route: "/local-dev" },
  { id: "cmd-ld-start-stack", type: "command", title: "Local Dev: Start stack", subtitle: "Start all web and database services", route: "/local-dev?run=start" },
  { id: "cmd-ld-stop-stack", type: "command", title: "Local Dev: Stop stack", subtitle: "Stop all services", route: "/local-dev?run=stop" },
  { id: "cmd-ld-doctor", type: "command", title: "Local Dev: Open Doctor", subtitle: "Diagnostics and repairs", route: "/local-dev?run=doctor" },
];

// ── Data ────────────────────────────────────────────────────────────

const selected = (page: string, id: string) => `/${page}?selected=${encodeURIComponent(id)}`;
const project = (path: string, name?: string) =>
  name ? `${path}?title=${encodeURIComponent(name)}` : path;

const statusText = (status: string) =>
  status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, " ");

/** Loaded separately, so that one failure doesn't hide the rest. */
const SOURCES: { label: string; load: () => Promise<SearchItem[]> }[] = [
  {
    label: "projects",
    load: async () =>
      (await projectQueries.getProjects()).map((p) => ({
        id: p.id,
        type: "project",
        title: p.name,
        subtitle: statusText(p.status),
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
        subtitle: statusText(t.status),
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
      (await listItems()).map((c) => ({
        id: c.id,
        type: "credential",
        title: itemName(c),
        subtitle: [TYPE_META[c.type as CredentialType].name, c.username, c.service_name, ...c.urls.map((u) => u.url)]
          .filter(Boolean)
          .join(" · "),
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

const CATEGORIES: { key: CategoryFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "projects", label: "Projects" },
  { key: "tasks", label: "Tasks" },
  { key: "servers", label: "Servers" },
  { key: "credentials", label: "Credentials" },
  { key: "api", label: "API" },
  { key: "database", label: "Database" },
  { key: "commands", label: "Commands" },
];

const TYPES: Record<SearchItem["type"], { group: string; icon: LucideIcon }> = {
  project: { group: "Projects", icon: FolderKanban },
  task: { group: "Tasks", icon: CheckSquare },
  page: { group: "Pages", icon: FileText },
  credential: { group: "Credentials", icon: KeyRound },
  server: { group: "Servers", icon: Server },
  api_collection: { group: "API collections", icon: Layers },
  api_request: { group: "API requests", icon: Zap },
  db_connection: { group: "Databases", icon: Database },
  command: { group: "Commands", icon: SquareTerminal },
};

/** Pages have their glass icon, actions a line icon */
const COMMAND_ICONS: Record<string, LucideIcon | TileName> = {
  "cmd-new-project": Plus,
  "cmd-new-task": Plus,
  "cmd-home": "home",
  "cmd-planning": "planning",
  "cmd-projects": "projects",
  "cmd-tasks": "tasks",
  "cmd-servers": "servers",
  "cmd-credentials": "credentials",
  "cmd-api": "api",
  "cmd-database": "database",
  "cmd-ai": "ai",
  "cmd-stats": "stats",
  "cmd-quick-access": KeyRound,
  "cmd-settings": "settings",
  "cmd-about": "about",
  "cmd-ld-open": "localdev",
  "cmd-ld-start-stack": Play,
  "cmd-ld-stop-stack": Square,
  "cmd-ld-doctor": Stethoscope,
};

const ENTER_KEY = isMacOS() ? "Return" : "Enter";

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
      <div className="bg-aura h-screen overflow-hidden">
        <PaletteContent isWindow onOpen={openInMain} onClose={props.onClose} />
      </div>
    );
  }

  const { open, onOpenChange, onNavigate } = props;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="top-[12vh] block translate-y-0 overflow-hidden bg-glass p-0 backdrop-blur-2xl sm:max-w-[620px]"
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
          onAsk={(question) => {
            onOpenChange(false);
            void askAi(question);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function PaletteContent({
  isWindow = false,
  onOpen,
  onClose,
  onAsk,
}: {
  isWindow?: boolean;
  onOpen: (route: string) => void;
  onClose: () => void;
  /** Not in the Quick Search window, which has no chat */
  onAsk?: (question: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<SearchItem[]>([]);
  const [failed, setFailed] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  // Locking also has to take the names out of the results
  const { vaultStatus } = useVault();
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
          // Not a failure: it says so itself, with a way to unlock
          if (r.status === "fulfilled" || isVaultLocked(r.reason)) return [];
          console.error(`Search: couldn't load ${SOURCES[i].label}`, r.reason);
          return [SOURCES[i].label];
        }),
      );
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [attempt, vaultStatus]);

  const pool = useMemo(() => {
    // The Quick Search window has taken the place of the app to type into
    const commands = isWindow ? COMMANDS.filter((c) => c !== QUICK_ACCESS) : COMMANDS;
    const items = [...found, ...(localDevEnabled ? LOCAL_DEV_COMMANDS : []), ...commands];
    if (effectiveCategory === "all") return items;
    const types = CATEGORY_TYPES[effectiveCategory];
    return items.filter((i) => types.includes(i.type));
  }, [found, localDevEnabled, effectiveCategory, isWindow]);

  const fuse = useMemo(() => new Fuse(pool, FUSE_OPTIONS), [pool]);

  const filtered = useMemo(() => {
    if (effectiveSearch) return fuse.search(effectiveSearch, { limit: 25 }).map((r) => r.item);
    // Recent items first, then the rest
    const recentIds = getRecentItems();
    const recent = recentIds.flatMap((id) => pool.find((i) => i.id === id) ?? []);
    return [...recent, ...pool.filter((i) => !recentIds.includes(i.id))].slice(0, 25);
  }, [effectiveSearch, fuse, pool]);

  // The best result is always the selected one, also after more items arrived
  const [selectedRow, setSelectedRow] = useState("");
  useEffect(() => {
    const best = filtered[0];
    setSelectedRow(best ? `${best.type}-${best.id}` : "ask-ai");
  }, [filtered]);

  const handleSelect = (item: SearchItem) => {
    addRecentItem(item.id);
    onOpen(item.route);
  };

  // Grouped by kind, in the order of the best result of each
  const groups = new Map<SearchItem["type"], SearchItem[]>();
  for (const item of filtered) {
    const group = groups.get(item.type);
    if (group) group.push(item);
    else groups.set(item.type, [item]);
  }

  return (
    <Command
      label="Search"
      value={selectedRow}
      onValueChange={setSelectedRow}
      className={cn("flex flex-col", isWindow && "h-full")}
      shouldFilter={false}
      onKeyDown={(e) => {
        if (isWindow && e.key === "Escape") onClose();
      }}
    >
      {/* Search input */}
      <div className="flex shrink-0 items-center gap-3 px-5">
        <Search className="size-5 shrink-0 text-primary" />
        <Command.Input
          autoFocus
          value={search}
          onValueChange={setSearch}
          placeholder="Search or run a command"
          className="h-14 min-w-0 flex-1 bg-transparent text-lg font-medium outline-none placeholder:font-normal placeholder:text-muted-foreground"
        />
        <Key>Esc</Key>
      </div>

      {/* Category filter */}
      <div
        className="flex shrink-0 items-center gap-1 overflow-x-auto overflow-y-hidden border-b border-border px-4 pb-2.5"
        style={{ scrollbarWidth: "none" }}
      >
        {CATEGORIES.map((cat) => (
          <button
            key={cat.key}
            aria-pressed={effectiveCategory === cat.key}
            // Keep the focus in the search field
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => { setCategory(cat.key); if (prefix) setSearch(effectiveSearch); }}
            className={cn(
              "shrink-0 rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
              effectiveCategory === cat.key
                ? "bg-blue-soft text-blue-ink"
                : "text-ink-2 hover:bg-track hover:text-foreground",
            )}
          >
            {cat.label}
          </button>
        ))}
      </div>

      <Command.List
        className={cn(
          "scroll-py-2 overflow-auto p-2.5",
          isWindow ? "min-h-0 flex-1" : "max-h-[min(400px,46vh)]",
        )}
      >
        {filtered.length === 0 &&
          (loading ? (
            <LoadingState compact label="Loading your items" />
          ) : (
            <EmptyState
              compact
              art="searchempty"
              title={effectiveSearch ? `Nothing matches "${effectiveSearch}"` : "Nothing here yet"}
              description={
                failed.length > 0
                  ? "Some items couldn't be loaded, so this may not be everything."
                  : effectiveCategory === "all"
                    ? "Check the spelling, or try fewer words."
                    : "Try another word, or search in all kinds of items."
              }
              action={
                effectiveCategory !== "all" && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setCategory("all");
                      setSearch(effectiveSearch);
                    }}
                  >
                    Search everything
                  </Button>
                )
              }
              className="[overflow-wrap:anywhere] [&_img]:size-28 [@media(max-height:560px)]:gap-1 [@media(max-height:560px)]:py-1 [@media(max-height:560px)]:[&_img]:size-16"
            />
          ))}

        {Array.from(groups, ([type, items]) => (
          <Command.Group
            key={type}
            heading={TYPES[type].group}
            className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted-foreground"
          >
            {items.map((item) => (
              <PaletteRow
                key={item.id}
                value={`${item.type}-${item.id}`}
                icon={COMMAND_ICONS[item.id] ?? TYPES[item.type].icon}
                title={item.title}
                subtitle={item.subtitle}
                onSelect={() => handleSelect(item)}
              />
            ))}
          </Command.Group>
        ))}

        {onAsk && effectiveSearch && !loading && (
          <div className="mt-2 border-t border-border pt-2">
            <PaletteRow
              value="ask-ai"
              icon={Sparkles}
              title={`Ask Badami AI about "${effectiveSearch}"`}
              onSelect={() => onAsk(effectiveSearch)}
            />
          </div>
        )}
      </Command.List>

      {(effectiveCategory === "all" || effectiveCategory === "credentials") && (
        <VaultLocked
          text="Credentials are left out while the vault is locked."
          reason="Unlock the vault to search your credentials too."
          className="mx-4 mb-2 shrink-0 text-xs"
        />
      )}
      {loading && filtered.length > 0 && (
        <p role="status" className="view-state-delayed flex shrink-0 items-center gap-2 px-5 py-2 text-xs text-muted-foreground">
          <Spinner className="size-3.5 text-primary" />
          Loading your items
        </p>
      )}
      {failed.length > 0 && !loading && (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-t border-border px-5 py-2 text-xs text-ink-2">
          <AlertCircle className="size-3.5 shrink-0 text-danger-ink" />
          <span className="min-w-0 flex-1">Couldn&apos;t load {failed.join(", ")}.</span>
          <button
            className="shrink-0 font-semibold text-blue-ink hover:underline"
            onClick={() => setAttempt((n) => n + 1)}
          >
            Try again
          </button>
        </div>
      )}

      {/* Footer hints */}
      <div className="flex shrink-0 items-center gap-1.5 overflow-hidden border-t border-border px-5 py-2.5 text-[11px] whitespace-nowrap text-muted-foreground">
        <Key>↑↓</Key>
        <span className="mr-2">move</span>
        <Key>{ENTER_KEY}</Key>
        <span>open</span>
        <span className="flex-1" />
        {Object.entries(PREFIXES).map(([key, name]) => (
          <Fragment key={key}>
            <Key>{key}</Key>
            <span className="mr-2 last:mr-0">{name}</span>
          </Fragment>
        ))}
      </div>
    </Command>
  );
}

function Key({ children }: { children: string }) {
  return (
    <kbd className="shrink-0 rounded-md bg-track px-1.5 py-0.5 font-sans text-[11px] font-semibold text-ink-2">
      {children}
    </kbd>
  );
}

function PaletteRow({
  value,
  icon: Icon,
  title,
  subtitle,
  onSelect,
}: {
  value: string;
  icon: LucideIcon | TileName;
  title: string;
  subtitle?: string;
  onSelect: () => void;
}) {
  return (
    <Command.Item
      value={value}
      onSelect={onSelect}
      className="group flex cursor-pointer items-center gap-3 rounded-2xl px-2.5 py-2 text-sm select-none data-[selected=true]:bg-lead data-[selected=true]:elev-blue data-[selected=true]:text-white"
    >
      {typeof Icon === "string" ? (
        // The plate keeps a blue icon visible on the blue of the selected row
        <span className="grid size-9 shrink-0 place-items-center rounded-xl group-data-[selected=true]:bg-card">
          <AppTile name={Icon} className="size-7" />
        </span>
      ) : (
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-blue-soft text-blue-ink group-data-[selected=true]:bg-white/20 group-data-[selected=true]:text-white">
          <Icon className="size-4" />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{title}</span>
        {subtitle && (
          <span className="block truncate text-xs text-muted-foreground group-data-[selected=true]:text-white/80">
            {subtitle}
          </span>
        )}
      </span>
      <span className="hidden shrink-0 pr-1 text-xs font-semibold group-data-[selected=true]:block">
        {ENTER_KEY}
      </span>
    </Command.Item>
  );
}

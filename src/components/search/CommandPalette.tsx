import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Command } from "cmdk";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import Fuse from "fuse.js";
import {
  ArrowRight,
  Asterisk,
  ChevronRight,
  Code2,
  Copy,
  FolderKanban,
  FolderOpen,
  CheckSquare,
  FileText,
  Layers,
  Package,
  Plus,
  Search,
  Sparkles,
  SquarePlus,
  SquareTerminal,
  KeyRound,
  Server,
  Zap,
  Database,
  Stethoscope,
  Play,
  Square,
  Timer,
  User,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { askAi } from "@/components/home/askAi";
import { TYPE_META } from "@/components/credentials/credentialMeta";
import { copyFromItem, mainSecretOf } from "@/components/credentials/itemActions";
import { itemName } from "@/components/credentials/itemFilter";
import { loadRecentItems, type RecentItem } from "@/components/home/recentItems";
import { AppTile, type TileName } from "@/components/ui/app-tile";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Keys } from "@/components/ui/keys";
import type { MenuDef } from "@/components/ui/menu";
import { SkeletonSwap } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Plate, TONE, type Tone } from "@/components/ui/plate";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/view-state";
import { VaultLocked } from "@/components/credentials/VaultLocked";
import { useVault } from "@/hooks/useVault";
import { errorText, toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import * as projectQueries from "@/db/queries/projects";
import * as taskQueries from "@/db/queries/tasks";
import * as serverQueries from "@/db/queries/servers";
import * as apiQueries from "@/db/queries/api";
import * as dbClientQueries from "@/db/queries/dbClient";
import { getShelfItems, type ShelfItem } from "@/db/queries/shelf";
import { db } from "@/db/client";
import { invoke } from "@tauri-apps/api/core";
import { showQuickAdd } from "@/lib/openTarget";
import { isMacOS } from "@/lib/platform";
import { isPicture } from "@/lib/storedFiles";
import { isVaultLocked, listItems } from "@/lib/vaultItems";
import { useSettingsStore } from "@/stores/settingsStore";
import type { CredentialType } from "@/types/credential";
import { LOCAL_DEV_ENABLED_SETTING_KEY } from "@/types/localDev";

dayjs.extend(relativeTime);

// ── Types ───────────────────────────────────────────────────────────

interface SearchItem {
  id: string;
  type: "project" | "task" | "page" | "shelf" | "credential" | "server" | "api_collection" | "api_request" | "db_connection" | "command";
  title: string;
  subtitle?: string;
  /** Opened with `openTarget` in the main window */
  route: string;
  /** What else can be done with it. `open` goes to a route in the main window. */
  actions?: (open: (route: string) => void) => MenuDef["groups"];
}

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} copied`, { icon: <Copy /> });
  } catch (err) {
    toastError(`Couldn't copy the ${what.toLowerCase()}`, err);
  }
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

const QUICK_ADD = "/quick-add";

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
  { id: "cmd-quick-add", type: "command", title: "Quick add", subtitle: "Write down a task, or keep something for later", route: QUICK_ADD },
  { id: "cmd-home", type: "command", title: "Go to Home", subtitle: "Today, what is open, and what you did last", route: "/home" },
  { id: "cmd-shelf", type: "command", title: "Go to Shelf", subtitle: "Things to sort", route: "/shelf" },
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

const ENGINE_NAMES: Record<string, string> = { mysql: "MySQL", mariadb: "MariaDB", postgresql: "PostgreSQL" };

const statusText = (status: string) =>
  status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, " ");

function shelfText({ title, url, files, content }: ShelfItem): string {
  if (url) return url;
  if (files.length === 0) return content ? "Note" : "Text";
  // The name of a dropped file is already the title
  return files.map((f) => f.name).filter((name) => name !== title).join(", ") || (isPicture(files[0]) ? "Picture" : "File");
}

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
        subtitle: [p.project_name && `Page in ${p.project_name}`, p.category].filter(Boolean).join(", "),
        route: project(`/projects/${p.project_id}/pages/${p.id}`, p.project_name ?? undefined),
      }));
    },
  },
  {
    label: "things on the Shelf",
    load: async () =>
      (await getShelfItems()).map((item) => ({
        id: item.id,
        type: "shelf",
        title: item.title,
        subtitle: shelfText(item),
        route: selected("shelf", item.id),
        actions: (open) => [
          {
            items: [
              { label: "Show on the Shelf", icon: ArrowRight, onSelect: () => open(selected("shelf", item.id)) },
              !!item.url && { label: "Copy link", icon: Copy, onSelect: () => void copy(item.url!, "Link") },
            ],
          },
        ],
      })),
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
          .join(", "),
        route: selected("credentials", c.id),
        actions: (open) => [
          {
            items: c.damaged
              ? []
              : [
                  { label: mainSecretOf(c.type) ? "Copy password" : "Copy", icon: Asterisk, onSelect: () => void copyFromItem(c, "password") },
                  !!c.username && { label: "Copy username", icon: User, onSelect: () => void copyFromItem(c, "username") },
                  c.has_totp === 1 && { label: "Copy one-time code", icon: Timer, onSelect: () => void copyFromItem(c, "code") },
                ],
          },
          { items: [{ label: "View details", icon: ArrowRight, onSelect: () => open(selected("credentials", c.id)) }] },
        ],
      })),
  },
  {
    label: "servers",
    load: async () =>
      (await serverQueries.getAllServers()).map((s) => ({
        id: s.id,
        type: "server",
        title: s.name,
        subtitle: `${s.protocol.toUpperCase()}, ${s.host}:${s.port}`,
        route: selected("servers", s.id),
        actions: (open) => {
          const session = (type: string) => () => open(`${selected("servers", s.id)}&session=${type}`);
          const ssh = s.protocol === "ssh";
          return [
            {
              items: [
                ssh && { label: "Open terminal", icon: SquareTerminal, onSelect: session("terminal") },
                { label: "Open files", icon: FolderOpen, onSelect: session("files") },
                ssh && { label: "Open code", icon: Code2, onSelect: session("ide") },
              ],
            },
            {
              items: [
                { label: "Show in Servers", icon: ArrowRight, onSelect: () => open(selected("servers", s.id)) },
                { label: "Copy address", icon: Copy, onSelect: () => void copy(s.host, "Address") },
              ],
            },
          ];
        },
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
        subtitle: `${r.method} ${r.url}`,
        route: selected("api", r.id),
        actions: (open) => [
          {
            items: [
              { label: "Open", icon: ArrowRight, onSelect: () => open(selected("api", r.id)) },
              { label: "Copy URL", icon: Copy, onSelect: () => void copy(r.url, "URL") },
            ],
          },
        ],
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
        subtitle: d.engine === "sqlite" ? "SQLite" : `${ENGINE_NAMES[d.engine] ?? d.engine}, ${d.host}:${d.port}`,
        route: selected("database", d.id),
        actions: (open) => [
          {
            items: [
              { label: "Open", icon: ArrowRight, onSelect: () => open(selected("database", d.id)) },
              !!d.host && { label: "Copy address", icon: Copy, onSelect: () => void copy(`${d.host}:${d.port}`, "Address") },
            ],
          },
        ],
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

const TYPES: Record<SearchItem["type"], { group: string; icon: LucideIcon; tone: Tone }> = {
  project: { group: "Projects", icon: FolderKanban, tone: "success" },
  task: { group: "Tasks", icon: CheckSquare, tone: "blue" },
  page: { group: "Pages", icon: FileText, tone: "neutral" },
  shelf: { group: "Shelf", icon: Package, tone: "success" },
  credential: { group: "Credentials", icon: KeyRound, tone: "almond" },
  server: { group: "Servers", icon: Server, tone: "blue" },
  api_collection: { group: "API collections", icon: Layers, tone: "success" },
  api_request: { group: "API requests", icon: Zap, tone: "success" },
  db_connection: { group: "Databases", icon: Database, tone: "blue" },
  command: { group: "Commands", icon: SquareTerminal, tone: "blue" },
};

/** Pages have their glass icon, actions a line icon */
const COMMAND_ICONS: Record<string, LucideIcon | TileName> = {
  "cmd-new-project": Plus,
  "cmd-new-task": Plus,
  "cmd-quick-add": SquarePlus,
  "cmd-home": "home",
  "cmd-shelf": "shelf",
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
  | { isWindow: true; onClose: () => void; /** Goes up each time the window opens */ shown: number };

export function CommandPalette(props: CommandPaletteProps) {
  if (props.isWindow) {
    return (
      <div className="h-screen overflow-hidden bg-card">
        <PaletteContent
          isWindow
          shown={props.shown}
          onOpen={async (route) => {
            // Straight over the app in use, without the main window
            const isDone = route === QUICK_ADD && (await showQuickAdd());
            if (!isDone) await invoke("navigate_main_window", { path: route });
            props.onClose();
          }}
          onClose={props.onClose}
        />
      </div>
    );
  }

  const { open, onOpenChange, onNavigate } = props;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="top-[min(12dvh,72px)] block max-h-[calc(100dvh-min(12dvh,72px)-16px)] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-[min(620px,calc(100%-32px))] [&>[cmdk-root]]:max-h-[inherit]"
      >
        <DialogTitle className="sr-only">Search</DialogTitle>
        <DialogDescription className="sr-only">
          Search your items or run a command
        </DialogDescription>
        <PaletteContent
          onOpen={async (route) => {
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

const ASK = "ask-ai";
const rowId = (item: SearchItem) => `${item.type}-${item.id}`;
/** Room for this many commands and items of a chosen kind before typing */
const MAX_ROWS = 25;

interface Row {
  id: string;
  icon: LucideIcon | TileName;
  tone?: Tone;
  title: string;
  subtitle?: string;
  keys?: string;
  select: () => void;
  actions?: () => MenuDef["groups"];
}

function PaletteContent({
  isWindow = false,
  shown = 0,
  onOpen,
  onClose,
  onAsk,
}: {
  isWindow?: boolean;
  shown?: number;
  onOpen: (route: string) => Promise<void>;
  onClose: () => void;
  /** Not in the Quick Search window, which has no chat */
  onAsk?: (question: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<SearchItem[]>([]);
  const [recent, setRecent] = useState<RecentItem[]>([]);
  const [failed, setFailed] = useState<{ labels: string[]; reason: unknown } | null>(null);
  const [openError, setOpenError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  // Locking also has to take the names out of the results
  const { vaultStatus } = useVault();
  const [category, setCategory] = useState<CategoryFilter>("all");
  const localDevEnabled = useSettingsStore(
    (s) => isMacOS() && (s.settings[LOCAL_DEV_ENABLED_SETTING_KEY] ?? "true") !== "false",
  );
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLSpanElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  const prefix = PREFIXES[search.trimStart()[0]];
  const effectiveCategory = prefix ?? category;
  const effectiveSearch = prefix ? search.trimStart().slice(1).trim() : search.trim();

  useEffect(() => {
    let cancelled = false;
    void loadRecentItems().then((items) => !cancelled && setRecent(items));
    return () => {
      cancelled = true;
    };
  }, [shown]);

  useEffect(() => {
    if (shown > 0) input.current?.focus();
  }, [shown]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void Promise.allSettled(SOURCES.map((source) => source.load())).then((results) => {
      if (cancelled) return;
      setFound(results.flatMap((r) => (r.status === "fulfilled" ? r.value : [])));
      const problems = results.flatMap((r, i) => {
        // Not a failure: it says so itself, with a way to unlock
        if (r.status === "fulfilled" || isVaultLocked(r.reason)) return [];
        console.error(`Search: couldn't load ${SOURCES[i].label}`, r.reason);
        return [{ label: SOURCES[i].label, reason: r.reason as unknown }];
      });
      setFailed(problems.length > 0 ? { labels: problems.map((p) => p.label), reason: problems[0].reason } : null);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [attempt, vaultStatus, shown]);

  const pool = useMemo(() => {
    // The Quick Search window has taken the place of the app to type into
    const commands = isWindow ? COMMANDS.filter((c) => c !== QUICK_ACCESS) : COMMANDS;
    const items = [...found, ...commands, ...(localDevEnabled ? LOCAL_DEV_COMMANDS : [])];
    if (effectiveCategory === "all") return items;
    const types = CATEGORY_TYPES[effectiveCategory];
    return items.filter((i) => types.includes(i.type));
  }, [found, localDevEnabled, effectiveCategory, isWindow]);

  const fuse = useMemo(() => new Fuse(pool, FUSE_OPTIONS), [pool]);

  const groups = useMemo(() => {
    const open = (route: string) => {
      setOpenError(null);
      onOpen(route).catch(setOpenError);
    };
    const toRow = (item: SearchItem): Row => {
      const type = TYPES[item.type];
      return {
        id: rowId(item),
        icon: COMMAND_ICONS[item.id] ?? type.icon,
        tone: type.tone,
        title: item.title,
        subtitle: item.subtitle,
        keys: item.id === "cmd-ai" && !isWindow ? (isMacOS() ? "⌘J" : "Ctrl+J") : undefined,
        select: () => {
          addRecentItem(item.id);
          open(item.route);
        },
        actions: item.actions && (() => item.actions!(open)),
      };
    };

    if (effectiveSearch) {
      // Grouped by kind, in the order of the best result of each
      const byType = new Map<SearchItem["type"], Row[]>();
      for (const { item } of fuse.search(effectiveSearch, { limit: MAX_ROWS })) {
        const group = byType.get(item.type);
        if (group) group.push(toRow(item));
        else byType.set(item.type, [toRow(item)]);
      }
      return Array.from(byType, ([type, rows]) => ({ label: TYPES[type].group, rows }));
    }

    // The last used ones first
    const usedIds = getRecentItems();
    const used = usedIds.flatMap((id) => pool.find((i) => i.id === id) ?? []);
    const ordered = [...used, ...pool.filter((i) => !usedIds.includes(i.id))];
    if (effectiveCategory !== "all") {
      const byType = new Map<SearchItem["type"], Row[]>();
      for (const item of ordered.slice(0, MAX_ROWS)) {
        byType.set(item.type, [...(byType.get(item.type) ?? []), toRow(item)]);
      }
      return Array.from(byType, ([type, rows]) => ({ label: TYPES[type].group, rows }));
    }
    const last = recent.map((item): Row => {
      const same = found.find((i) => item.id.endsWith(`:${i.id}`));
      return {
        id: `last-${item.id}`,
        icon: item.tile,
        title: item.title,
        subtitle: `${item.detail}, ${dayjs(item.at).fromNow()}`,
        select: () => open(item.route),
        actions: same?.actions && (() => same.actions!(open)),
      };
    });
    return [
      { label: "Opened last", rows: last },
      { label: "Commands", rows: ordered.filter((i) => i.type === "command").map(toRow) },
    ].filter((group) => group.rows.length > 0);
  }, [effectiveSearch, effectiveCategory, fuse, pool, recent, found, isWindow, onOpen]);

  const isEmpty = groups.length === 0;
  const canAsk = !!onAsk && !!effectiveSearch && !loading;

  // The best result is always the selected one, also after more items arrived, and in sight
  const [selectedRow, setSelectedRow] = useState("");
  const best = groups[0]?.rows[0].id ?? ASK;
  const resultKey = groups.map((g) => g.rows.map((r) => r.id).join()).join();
  useLayoutEffect(() => {
    setSelectedRow(best);
    if (list.current) list.current.scrollTop = 0;
  }, [best, resultKey, effectiveSearch]);

  // The blue plate glides to the selected row
  useLayoutEffect(() => {
    const row = list.current?.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(selectedRow)}"]`);
    const plate = mark.current;
    if (!plate) return;
    plate.style.opacity = row ? "1" : "0";
    if (!row) return;
    const { y, height } = offsetIn(row, list.current!);
    // At once the first time, and in the hidden window, which would glide after it opens
    plate.style.transitionDuration = !plate.style.height || document.hidden ? "0s" : "";
    plate.style.transform = `translateY(${y}px)`;
    plate.style.height = `${height}px`;
  }, [selectedRow, resultKey, canAsk]);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === "Escape" && isWindow) onClose();
    else if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canAsk) {
      e.preventDefault();
      onAsk!(effectiveSearch);
    } else if (e.key === "ArrowRight" && e.target === input.current) {
      const field = input.current;
      const atEnd = field.selectionStart === field.value.length && field.selectionEnd === field.value.length;
      const row = groups.flatMap((g) => g.rows).find((r) => r.id === selectedRow);
      if (!atEnd || !row?.actions) return;
      e.preventDefault();
      setMenuOpen(true);
    }
  };

  const renderRow = (row: Row) => (
    <PaletteRow
      key={row.id}
      row={row}
      selected={row.id === selectedRow}
      menuOpen={menuOpen && row.id === selectedRow}
      onMenuOpenChange={setMenuOpen}
      onMenuClosed={() => input.current?.focus()}
    />
  );

  return (
    <Command
      label="Search"
      value={selectedRow}
      onValueChange={(value) => {
        // The pointer on its way to the menu passes other rows
        if (!menuOpen) setSelectedRow(value);
      }}
      className={cn("flex min-h-0 flex-col", isWindow && "h-full")}
      shouldFilter={false}
      onKeyDown={onKeyDown}
    >
      {/* Search input */}
      <div className="flex shrink-0 items-center gap-3 px-5">
        <Search className="size-5 shrink-0 text-primary" />
        <Command.Input
          ref={input}
          autoFocus
          value={search}
          onValueChange={setSearch}
          placeholder="Search or run a command"
          className="h-14 min-w-0 flex-1 bg-transparent text-lg font-medium outline-none placeholder:font-normal placeholder:text-muted-foreground"
        />
        <Keys keys={["Esc"]} />
      </div>

      {/* Category filter */}
      <div
        className="flex shrink-0 items-center gap-1 overflow-x-auto overflow-y-hidden border-b border-border px-4 pb-2.5"
        style={{ scrollbarWidth: "none" }}
      >
        {CATEGORIES.map((cat) => (
          <button
            key={cat.key}
            type="button"
            aria-pressed={effectiveCategory === cat.key}
            // Keep the focus in the search field
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => { setCategory(cat.key); if (prefix) setSearch(effectiveSearch); }}
            className={cn(
              "h-7 shrink-0 rounded-full px-2.5 text-xs font-medium transition-colors",
              effectiveCategory === cat.key
                ? "bg-blue-soft text-blue-ink"
                : "text-ink-2 hover:bg-track hover:text-foreground",
            )}
          >
            {cat.label}
          </button>
        ))}
      </div>

      {(effectiveCategory === "all" || effectiveCategory === "credentials") && (
        <VaultLocked
          text="Credentials are left out while the vault is locked."
          reason="Unlock the vault to search your credentials too."
          className="mx-2.5 mt-2.5 shrink-0"
        />
      )}
      <NoticeSlot className="px-2.5 pt-2.5">
        {openError !== null ? (
          <Notice title="Couldn't open it in the main window">{errorText(openError)}</Notice>
        ) : failed && !loading ? (
          <Notice
            title={`Couldn't load ${failed.labels.join(", ")}`}
            action={
              <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
                Try again
              </Button>
            }
          >
            {errorText(failed.reason)}
          </Notice>
        ) : null}
      </NoticeSlot>

      <Command.List
        ref={list}
        className={cn(
          "relative min-h-0 overflow-auto overscroll-contain",
          isWindow
            ? "flex-1"
            : "h-[min(var(--cmdk-list-height,0px),400px)] shrink transition-[height] duration-[160ms] ease-out-quint motion-reduce:transition-none",
        )}
      >
        <div className="p-2.5">
          <span
            ref={mark}
            aria-hidden
            className="bg-lead elev-blue pointer-events-none absolute top-0 right-2.5 left-2.5 rounded-2xl opacity-0 transition-transform duration-[140ms] ease-out-quint"
          />
          <SkeletonSwap loading={loading && isEmpty} skeleton={<SkeletonRows />}>
            {isEmpty && !loading && (
              <EmptyState
                compact
                art="searchempty"
                title={effectiveSearch ? `Nothing matches “${effectiveSearch}”` : "Nothing here yet"}
                description={
                  failed
                    ? "Some items couldn't be loaded, so this may not be everything."
                    : effectiveCategory === "all"
                      ? "Check the spelling, or try fewer words."
                      : "Try another word, or look in every kind."
                }
                action={
                  effectiveCategory !== "all" && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setCategory("all");
                        setSearch(effectiveSearch);
                        input.current?.focus();
                      }}
                    >
                      <Search />
                      Search everything
                    </Button>
                  )
                }
                className="[overflow-wrap:anywhere] [&_img]:size-28 [@media(max-height:560px)]:gap-1 [@media(max-height:560px)]:py-1 [@media(max-height:560px)]:[&_img]:size-16"
              />
            )}
            {groups.map(({ label, rows }) => (
              <Command.Group
                key={label}
                heading={label}
                className={cn(!isWindow && "animate-[view-state-in_160ms_ease-out]", "[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted-foreground")}
              >
                {rows.map(renderRow)}
              </Command.Group>
            ))}
          </SkeletonSwap>

          {canAsk && (
            <div className={cn(!isEmpty && "mt-2 border-t border-border pt-2")}>
              {renderRow({
                id: ASK,
                icon: Sparkles,
                tone: "almond",
                title: `Ask Badami AI about “${effectiveSearch}”`,
                keys: isMacOS() ? "⌘Return" : "Ctrl+Enter",
                select: () => onAsk!(effectiveSearch),
              })}
            </div>
          )}
        </div>
      </Command.List>

      {/* Footer hints */}
      <div className="flex shrink-0 items-center gap-1.5 overflow-hidden bg-well px-5 py-2.5 text-[11px] whitespace-nowrap text-muted-foreground">
        <Keys keys={["↑", "↓"]} />
        <span className="mr-1.5">move</span>
        <Keys keys={[ENTER_KEY]} />
        <span className="mr-1.5">open</span>
        <Keys keys={["→"]} />
        <span>actions</span>
        <span className="flex-1" />
        {Object.entries(PREFIXES).map(([key, name]) => (
          <span key={key} className="ml-1.5 flex items-center gap-1.5">
            <Keys keys={[key]} />
            {name}
          </span>
        ))}
      </div>
    </Command>
  );
}

function offsetIn(row: HTMLElement, list: HTMLElement) {
  let y = 0;
  for (let n: HTMLElement | null = row; n && n !== list; n = n.offsetParent as HTMLElement | null) y += n.offsetTop;
  return { y, height: row.offsetHeight };
}

function SkeletonRows() {
  return (
    <div role="status" className="view-state-delayed space-y-1">
      <span className="sr-only">Loading your items</span>
      {[44, 60, 36, 52].map((width) => (
        <div key={width} className="flex items-center gap-3 px-2.5 py-2">
          <Skeleton className="size-9 rounded-xl" />
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-3" style={{ width: `${width}%` }} />
            <Skeleton className="h-2.5 w-1/4" />
          </div>
        </div>
      ))}
    </div>
  );
}

function PaletteRow({
  row: { id, icon: Icon, tone = "blue", title, subtitle, keys, select, actions },
  selected,
  menuOpen,
  onMenuOpenChange,
  onMenuClosed,
}: {
  row: Row;
  selected: boolean;
  menuOpen: boolean;
  onMenuOpenChange: (open: boolean) => void;
  onMenuClosed: () => void;
}) {
  const plate =
    typeof Icon === "string" ? (
      // The plate keeps a blue icon visible on the blue of the selected row
      <span className={cn("grid size-9 shrink-0 place-items-center rounded-xl", selected && "bg-card")}>
        <AppTile name={Icon} className="size-7" />
      </span>
    ) : (
      <span className={cn("grid size-9 shrink-0 place-items-center rounded-xl", selected ? "bg-white/20 text-white" : TONE[tone])}>
        <Icon className="size-4" />
      </span>
    );
  return (
    <Command.Item
      value={id}
      data-row-id={id}
      onSelect={select}
      className={cn(
        "relative flex cursor-pointer items-center gap-3 rounded-2xl px-2.5 py-2 text-sm select-none",
        selected && "text-white",
      )}
    >
      {plate}
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{title}</span>
        {subtitle && (
          <span className={cn("block truncate text-xs", selected ? "text-white/80" : "text-muted-foreground")}>
            {subtitle}
          </span>
        )}
      </span>
      {keys && (
        <Keys keys={keys} className={cn("pr-1", selected && "[&_kbd]:bg-white/20 [&_kbd]:text-white")} />
      )}
      {selected && !keys && <span className="shrink-0 pr-1 text-xs font-semibold">{ENTER_KEY}</span>}
      {selected && actions && (
        // Events of the menu arrive here too, and are not meant for the row
        <span
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          onPointerMove={(e) => e.stopPropagation()}
        >
          <DropdownMenu open={menuOpen} onOpenChange={onMenuOpenChange}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                tabIndex={-1}
                aria-label={`Actions for ${title}`}
                className="-ml-1 grid size-7 place-items-center rounded-full outline-none hover:bg-white/20"
              >
                <ChevronRight className="size-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              side="right"
              align="start"
              menu={() => ({
                header: {
                  lead: typeof Icon === "string" ? <AppTile name={Icon} className="size-8" /> : <Plate icon={Icon} tone={tone} />,
                  title,
                  subtitle,
                },
                groups: actions(),
              })}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft") {
                  e.preventDefault();
                  onMenuOpenChange(false);
                }
              }}
              onCloseAutoFocus={(e) => {
                e.preventDefault();
                onMenuClosed();
              }}
            />
          </DropdownMenu>
        </span>
      )}
    </Command.Item>
  );
}

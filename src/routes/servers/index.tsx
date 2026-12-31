import { createFileRoute } from "@tanstack/react-router";
import { useState, useEffect, useMemo, useRef } from "react";
import {
  CalendarPlus,
  CaseSensitive,
  ChevronDown,
  CircleSlash,
  Clock,
  Folder,
  LayoutGrid,
  ListFilter,
  Pencil,
  PlugZap,
  Plus,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { SkeletonSwap } from "@/components/ui/motion";
import {
  Popover,
  PopoverContent,
  PopoverLabel,
  PopoverRow,
  PopoverRows,
  PopoverSeparator,
  PopoverTrigger,
} from "@/components/ui/popover";
import { PageHeader } from "@/components/ui/page-header";
import { Segmented } from "@/components/ui/segmented";
import { LoadFailed } from "@/components/server/LoadFailed";
import { openServerForm } from "@/components/server/openServerForm";
import { ServerCards, ServerCardsLoading } from "@/components/server/ServerCard";
import { OpenSessionsButton, ServerSessionOutlet } from "@/components/server/ServerSessionHost";
import { SERVERS_PAGE, shownSession, useServerSessionStore } from "@/stores/serverSessionStore";
import { useServerStore } from "@/stores/serverStore";
import { EmptyState } from "@/components/ui/view-state";
import { useTabKeydown } from "@/components/layout/TabActive";
import { useDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import { useOpenIntent } from "@/lib/openIntent";
import { getServerById } from "@/db/queries/servers";
import * as projectQueries from "@/db/queries/projects";
import type { ServerCredentialRow, ProjectRow } from "@/types/db";
import type { ServerEnvironment } from "@/types/server";
import { ENVIRONMENT_LABELS } from "@/types/server";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

export const Route = createFileRoute("/servers/")({
  component: () => null,
});

type SortKey = "name" | "last_connected" | "created" | "updated";
type GroupKey = "none" | "project" | "protocol";

const ENVIRONMENT_OPTIONS = [
  { value: "all", label: "All" },
  ...(Object.entries(ENVIRONMENT_LABELS) as [ServerEnvironment, string][]).map(([value, label]) => ({
    value: value as string,
    label,
  })),
];

const PROTOCOL_OPTIONS = ["all", "ssh", "ftp", "ftps"].map((value) => ({
  value,
  label: value === "all" ? "All" : value.toUpperCase(),
}));

const SORTS: { value: SortKey; label: string; icon: typeof Clock }[] = [
  { value: "last_connected", label: "Last used", icon: Clock },
  { value: "name", label: "Name", icon: CaseSensitive },
  { value: "created", label: "Created", icon: CalendarPlus },
  { value: "updated", label: "Updated", icon: Pencil },
];

const GROUPS: { value: GroupKey; label: string; icon: typeof Clock }[] = [
  { value: "none", label: "Not grouped", icon: LayoutGrid },
  { value: "project", label: "By project", icon: Folder },
  { value: "protocol", label: "By protocol", icon: PlugZap },
];

/** A quiet button that shows what is chosen, and its list below it */
function ChoiceMenu<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string; icon: typeof Clock }[];
  onChange: (value: T) => void;
}) {
  const chosen = options.find((o) => o.value === value)!;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="group/choice" aria-label={`${label}: ${chosen.label}`}>
          <chosen.icon />
          {chosen.label}
          <ChevronDown className="size-3.5 transition-transform duration-200 group-data-[state=open]/choice:rotate-180" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="min-w-48"
        menu={{
          groups: [
            {
              label,
              items: options.map((o) => ({
                label: o.label,
                icon: o.icon,
                checked: o.value === value,
                onSelect: () => onChange(o.value),
              })),
            },
          ],
        }}
      />
    </DropdownMenu>
  );
}

export function ServersPage() {
  const { servers, serversLoaded, serversError, loadServers } = useServerStore();
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const sessionsVisible = useServerSessionStore((s) => shownSession(s, SERVERS_PAGE) !== null);
  const connectedCount = useServerSessionStore(
    (s) => new Set(s.tabs.filter((t) => t.status === "connected").map((t) => t.server.id)).size,
  );
  const [highlightedId, setHighlightedId] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState("");
  const [filterEnvironment, setFilterEnvironment] = useState<string>("all");
  const [filterProtocol, setFilterProtocol] = useState<string>("all");
  const [filterProject, setFilterProject] = useState<string>("all");
  const [sortKey, setSortKey] = useState<SortKey>("last_connected");
  const [groupKey, setGroupKey] = useState<GroupKey>("project");
  const searchRef = useRef<HTMLInputElement>(null);

  // Without the names, projects show as "Unknown project"
  const loadProjects = () =>
    projectQueries
      .getProjects()
      .then(setProjects)
      .catch((err) => toastError("Couldn't load the project names", err));

  useEffect(() => {
    void loadServers();
    void loadProjects();
  }, [loadServers]);
  useDataChanged(["projects"], () => void loadProjects());

  // Focus search on printable key
  useTabKeydown((e) => {
    const target = e.target as HTMLElement | null;
    if (
      target?.isContentEditable ||
      target?.closest?.("input, textarea, [role=dialog], [role=alertdialog], [role=menu], [role=listbox]")
    ) {
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return;
    searchRef.current?.focus();
  });

  useEffect(() => {
    if (!highlightedId) return;
    const timer = setTimeout(() => setHighlightedId(null), 3000);
    return () => clearTimeout(timer);
  }, [highlightedId]);

  useOpenIntent("servers", async (intent) => {
    useServerSessionStore.getState().showList(SERVERS_PAGE);
    if (intent.type === "create") {
      addServer();
      return;
    }
    try {
      if (!(await getServerById(intent.id))) {
        toast.info("This server no longer exists");
        return;
      }
      setSearch("");
      clearFilters();
      setHighlightedId(intent.id);
    } catch (err) {
      toastError("Couldn't open the server", err);
    }
  });

  const projectMap = useMemo(() => {
    const map = new Map<string, ProjectRow>();
    for (const p of projects) map.set(p.id, p);
    return map;
  }, [projects]);

  // Filter
  const filtered = useMemo(() => {
    let list = [...servers];

    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.host.toLowerCase().includes(q) ||
          s.username.toLowerCase().includes(q),
      );
    }

    if (filterEnvironment !== "all") {
      list = list.filter((s) => s.environment === filterEnvironment);
    }

    if (filterProtocol !== "all") {
      list = list.filter((s) => s.protocol === filterProtocol);
    }

    if (filterProject === "none") {
      list = list.filter((s) => !s.project_id);
    } else if (filterProject !== "all") {
      list = list.filter((s) => s.project_id === filterProject);
    }

    return list;
  }, [servers, search, filterEnvironment, filterProtocol, filterProject]);

  // Sort
  const sorted = useMemo(() => {
    const list = [...filtered];
    list.sort((a, b) => {
      switch (sortKey) {
        case "name":
          return a.name.localeCompare(b.name);
        case "last_connected": {
          const aTime = a.last_connected_at ?? "";
          const bTime = b.last_connected_at ?? "";
          return bTime.localeCompare(aTime);
        }
        case "created":
          return b.created_at.localeCompare(a.created_at);
        case "updated":
          return b.updated_at.localeCompare(a.updated_at);
        default:
          return 0;
      }
    });
    return list;
  }, [filtered, sortKey]);

  // Group
  const groups = useMemo(() => {
    if (groupKey === "none") {
      return [{ key: "all", label: "", servers: sorted }];
    }

    const map = new Map<string, ServerCredentialRow[]>();
    const order: string[] = [];

    for (const s of sorted) {
      let key: string;
      if (groupKey === "project") {
        key = s.project_id ?? "__none__";
      } else {
        key = s.protocol.toUpperCase();
      }
      if (!map.has(key)) {
        map.set(key, []);
        order.push(key);
      }
      map.get(key)!.push(s);
    }

    // Servers without a project come last
    order.sort((a, b) => Number(a === "__none__") - Number(b === "__none__"));
    return order.map((key) => {
      let label: string;
      if (groupKey === "project") {
        label = key === "__none__" ? "No project" : (projectMap.get(key)?.name ?? "Unknown project");
      } else {
        label = key;
      }
      return { key, label, servers: map.get(key)! };
    });
  }, [sorted, groupKey, projectMap]);

  const activeFilterCount = [
    filterProtocol !== "all",
    filterProject !== "all",
  ].filter(Boolean).length;

  const clearFilters = () => {
    setFilterEnvironment("all");
    setFilterProtocol("all");
    setFilterProject("all");
  };

  const showAll = () => {
    setSearch("");
    clearFilters();
  };

  /** Its card says that it is saved. When a filter hides that card, a toast does. */
  const shownIds = useRef<Set<string>>(new Set());
  shownIds.current = new Set(filtered.map((s) => s.id));
  const handleSaved = (id: string) => {
    setHighlightedId(id);
    requestAnimationFrame(() => {
      if (shownIds.current.has(id)) return;
      const name = useServerStore.getState().servers.find((s) => s.id === id)?.name ?? "The server";
      toast.success(`${name} is saved`, {
        description: "Your search or filters hide it.",
        action: {
          label: "Show it",
          onClick: () => {
            showAll();
            setHighlightedId(id);
          },
        },
      });
    });
  };
  const addServer = () => openServerForm({ onSaved: handleSaved });

  // Session view (full page takeover)
  if (sessionsVisible) return <ServerSessionOutlet place={SERVERS_PAGE} />;

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Servers"
        subtitle={
          serversLoaded
            ? servers.length === 0
              ? "No servers yet"
              : `${servers.length} server${servers.length !== 1 ? "s" : ""}, ${connectedCount} connected`
            : serversError
              ? "Your servers couldn't be loaded"
              : "Loading your servers"
        }
        actions={
          <>
            <OpenSessionsButton place={SERVERS_PAGE} />
            {servers.length > 0 && (
              <Button onClick={addServer}>
                <Plus />
                Add server
              </Button>
            )}
          </>
        }
      />

      {(!serversLoaded || servers.length > 0) && (
        <div className="flex shrink-0 flex-wrap items-center gap-3 px-6 pt-1 pb-3">
          <div className="relative w-full max-w-[280px] min-w-[180px] flex-1">
            <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search servers"
              placeholder="Search name, host, or user"
              className="elev-card h-[34px] rounded-full border-transparent pr-9 pl-9 text-[13px] md:text-[13px]"
            />
            {search && (
              <button
                onClick={() => {
                  setSearch("");
                  searchRef.current?.focus();
                }}
                aria-label="Clear search"
                className="absolute top-1/2 right-2 grid size-6 -translate-y-1/2 place-items-center rounded-full text-muted-foreground hover:bg-track hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>

          <Segmented
            label="Environment"
            value={filterEnvironment}
            onChange={setFilterEnvironment}
            options={ENVIRONMENT_OPTIONS}
          />

          <div className="ml-auto flex items-center gap-1">
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="ghost" size="sm" className={cn("group/choice", activeFilterCount > 0 && "text-blue-ink")}>
                  <ListFilter />
                  {activeFilterCount > 0 ? `Filter, ${activeFilterCount} on` : "Filter"}
                  <ChevronDown className="size-3.5 transition-transform duration-200 group-data-[state=open]/choice:rotate-180" />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-[270px] p-1.5">
                <PopoverLabel>Protocol</PopoverLabel>
                <Segmented
                  label="Protocol"
                  value={filterProtocol}
                  onChange={setFilterProtocol}
                  options={PROTOCOL_OPTIONS}
                  className="mx-1 flex bg-well shadow-none [&>button]:flex-1 [&>button]:justify-center [&>button]:px-1"
                />
                <PopoverSeparator />
                <PopoverRows>
                  <PopoverLabel>Project</PopoverLabel>
                  <PopoverRow icon={LayoutGrid} checked={filterProject === "all"} onClick={() => setFilterProject("all")}>
                    All projects
                  </PopoverRow>
                  {projects.map((p) => (
                    <PopoverRow
                      key={p.id}
                      icon={Folder}
                      checked={filterProject === p.id}
                      onClick={() => setFilterProject(p.id)}
                    >
                      {p.name}
                    </PopoverRow>
                  ))}
                  <PopoverRow icon={CircleSlash} checked={filterProject === "none"} onClick={() => setFilterProject("none")}>
                    No project
                  </PopoverRow>
                  <PopoverSeparator />
                  <PopoverRow
                    icon={RotateCcw}
                    disabled={activeFilterCount === 0}
                    onClick={() => {
                      setFilterProtocol("all");
                      setFilterProject("all");
                    }}
                  >
                    Clear filters
                  </PopoverRow>
                </PopoverRows>
              </PopoverContent>
            </Popover>
            <ChoiceMenu label="Sort by" value={sortKey} options={SORTS} onChange={setSortKey} />
            <ChoiceMenu label="Group by" value={groupKey} options={GROUPS} onChange={setGroupKey} />
          </div>
        </div>
      )}

      {/* Content */}
      <div className="flex-1 overflow-auto px-6 pt-1 pb-24">
        <SkeletonSwap loading={!serversLoaded && !serversError} skeleton={<ServerCardsLoading />} className="min-h-full">
          {!serversLoaded ? (
            <LoadFailed title="Couldn't load your servers" error={serversError} onRetry={() => void loadServers()} />
          ) : servers.length === 0 ? (
            <EmptyState
              art="server"
              className="min-h-full"
              title="Add your first server"
              description="Connect once and Badami remembers the rest. Passwords go straight into your system's keychain."
              action={
                <Button onClick={addServer}>
                  <Plus />
                  Add server
                </Button>
              }
            />
          ) : sorted.length === 0 ? (
            <EmptyState
              art="searchempty"
              title="No servers match"
              description="Try another word, or clear what is on."
              action={
                <Button variant="secondary" onClick={showAll}>
                  Clear search and filters
                </Button>
              }
            />
          ) : (
            <div className="space-y-6">
              {groups.map((group) => (
                <section key={group.key}>
                  {group.label && (
                    <div className="mb-3 flex items-baseline gap-2.5">
                      <h2 className="truncate font-display text-[17px] font-semibold">{group.label}</h2>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {group.servers.length} server{group.servers.length === 1 ? "" : "s"}
                      </span>
                    </div>
                  )}
                  <ServerCards
                    place={SERVERS_PAGE}
                    servers={group.servers}
                    projectNameOf={(server) =>
                      groupKey !== "project" && server.project_id ? projectMap.get(server.project_id)?.name : null
                    }
                    highlightedId={highlightedId}
                    onSaved={handleSaved}
                  />
                </section>
              ))}
            </div>
          )}
        </SkeletonSwap>
      </div>
    </div>
  );
}

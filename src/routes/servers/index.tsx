import { createFileRoute } from "@tanstack/react-router";
import { useState, useEffect, useMemo, useRef, type ReactNode } from "react";
import { ArrowUpDown, Plus, Search, SlidersHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { PageHeader } from "@/components/ui/page-header";
import { Segmented } from "@/components/ui/segmented";
import { SERVER_GRID, ServerCard, ServerCardsLoading } from "@/components/server/ServerCard";
import { ServerForm } from "@/components/server/ServerForm";
import { OpenSessionsButton, ServerSessionOutlet } from "@/components/server/ServerSessionHost";
import { useServerSessionStore } from "@/stores/serverSessionStore";
import { useServerStore } from "@/stores/serverStore";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import { useTabKeydown } from "@/components/layout/TabActive";
import { useDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import { useOpenIntent } from "@/lib/openIntent";
import { getServerById } from "@/db/queries/servers";
import * as projectQueries from "@/db/queries/projects";
import type { ServerCredentialRow, ProjectRow } from "@/types/db";
import type { ServerEnvironment } from "@/types/server";
import { ENVIRONMENT_LABELS } from "@/types/server";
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

const QUIET_SELECT =
  "rounded-full border-transparent bg-transparent text-[13px] font-medium text-ink-2 hover:bg-track dark:bg-transparent dark:hover:bg-track";

export function ServersPage() {
  const { servers, serversLoaded, serversError, loadServers, deleteServer } = useServerStore();
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [formOpen, setFormOpen] = useState(false);
  const [editingServer, setEditingServer] = useState<ServerCredentialRow | null>(null);
  const { visible: sessionsVisible, openSession, setVisible } = useServerSessionStore();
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
      formOpen ||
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
    setVisible(false);
    if (intent.type === "create") {
      setEditingServer(null);
      setFormOpen(true);
      return;
    }
    try {
      if (!(await getServerById(intent.id))) {
        toast.error("This server no longer exists.");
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

  const handleEdit = (server: ServerCredentialRow) => {
    setEditingServer(server);
    setFormOpen(true);
  };

  const handleOpenTerminal = (server: ServerCredentialRow) => {
    if (server.protocol !== "ssh") {
      toast.error("Terminal is only available for SSH servers");
      return;
    }
    openSession(server, "terminal");
  };

  const handleOpenFileManager = (server: ServerCredentialRow) => {
    openSession(server, "files");
  };

  const handleOpenIDE = (server: ServerCredentialRow) => {
    if (server.protocol !== "ssh") {
      toast.error("Editor is only available for SSH servers");
      return;
    }
    openSession(server, "ide");
  };

  const handleFormClose = (open: boolean) => {
    setFormOpen(open);
    if (!open) setEditingServer(null);
  };

  const clearFilters = () => {
    setFilterEnvironment("all");
    setFilterProtocol("all");
    setFilterProject("all");
  };

  // Session view (full page takeover)
  if (sessionsVisible) return <ServerSessionOutlet />;

  const addServer = () => {
    setEditingServer(null);
    setFormOpen(true);
  };

  const field = (label: string, control: ReactNode) => (
    <div className="space-y-1.5">
      <p className="text-[11px] font-semibold text-muted-foreground">{label}</p>
      {control}
    </div>
  );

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
            <OpenSessionsButton />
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
                onClick={() => setSearch("")}
                aria-label="Clear search"
                className="absolute top-1/2 right-3 -translate-y-1/2 text-muted-foreground hover:text-foreground"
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
                <Button variant="ghost" size="sm">
                  <SlidersHorizontal />
                  Filter
                  {activeFilterCount > 0 && <Badge>{activeFilterCount}</Badge>}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-64 space-y-3">
                {field(
                  "Protocol",
                  <Select value={filterProtocol} onValueChange={setFilterProtocol}>
                    <SelectTrigger aria-label="Protocol" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All</SelectItem>
                      <SelectItem value="ssh">SSH</SelectItem>
                      <SelectItem value="ftp">FTP</SelectItem>
                      <SelectItem value="ftps">FTPS</SelectItem>
                    </SelectContent>
                  </Select>,
                )}
                {field(
                  "Project",
                  <Select value={filterProject} onValueChange={setFilterProject}>
                    <SelectTrigger aria-label="Project" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All</SelectItem>
                      <SelectItem value="none">No project</SelectItem>
                      {projects.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>,
                )}
                {activeFilterCount > 0 && (
                  <Button variant="secondary" size="sm" className="w-full" onClick={clearFilters}>
                    Clear filters
                  </Button>
                )}
              </PopoverContent>
            </Popover>

            <Select value={sortKey} onValueChange={(v) => setSortKey(v as SortKey)}>
              <SelectTrigger size="sm" aria-label="Sort by" className={QUIET_SELECT}>
                <ArrowUpDown />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="last_connected">Last used</SelectItem>
                <SelectItem value="name">Name</SelectItem>
                <SelectItem value="created">Created</SelectItem>
                <SelectItem value="updated">Updated</SelectItem>
              </SelectContent>
            </Select>

            <Select value={groupKey} onValueChange={(v) => setGroupKey(v as GroupKey)}>
              <SelectTrigger size="sm" aria-label="Group by" className={QUIET_SELECT}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Not grouped</SelectItem>
                <SelectItem value="project">Grouped by project</SelectItem>
                <SelectItem value="protocol">Grouped by protocol</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      )}

      {/* Content */}
      <div className="flex-1 overflow-auto px-6 pt-1 pb-24">
        {!serversLoaded ? (
          serversError ? (
            <ErrorState
              title="Couldn't load the servers"
              error={serversError}
              onRetry={() => void loadServers()}
            />
          ) : (
            <ServerCardsLoading />
          )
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
            description={
              search.trim()
                ? `Nothing found for "${search.trim()}" with these filters.`
                : "No server fits these filters."
            }
            action={
              <Button
                variant="outline"
                onClick={() => {
                  setSearch("");
                  clearFilters();
                }}
              >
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
                <div className={SERVER_GRID}>
                  {group.servers.map((server) => (
                    <ServerCard
                      key={server.id}
                      server={server}
                      projectName={
                        groupKey !== "project" && server.project_id
                          ? projectMap.get(server.project_id)?.name
                          : null
                      }
                      onEdit={handleEdit}
                      highlighted={server.id === highlightedId}
                      onDelete={deleteServer}
                      onOpenTerminal={handleOpenTerminal}
                      onOpenFileManager={handleOpenFileManager}
                      onOpenIDE={handleOpenIDE}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>

      {/* Form */}
      <ServerForm
        open={formOpen}
        onOpenChange={handleFormClose}
        server={editingServer}
      />
    </div>
  );
}

import { useState, useMemo } from "react";
import {
  Plus,
  Search,
  Database,
  Plug,
  Unplug,
  MoreHorizontal,
  Pencil,
  Trash2,
  Copy,
  FolderKanban,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import { useDbStore } from "@/stores/dbStore";
import type { DbConnectionRow } from "@/types/db";
import { cn } from "@/lib/utils";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";

dayjs.extend(relativeTime);

const ENGINE_LABELS: Record<string, string> = {
  mysql: "MySQL",
  mariadb: "MariaDB",
  postgresql: "PostgreSQL",
  sqlite: "SQLite",
};

const ENGINE_COLORS: Record<string, string> = {
  mysql: "bg-orange-500/15 text-orange-600 dark:text-orange-400",
  mariadb: "bg-teal-500/15 text-teal-600 dark:text-teal-400",
  postgresql: "bg-blue-500/15 text-blue-600 dark:text-blue-400",
  sqlite: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
};

interface ConnectionListProps {
  onNewConnection: () => void;
  onEditConnection: (conn: DbConnectionRow) => void;
  /** Open the workspace, connecting first when needed */
  onOpen: (conn: DbConnectionRow) => void;
  onDisconnect: (conn: DbConnectionRow) => void;
  onDelete: (conn: DbConnectionRow) => void;
  /** Show only the connections of this project */
  projectId?: string;
}

export function ConnectionList({
  onNewConnection,
  onEditConnection,
  onOpen,
  onDisconnect,
  onDelete,
  projectId,
}: ConnectionListProps) {
  const allConnections = useDbStore((s) => s.connections);
  const loaded = useDbStore((s) => s.loaded);
  const loadError = useDbStore((s) => s.loadError);
  const loadConnections = useDbStore((s) => s.loadConnections);
  const [search, setSearch] = useState("");

  const connections = useMemo(
    () =>
      projectId ? allConnections.filter((c) => c.project_id === projectId) : allConnections,
    [allConnections, projectId],
  );
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return connections;
    return connections.filter((c) =>
      [c.name, c.engine, c.host, c.database_name].some((v) => v?.toLowerCase().includes(q)),
    );
  }, [connections, search]);

  // Group by project_id
  const grouped = useMemo(() => {
    const withProject: DbConnectionRow[] = [];
    const global: DbConnectionRow[] = [];
    for (const c of filtered) {
      if (c.project_id) withProject.push(c);
      else global.push(c);
    }
    return { withProject, global };
  }, [filtered]);

  const handleDuplicate = async (conn: DbConnectionRow) => {
    const { createConnection } = useDbStore.getState();
    try {
      await createConnection({
        name: `${conn.name} (Copy)`,
        engine: conn.engine,
        project_id: conn.project_id,
        host: conn.host,
        port: conn.port,
        database_name: conn.database_name,
        username: conn.username,
        credential_id: conn.credential_id,
        credential_field: conn.credential_field,
        use_ssh_tunnel: conn.use_ssh_tunnel,
        ssh_server_id: conn.ssh_server_id,
        ssh_local_port: conn.ssh_local_port,
        use_ssl: conn.use_ssl,
        ssl_mode: conn.ssl_mode,
        ssl_ca_path: conn.ssl_ca_path,
        ssl_cert_path: conn.ssl_cert_path,
        ssl_key_path: conn.ssl_key_path,
        sqlite_file_path: conn.sqlite_file_path,
        color: conn.color,
      });
    } catch {
      // toast handled by store
    }
  };

  const renderCard = (conn: DbConnectionRow) => (
    <ConnectionCard
      key={conn.id}
      connection={conn}
      onOpen={() => onOpen(conn)}
      onDisconnect={() => onDisconnect(conn)}
      onEdit={() => onEditConnection(conn)}
      onDuplicate={() => handleDuplicate(conn)}
      onDelete={() => onDelete(conn)}
    />
  );

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-white/10 px-6 py-4">
        <div className="flex items-center gap-3">
          <Database className="h-6 w-6 text-[#007AFF] dark:text-[#0A84FF]" />
          <h1 className="text-xl font-semibold">Database</h1>
          <Badge variant="secondary" className="text-xs">
            {connections.length}
          </Badge>
        </div>
        <Button size="sm" onClick={onNewConnection}>
          <Plus className="mr-1.5 h-4 w-4" />
          New connection
        </Button>
      </div>

      {/* Search */}
      <div className="px-6 pt-4">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Search connections..."
            aria-label="Search connections"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>
      </div>

      {/* Connection cards */}
      <div className="flex-1 overflow-y-auto px-6 py-4">
        {!loaded ? (
          loadError ? (
            <ErrorState
              title="Couldn't load your connections"
              error={loadError}
              onRetry={() => void loadConnections()}
            />
          ) : (
            <LoadingState label="Loading connections..." />
          )
        ) : filtered.length === 0 ? (
          search.trim() ? (
            <EmptyState
              icon={Search}
              title={`No connections match "${search.trim()}"`}
              action={
                <Button variant="outline" size="sm" onClick={() => setSearch("")}>
                  Clear search
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={Database}
              title={projectId ? "No connections in this project yet" : "No connections yet"}
              description="Add a MySQL, MariaDB, PostgreSQL, or SQLite database."
              action={
                <Button variant="outline" size="sm" onClick={onNewConnection}>
                  <Plus className="mr-1.5 h-4 w-4" />
                  Add connection
                </Button>
              }
            />
          )
        ) : (
          <div className="space-y-6">
            {/* Project connections */}
            {grouped.withProject.length > 0 && (
              <div>
                <div className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  <FolderKanban className="h-3.5 w-3.5" />
                  Project connections
                </div>
                <div className="grid gap-3 sm:grid-cols-1 md:grid-cols-2 xl:grid-cols-3">
                  {grouped.withProject.map(renderCard)}
                </div>
              </div>
            )}

            {/* Global */}
            {grouped.global.length > 0 && (
              <div>
                <div className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  <Database className="h-3.5 w-3.5" />
                  Global connections
                </div>
                <div className="grid gap-3 sm:grid-cols-1 md:grid-cols-2 xl:grid-cols-3">
                  {grouped.global.map(renderCard)}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Card ─────────────────────────────────────────────────────────────

interface ConnectionCardProps {
  connection: DbConnectionRow;
  onOpen: () => void;
  onDisconnect: () => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

function ConnectionCard({
  connection: conn,
  onOpen,
  onDisconnect,
  onEdit,
  onDuplicate,
  onDelete,
}: ConnectionCardProps) {
  const isConnected = useDbStore((s) => s.activePoolIds.has(conn.id));
  const isLost = useDbStore((s) => conn.id in s.lostPools);
  const activity = useDbStore((s) => s.poolActivity[conn.id]);
  const status = isConnected ? "Connected" : isLost ? "Connection lost" : "Not connected";
  const label = ENGINE_LABELS[conn.engine] ?? conn.engine;
  const colorCls = ENGINE_COLORS[conn.engine] ?? "bg-gray-500/15 text-gray-600";

  const hostDisplay =
    conn.engine === "sqlite"
      ? conn.sqlite_file_path?.split("/").pop() ?? "–"
      : `${conn.host ?? "localhost"}:${conn.port ?? "–"}`;

  return (
    <div className="glass-card group relative flex flex-col gap-2 rounded-xl border border-white/10 p-4 transition-colors hover:border-white/20">
      {/* Top row: name + engine badge */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 truncate">
          <div className="flex items-center gap-2">
            <span
              role="img"
              aria-label={status}
              title={status}
              className={cn(
                "h-2 w-2 shrink-0 rounded-full",
                isConnected ? "bg-green-500" : isLost ? "bg-amber-500" : "bg-gray-400",
              )}
            />
            <span className="truncate text-sm font-semibold">{conn.name}</span>
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {hostDisplay}
            {conn.database_name && ` · ${conn.database_name}`}
          </div>
        </div>
        <Badge className={cn("shrink-0 text-[10px] font-medium", colorCls)}>{label}</Badge>
      </div>

      {/* Tags row */}
      <div className="flex flex-wrap gap-1.5">
        {conn.use_ssh_tunnel === 1 && (
          <Badge variant="outline" className="text-[10px]">SSH Tunnel</Badge>
        )}
        {conn.use_ssl === 1 && (
          <Badge variant="outline" className="text-[10px]">SSL</Badge>
        )}
      </div>

      {/* Last connected */}
      <div className="text-[11px] text-muted-foreground">
        {conn.last_connected_at
          ? `Last connected ${dayjs(conn.last_connected_at).fromNow()}`
          : "Never connected"}
      </div>

      {/* Actions */}
      <div className="mt-1 flex items-center gap-2">
        <Button
          size="sm"
          variant={isConnected ? "secondary" : "default"}
          className="flex-1"
          disabled={!!activity}
          onClick={onOpen}
        >
          <Plug className="mr-1.5 h-3.5 w-3.5" />
          {activity === "connecting"
            ? "Connecting..."
            : activity === "disconnecting"
              ? "Disconnecting..."
              : isConnected
                ? "Open"
                : isLost
                  ? "Reconnect"
                  : "Connect"}
        </Button>

        {(isConnected || isLost) && (
          <Button
            size="sm"
            variant="outline"
            className="text-red-500 hover:text-red-600"
            disabled={!!activity}
            onClick={onDisconnect}
          >
            <Unplug className="mr-1.5 h-3.5 w-3.5" />
            Disconnect
          </Button>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              aria-label={`More actions for ${conn.name}`}
            >
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={onEdit}>
              <Pencil className="mr-2 h-4 w-4" />
              Edit
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onDuplicate}>
              <Copy className="mr-2 h-4 w-4" />
              Duplicate
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-red-500 focus:text-red-500"
              disabled={!!activity}
              onClick={onDelete}
            >
              <Trash2 className="mr-2 h-4 w-4" />
              Delete...
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

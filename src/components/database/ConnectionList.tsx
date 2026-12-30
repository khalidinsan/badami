import { useMemo, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowRight,
  Code2,
  Copy,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Unplug,
  X,
} from "lucide-react";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { AppTile } from "@/components/ui/app-tile";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/ui/status-pill";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import {
  EnvironmentBadge,
  placeOf,
  tunnelServer,
  useServersById,
} from "@/components/database/connectionMeta";
import { SavedQueriesCard } from "@/components/database/SavedQueriesCard";
import { useKnownTableCount } from "@/hooks/useDbSchema";
import { ENGINE_LABELS, explainFailure, stopConnecting } from "@/lib/dbConnections";
import { useDbStore } from "@/stores/dbStore";
import type { DbConnectionRow, ServerCredentialRow } from "@/types/db";

dayjs.extend(relativeTime);

const GRID = "grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(100%,340px),1fr))]";
const engineLabel = (engine: string) => ENGINE_LABELS[engine] ?? engine;

interface ConnectionListProps {
  onNewConnection: () => void;
  onEditConnection: (conn: DbConnectionRow) => void;
  /** Open the workspace, connecting first when needed. With `sql`, in a new query tab. */
  onOpen: (conn: DbConnectionRow, sql?: string) => void;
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
  const activePoolIds = useDbStore((s) => s.activePoolIds);
  const loaded = useDbStore((s) => s.loaded);
  const loadError = useDbStore((s) => s.loadError);
  const loadConnections = useDbStore((s) => s.loadConnections);
  const servers = useServersById();
  const [search, setSearch] = useState("");
  const [chosenEngine, setEngine] = useState("all");

  const connections = useMemo(
    () =>
      projectId ? allConnections.filter((c) => c.project_id === projectId) : allConnections,
    [allConnections, projectId],
  );
  const engines = Object.keys(ENGINE_LABELS).filter((e) => connections.some((c) => c.engine === e));
  // The last connection of an engine can be deleted while it is chosen
  const engine = engines.includes(chosenEngine) ? chosenEngine : "all";
  const term = search.trim();
  const filtered = connections.filter(
    (c) =>
      (engine === "all" || c.engine === engine) &&
      [c.name, c.engine, c.host, c.database_name, tunnelServer(c, servers)?.name].some((v) =>
        v?.toLowerCase().includes(term.toLowerCase()),
      ),
  );
  const openCount = connections.filter((c) => activePoolIds.has(c.id)).length;

  const inProjects = filtered.filter((c) => c.project_id);
  const global = filtered.filter((c) => !c.project_id);
  const groups =
    inProjects.length > 0 && global.length > 0
      ? [
          { title: "Project connections", items: inProjects },
          { title: "Global connections", items: global },
        ]
      : [{ title: null, items: filtered }];

  const handleDuplicate = async (conn: DbConnectionRow) => {
    const { createConnection } = useDbStore.getState();
    try {
      await createConnection({
        name: `${conn.name} (copy)`,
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
      // The store told the user
    }
  };

  const addButton = (
    <Button onClick={onNewConnection}>
      <Plus />
      Add connection
    </Button>
  );

  let content: ReactNode;
  if (!loaded) {
    content = loadError ? (
      <ErrorState
        title="Couldn't load your connections"
        error={loadError}
        onRetry={() => void loadConnections()}
      />
    ) : (
      <div className={GRID} role="status" aria-label="Loading connections">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-[158px] rounded-2xl" />
        ))}
      </div>
    );
  } else if (connections.length === 0) {
    content = (
      <EmptyState
        art="database"
        title={projectId ? "No connections in this project yet" : "Add your first connection"}
        className="min-h-full"
        description="Open a MySQL, MariaDB, PostgreSQL, or SQLite database to browse its tables and run queries."
        action={addButton}
      />
    );
  } else if (filtered.length === 0) {
    content = (
      <EmptyState
        art="searchempty"
        title={term ? `No connections match "${term}"` : "No connections here"}
        description="Try another word or engine."
        action={
          <Button
            variant="outline"
            onClick={() => {
              setSearch("");
              setEngine("all");
            }}
          >
            Show all connections
          </Button>
        }
      />
    );
  } else {
    content = groups.map(({ title, items }) => (
      <section key={title ?? "all"}>
        {title && <h2 className="mb-3 font-display text-[17px] font-semibold">{title}</h2>}
        <div className={GRID}>
          <AnimatePresence initial={false} mode="popLayout">
            {items.map((conn) => (
              <motion.div
                key={conn.id}
                layout="position"
                initial={{ opacity: 0, scale: 0.97 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.97 }}
                transition={{ type: "spring", stiffness: 420, damping: 34 }}
              >
                <ConnectionCard
                  connection={conn}
                  server={tunnelServer(conn, servers)}
                  onOpen={(sql) => onOpen(conn, sql)}
                  onDisconnect={() => onDisconnect(conn)}
                  onEdit={() => onEditConnection(conn)}
                  onDuplicate={() => void handleDuplicate(conn)}
                  onDelete={() => onDelete(conn)}
                />
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
      </section>
    ));
  }

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Database"
        subtitle={
          !loaded
            ? undefined
            : connections.length === 0
            ? "No connections yet"
            : `${connections.length} ${connections.length === 1 ? "connection" : "connections"}, ${openCount} open`
        }
        actions={connections.length > 0 && addButton}
      />

      {connections.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-3 px-6 pt-1 pb-3">
          <div className="relative w-full max-w-[280px]">
            <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder="Search connections"
              aria-label="Search connections"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="elev-card h-[34px] rounded-full border-transparent pl-9 text-[13px] md:text-[13px]"
            />
          </div>
          {engines.length > 1 && (
            <Segmented
              label="Engine"
              value={engine}
              onChange={setEngine}
              options={[
                { value: "all", label: "All" },
                ...engines.map((value) => ({ value, label: engineLabel(value) })),
              ]}
            />
          )}
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-7 overflow-y-auto px-6 pt-2 pb-24">
        {content}
        {loaded && !term && engine === "all" && (
          <SavedQueriesCard connections={connections} onOpen={onOpen} />
        )}
      </div>
    </div>
  );
}

// ── Card ─────────────────────────────────────────────────────────────

interface ConnectionCardProps {
  connection: DbConnectionRow;
  /** The server its SSH tunnel goes through */
  server: ServerCredentialRow | undefined;
  onOpen: (sql?: string) => void;
  onDisconnect: () => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

function ConnectionStatus({ conn }: { conn: DbConnectionRow }) {
  const isConnected = useDbStore((s) => s.activePoolIds.has(conn.id));
  const lostReason = useDbStore((s) => s.lostPools[conn.id]);
  const activity = useDbStore((s) => s.poolActivity[conn.id]);
  const error = useDbStore((s) => s.attempts[conn.id]?.error);
  if (activity === "connecting") return <StatusPill tone="working">Connecting</StatusPill>;
  if (activity === "stopping") return <StatusPill tone="working">Stopping</StatusPill>;
  if (activity === "disconnecting") return <StatusPill tone="working">Disconnecting</StatusPill>;
  if (isConnected) return <StatusPill tone="ok">Connected</StatusPill>;
  if (error) {
    return (
      <span title={error}>
        <StatusPill tone="failed">
          {explainFailure(conn, error).isPassword ? "Password refused" : "Didn't connect"}
        </StatusPill>
      </span>
    );
  }
  if (lostReason !== undefined) {
    return (
      <span title={lostReason}>
        <StatusPill tone="slow">Connection lost</StatusPill>
      </span>
    );
  }
  return <StatusPill tone="idle">Not connected</StatusPill>;
}

function ConnectionCard({
  connection: conn,
  server,
  onOpen,
  onDisconnect,
  onEdit,
  onDuplicate,
  onDelete,
}: ConnectionCardProps) {
  const isConnected = useDbStore((s) => s.activePoolIds.has(conn.id));
  const isLost = useDbStore((s) => conn.id in s.lostPools);
  const activity = useDbStore((s) => s.poolActivity[conn.id]);
  const tableCount = useKnownTableCount(conn.id);
  const place = server ? `Through ${server.name}` : placeOf(conn);

  let note = "Never connected";
  if (isConnected && tableCount !== null) {
    note = `${tableCount.toLocaleString()} ${tableCount === 1 ? "table" : "tables"}`;
  } else if (conn.last_connected_at) {
    note = `Last used ${dayjs(conn.last_connected_at).fromNow()}`;
  }

  return (
    <article className="surface-card flex h-full flex-col gap-3 p-[18px]">
      <div className="flex items-center gap-3">
        <AppTile name="database" className="size-10" />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-semibold" title={conn.name}>
            {conn.name}
          </h3>
          <p
            className="truncate text-xs text-muted-foreground"
            title={conn.engine === "sqlite" ? (conn.sqlite_file_path ?? undefined) : placeOf(conn)}
          >
            {place}
            {conn.database_name && `, ${conn.database_name}`}
          </p>
        </div>
        <ConnectionStatus conn={conn} />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Badge>{engineLabel(conn.engine)}</Badge>
        <EnvironmentBadge server={server} />
        {conn.use_ssh_tunnel === 1 && <Badge variant="secondary">SSH tunnel</Badge>}
        {conn.use_ssl === 1 && <Badge variant="secondary">SSL</Badge>}
        <span className="text-xs text-muted-foreground">{note}</span>
      </div>

      <div className="mt-auto flex items-center gap-1.5">
        {activity === "connecting" ? (
          <>
            <Button variant="secondary" onClick={() => onOpen()}>
              <ArrowRight />
              Show progress
            </Button>
            <Button variant="ghost" onClick={() => stopConnecting(conn.id)}>
              <X />
              Stop
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" loading={!!activity} onClick={() => onOpen()}>
              {isLost ? <RotateCcw /> : <ArrowRight />}
              {activity === "stopping"
                ? "Stopping"
                : activity === "disconnecting"
                  ? "Disconnecting"
                  : isLost
                    ? "Reconnect"
                    : "Open"}
            </Button>
            {!activity && (
              <Button variant="ghost" onClick={() => onOpen("")}>
                <Code2 />
                New query
              </Button>
            )}
          </>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="ml-auto"
              aria-label={`More actions for ${conn.name}`}
            >
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {(isConnected || isLost) && (
              <>
                <DropdownMenuItem disabled={!!activity} onClick={onDisconnect}>
                  <Unplug />
                  Disconnect
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem onClick={onEdit}>
              <Pencil />
              Edit
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onDuplicate}>
              <Copy />
              Duplicate
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" disabled={!!activity} onClick={onDelete}>
              <Trash2 />
              Delete...
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </article>
  );
}

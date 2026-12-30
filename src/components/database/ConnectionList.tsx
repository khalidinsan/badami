import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
import { toast } from "sonner";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { AppTile } from "@/components/ui/app-tile";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SearchField } from "@/components/ui/field";
import type { MenuDef } from "@/components/ui/menu";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/ui/status-pill";
import { EmptyState } from "@/components/ui/view-state";
import {
  EnginePlate,
  EnvironmentBadge,
  placeOf,
  tunnelServer,
  useServersById,
} from "@/components/database/connectionMeta";
import { SavedQueriesCard } from "@/components/database/SavedQueriesCard";
import { useKnownTableCount } from "@/hooks/useDbSchema";
import { ENGINE_LABELS, explainFailure, stopConnecting, usesOwnPassword } from "@/lib/dbConnections";
import { errorText, toastError } from "@/lib/errors";
import { useDbStore } from "@/stores/dbStore";
import { cn } from "@/lib/utils";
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
    () => (projectId ? allConnections.filter((c) => c.project_id === projectId) : allConnections),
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
      toast.success(`${conn.name} (copy) added`, {
        description: usesOwnPassword(conn)
          ? "It has the same settings, without the password."
          : "It has the same settings.",
      });
    } catch (err) {
      toastError("Couldn't duplicate the connection", err, () => void handleDuplicate(conn));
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
      <Notice
        title="Couldn't load your connections"
        action={
          <Button size="sm" variant="outline" onClick={() => void loadConnections()}>
            Try again
          </Button>
        }
      >
        {errorText(loadError)}
      </Notice>
    ) : (
      <div className={GRID} role="status" aria-label="Loading connections">
        {[0, 1, 2].map((i) => (
          <div key={i} className="surface-card flex h-[158px] flex-col gap-4 p-[18px]">
            <div className="flex items-center gap-3">
              <Skeleton className="size-10 rounded-xl" />
              <div className="space-y-2">
                <Skeleton className="h-3 w-40 rounded-full" />
                <Skeleton className="h-2.5 w-24 rounded-full" />
              </div>
            </div>
            <Skeleton className="h-5 w-32 rounded-full" />
            <Skeleton className="mt-auto h-9 w-28 rounded-full" />
          </div>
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
        icon={Search}
        title={term ? `No connections match “${term}”` : "No connections here"}
        description="Try another word or engine."
        action={
          <Button
            variant="secondary"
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
          <SearchField
            value={search}
            onChange={setSearch}
            label="Search connections"
            className="w-full max-w-[280px]"
          />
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
        {loaded && !term && engine === "all" && <SavedQueriesCard connections={connections} onOpen={onOpen} />}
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

  const card = useRef<HTMLElement>(null);
  const isNew = useDbStore((s) => s.addedConnectionId === conn.id);
  useEffect(() => {
    if (!isNew) return;
    card.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    const timer = setTimeout(() => useDbStore.setState({ addedConnectionId: null }), 1300);
    return () => clearTimeout(timer);
  }, [isNew]);

  const menu = (): MenuDef => ({
    header: {
      lead: <EnginePlate engine={conn.engine} />,
      title: conn.name,
      subtitle: `${isConnected ? "Connected" : engineLabel(conn.engine)}, ${placeOf(conn)}`,
    },
    groups: [
      {
        items: [
          { label: "Edit", icon: Pencil, onSelect: onEdit },
          { label: "Duplicate", icon: Copy, onSelect: onDuplicate },
          (isConnected || isLost) && {
            label: "Disconnect",
            icon: Unplug,
            disabled: !!activity,
            onSelect: onDisconnect,
          },
        ],
      },
    ],
    danger: [{ label: "Delete", icon: Trash2, disabled: !!activity, onSelect: onDelete }],
  });

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <article ref={card} className={cn("surface-card flex h-full flex-col gap-3 p-[18px]", isNew && "motion-glow")}>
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
            <EnvironmentBadge environment={server?.environment} title={server && `Environment of ${server.name}`} />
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
                <Button variant="ghost" size="icon-sm" className="ml-auto" aria-label={`More actions for ${conn.name}`}>
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" menu={menu} />
            </DropdownMenu>
          </div>
        </article>
      </ContextMenuTrigger>
      <ContextMenuContent menu={menu} />
    </ContextMenu>
  );
}

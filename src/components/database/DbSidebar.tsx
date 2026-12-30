import { memo, useState, type ComponentProps, type ReactNode } from "react";
import {
  ChevronRight,
  Columns3,
  Database,
  Eraser,
  Eye,
  Plus,
  RefreshCw,
  Search,
  Table2,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import {
  refreshDatabases,
  refreshTables,
  useDatabaseList,
  useTableList,
  type TableInfo,
} from "@/hooks/useDbSchema";
import { useDbStore, type DbEngine, type DbTab } from "@/stores/dbStore";
import { confirmDropTable, confirmTruncateTable } from "@/lib/dbTableActions";
import { CreateTableWizard } from "@/components/database/schema/CreateTableWizard";
import { cn } from "@/lib/utils";
import type { DbConnectionRow } from "@/types/db";

/** Memoized, because typing SQL renders the workspace around it. */
export const DbSidebar = memo(function DbSidebar({ connection }: { connection: DbConnectionRow }) {
  const poolId = connection.id;
  const connected = useDbStore((s) => s.activePoolIds.has(poolId));
  const activeDatabase = useDbStore((s) => s.activeDatabases[poolId]);
  const setActiveDatabase = useDbStore((s) => s.setActiveDatabase);
  const openTab = useDbStore((s) => s.openTab);
  /** The table or view on screen */
  const shownTable = useDbStore((s) => {
    const tab = s.tabs.find((t) => t.id === s.activeTabIds[poolId]);
    return tab?.database === s.activeDatabases[poolId] ? tab?.tableName : undefined;
  });
  const databases = useDatabaseList(poolId);
  const tables = useTableList(poolId, activeDatabase);

  const [search, setSearch] = useState("");
  const [expandedTables, setExpandedTables] = useState(true);
  const [expandedViews, setExpandedViews] = useState(true);
  const [creating, setCreating] = useState(false);
  const loading = tables.loading || databases.loading;

  const kind = connection.engine === "postgresql" ? "schema" : "database";
  const refresh = () => {
    void refreshDatabases(poolId);
    if (activeDatabase) void refreshTables(poolId, activeDatabase);
  };

  const query = search.toLowerCase();
  const matches = (tables.items ?? []).filter((t) => t.name.toLowerCase().includes(query));
  const filteredTables = matches.filter((t) => t.table_type === "table");
  const filteredViews = matches.filter((t) => t.table_type === "view");

  const open = (type: DbTab["type"], title: string, tableName?: string) =>
    openTab({ type, title, connectionId: poolId, tableName, database: activeDatabase });
  const target = (table: TableInfo) => ({
    poolId,
    database: activeDatabase ?? "",
    table: table.name,
    rowCount: table.row_count,
  });

  return (
    <div className="surface-card flex h-full w-full flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-1.5 px-3 pt-3">
        <div className="relative min-w-0 flex-1">
          <Search className="absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Find a table"
            aria-label="Find a table"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-8 rounded-full border-transparent bg-well pl-8 text-[13px] md:text-[13px]"
          />
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={refresh}
          disabled={!connected || loading}
          aria-label={loading ? "Refreshing" : "Refresh"}
          title={loading ? "Refreshing" : "Refresh"}
        >
          {loading ? <Spinner /> : <RefreshCw />}
        </Button>
      </div>

      {/* Database or schema selector */}
      {connection.engine !== "sqlite" && databases.items && databases.items.length > 0 && (
        <div className="shrink-0 px-3 pt-2">
          <Select
            value={activeDatabase ?? ""}
            onValueChange={(name) => setActiveDatabase(poolId, name)}
          >
            <SelectTrigger
              size="sm"
              className="w-full border-transparent bg-well text-[13px]"
              aria-label={`Select ${kind}`}
              title={kind === "schema" ? "Schema" : "Database"}
            >
              <Database className="text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate text-left">
                <SelectValue placeholder={`Select a ${kind}`} />
              </span>
            </SelectTrigger>
            <SelectContent>
              {databases.items.map((d) => (
                <SelectItem key={d.name} value={d.name}>
                  {d.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {/* Object tree */}
      <div className="flex-1 overflow-y-auto px-3 pt-1.5 pb-3">
        {databases.error && !databases.loading && !activeDatabase ? (
          <ErrorState
            compact
            title={`Couldn't load the ${kind} list`}
            error={databases.error}
            onRetry={connected ? refresh : undefined}
          />
        ) : databases.items?.length === 0 ? (
          <EmptyState compact icon={Database} title={`No ${kind}s you can open`} />
        ) : tables.items === null ? (
          tables.error && !tables.loading ? (
            <ErrorState
              compact
              title="Couldn't load tables"
              error={tables.error}
              onRetry={connected ? refresh : undefined}
            />
          ) : (
            connected && (
              <div role="status" aria-label="Loading tables" className="space-y-2 pt-3">
                {[70, 45, 60, 80, 50].map((width) => (
                  <Skeleton key={width} className="h-5" style={{ width: `${width}%` }} />
                ))}
              </div>
            )
          )
        ) : (
          <>
            {tables.error && connected && !tables.loading ? (
              <button
                className="mb-1 rounded-xl bg-warning-soft px-3 py-2 text-left text-xs text-warning-ink transition-[filter] hover:brightness-95"
                onClick={refresh}
              >
                Couldn't refresh, so this list may be out of date. Try again
              </button>
            ) : null}
            {/* Tables */}
            <TreeSection
              label="Tables"
              count={filteredTables.length}
              expanded={expandedTables}
              onToggle={() => setExpandedTables(!expandedTables)}
              action={
                connected && (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={() => setCreating(true)}
                    aria-label="Create table"
                    title="Create table"
                  >
                    <Plus />
                  </Button>
                )
              }
            >
              {filteredTables.length === 0 && (
                <p className="px-2.5 py-1 text-xs text-muted-foreground">
                  {search ? `No tables match "${search}"` : `No tables in ${activeDatabase}`}
                </p>
              )}
              {filteredTables.map((t) => (
                <ContextMenu key={t.name}>
                  <ContextMenuTrigger asChild>
                    <TreeItem
                      name={t.name}
                      icon={Table2}
                      count={t.row_count}
                      selected={t.name === shownTable}
                      onClick={() => open("table", t.name, t.name)}
                    />
                  </ContextMenuTrigger>
                  <ContextMenuContent>
                    <ContextMenuItem onClick={() => open("table", t.name, t.name)}>
                      <Table2 />
                      Open data
                    </ContextMenuItem>
                    <ContextMenuItem onClick={() => open("structure", `Structure: ${t.name}`, t.name)}>
                      <Columns3 />
                      View structure
                    </ContextMenuItem>
                    <ContextMenuItem
                      disabled={!connected}
                      onClick={() => void confirmTruncateTable(target(t))}
                      variant="destructive"
                    >
                      <Eraser />
                      Delete all rows...
                    </ContextMenuItem>
                    <ContextMenuItem
                      disabled={!connected}
                      onClick={() => void confirmDropTable(target(t))}
                      variant="destructive"
                    >
                      <Trash2 />
                      Drop table...
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              ))}
            </TreeSection>

            {/* Views */}
            {filteredViews.length > 0 && (
              <TreeSection
                label="Views"
                count={filteredViews.length}
                expanded={expandedViews}
                onToggle={() => setExpandedViews(!expandedViews)}
              >
                {filteredViews.map((v) => (
                  <TreeItem
                    key={v.name}
                    name={v.name}
                    icon={Eye}
                    selected={v.name === shownTable}
                    onClick={() => open("table", v.name, v.name)}
                  />
                ))}
              </TreeSection>
            )}
          </>
        )}
      </div>

      {creating && (
        <CreateTableWizard
          poolId={poolId}
          engine={connection.engine as DbEngine}
          database={activeDatabase}
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            refresh();
          }}
        />
      )}
    </div>
  );
});

// ── Sub-components ──────────────────────────────────────────────────

function TreeSection({
  label,
  count,
  expanded,
  onToggle,
  action,
  children,
}: {
  label: string;
  count: number;
  expanded: boolean;
  onToggle: () => void;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="pb-2">
      <div className="flex h-8 items-center pr-1">
        <button
          className="flex h-7 flex-1 items-center gap-1.5 rounded-lg px-2 text-[11px] font-semibold text-muted-foreground transition-colors hover:text-foreground"
          onClick={onToggle}
          aria-expanded={expanded}
        >
          <ChevronRight className={cn("size-3 transition-transform", expanded && "rotate-90")} />
          {label}
          <span className="font-normal tabular-nums">{count.toLocaleString()}</span>
        </button>
        {action}
      </div>
      {expanded && children}
    </section>
  );
}

/** Takes the props of the context menu trigger around it. */
function TreeItem({
  name,
  icon: Icon,
  count,
  selected,
  ...props
}: {
  name: string;
  icon: typeof Table2;
  count?: number | null;
  /** Its data or structure is on screen */
  selected: boolean;
} & ComponentProps<"button">) {
  return (
    <button
      aria-current={selected || undefined}
      title={name}
      className={cn(
        "flex h-8 w-full items-center gap-2.5 rounded-xl px-2.5 text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        selected ? "bg-blue-soft font-semibold text-blue-ink" : "text-foreground hover:bg-well",
      )}
      {...props}
    >
      <Icon className={cn("size-3.5 shrink-0", !selected && "text-muted-foreground")} />
      <span className="min-w-0 flex-1 truncate text-left">{name}</span>
      {count != null && (
        <span
          className={cn("text-xs font-normal tabular-nums", !selected && "text-muted-foreground")}
          title={`About ${count.toLocaleString()} rows`}
        >
          {formatCount(count)}
        </span>
      )}
    </button>
  );
}

function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

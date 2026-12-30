import { memo, useState, type ComponentProps, type ReactNode } from "react";
import { ChevronRight, Database, Eye, Plus, Search, Table2 } from "lucide-react";
import { DatabaseSelect } from "@/components/database/DatabaseSelect";
import { CreateTableWizard } from "@/components/database/schema/CreateTableWizard";
import { tableMenu } from "@/components/database/tableMenu";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { SearchField } from "@/components/ui/field";
import { Collapse, RefreshIcon, SkeletonSwap } from "@/components/ui/motion";
import { Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { Tip } from "@/components/ui/tooltip";
import { EmptyState } from "@/components/ui/view-state";
import {
  refreshDatabases,
  refreshTables,
  useDatabaseList,
  useTableList,
  type TableInfo,
} from "@/hooks/useDbSchema";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useDbStore, type DbEngine } from "@/stores/dbStore";
import type { DbConnectionRow } from "@/types/db";

/** Above this, a section opens at once: heights only move in short lists */
const ANIMATED_ROWS = 80;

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

  const row = (item: TableInfo) => (
    <ContextMenu key={item.name}>
      <ContextMenuTrigger asChild>
        <TreeItem
          name={item.name}
          icon={item.table_type === "view" ? Eye : Table2}
          count={item.table_type === "view" ? undefined : item.row_count}
          selected={item.name === shownTable}
          onClick={() =>
            openTab({
              type: "table",
              title: item.name,
              connectionId: poolId,
              tableName: item.name,
              database: activeDatabase,
            })
          }
        />
      </ContextMenuTrigger>
      <ContextMenuContent menu={() => tableMenu(poolId, activeDatabase ?? "", item)} />
    </ContextMenu>
  );
  const tryAgain = connected && (
    <Button size="sm" variant="outline" onClick={refresh}>
      Try again
    </Button>
  );
  const firstLoad = tables.items === null;

  return (
    <div className="surface-card flex h-full w-full flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-1.5 px-3 pt-3">
        <SearchField
          value={search}
          onChange={setSearch}
          label="Find a table"
          className="min-w-0 flex-1 [&_input]:h-8 [&_input]:border-transparent [&_input]:bg-well [&_input]:text-[13px]"
        />
        <Tip label={loading ? "Refreshing" : "Refresh"} side="bottom">
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => !loading && refresh()}
            disabled={!connected}
            aria-label={loading ? "Refreshing" : "Refresh"}
          >
            <RefreshIcon busy={loading} />
          </Button>
        </Tip>
      </div>

      {/* Database or schema selector */}
      {connection.engine !== "sqlite" && databases.items && databases.items.length > 0 && (
        <div className="shrink-0 px-3 pt-2">
          <DatabaseSelect
            kind={kind}
            value={activeDatabase}
            names={databases.items.map((d) => d.name)}
            onChange={(name) => setActiveDatabase(poolId, name)}
            label={`Select ${kind}`}
            className="w-full border-transparent bg-well text-[13px]"
          />
        </div>
      )}

      {/* Object tree */}
      <div className="flex-1 overflow-y-auto px-3 pt-1.5 pb-3">
        {databases.error && !databases.loading && !activeDatabase ? (
          <Notice title={`Couldn't load the ${kind} list`} className="mt-1.5 flex-wrap" action={tryAgain}>
            {errorText(databases.error)}
          </Notice>
        ) : databases.items?.length === 0 ? (
          <EmptyState
            compact
            icon={Database}
            title={`No ${kind}s you can open`}
            description={`This user has no access to any ${kind} here.`}
          />
        ) : firstLoad && tables.error && !tables.loading ? (
          <Notice title="Couldn't load tables" className="mt-1.5 flex-wrap" action={tryAgain}>
            {errorText(tables.error)}
          </Notice>
        ) : (
          <SkeletonSwap
            loading={firstLoad}
            skeleton={
              connected && (
                <div role="status" aria-label="Loading tables" className="space-y-4 px-1.5 pt-4">
                  {[60, 40, 55, 72, 46].map((width) => (
                    <Skeleton key={width} className="h-2.5 rounded-full" style={{ width: `${width}%` }} />
                  ))}
                </div>
              )
            }
          >
            <Collapse open={!!tables.error && connected && !tables.loading}>
              <Notice tone="warning" title="This list may be old" className="my-1.5 flex-wrap" action={tryAgain}>
                Couldn't refresh it
              </Notice>
            </Collapse>
            {matches.length === 0 ? (
              query ? (
                <EmptyState
                  compact
                  icon={Search}
                  title={`No tables match “${search}”`}
                  action={
                    <Button size="sm" variant="secondary" onClick={() => setSearch("")}>
                      Clear search
                    </Button>
                  }
                />
              ) : (
                <EmptyState
                  compact
                  icon={Table2}
                  title={`No tables in ${activeDatabase}`}
                  description="Create one, or import a file."
                  action={
                    connected && (
                      <Button size="sm" variant="secondary" onClick={() => setCreating(true)}>
                        <Plus />
                        Create table
                      </Button>
                    )
                  }
                />
              )
            ) : (
              <>
                <TreeSection
                  label="Tables"
                  count={filteredTables.length}
                  expanded={expandedTables}
                  onToggle={() => setExpandedTables(!expandedTables)}
                  action={
                    connected && (
                      <Tip label="Create table" side="right">
                        <Button variant="ghost" size="icon-xs" onClick={() => setCreating(true)} aria-label="Create table">
                          <Plus />
                        </Button>
                      </Tip>
                    )
                  }
                >
                  {filteredTables.map(row)}
                </TreeSection>
                {filteredViews.length > 0 && (
                  <TreeSection
                    label="Views"
                    count={filteredViews.length}
                    expanded={expandedViews}
                    onToggle={() => setExpandedViews(!expandedViews)}
                  >
                    {filteredViews.map(row)}
                  </TreeSection>
                )}
              </>
            )}
          </SkeletonSwap>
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
          <ChevronRight className={cn("size-3 transition-transform duration-200 ease-out-quint", expanded && "rotate-90")} />
          {label}
          <span className="font-normal tabular-nums">{count.toLocaleString()}</span>
        </button>
        {action}
      </div>
      {count > ANIMATED_ROWS ? expanded && children : <Collapse open={expanded}>{children}</Collapse>}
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

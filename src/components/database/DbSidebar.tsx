import { memo, useState } from "react";
import {
  ChevronRight,
  ChevronDown,
  Table2,
  Eye,
  Database,
  RefreshCw,
  Plus,
  Search,
  Columns3,
  GitFork,
  PlusSquare,
  Download,
  Upload,
  Trash2,
  Eraser,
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
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import {
  refreshDatabases,
  refreshTables,
  useDatabaseList,
  useTableList,
  type TableInfo,
} from "@/hooks/useDbSchema";
import { notifyTableChanged } from "@/hooks/useTableData";
import { useDbStore, type DbEngine, type DbTab } from "@/stores/dbStore";
import { confirmDropTable, confirmTruncateTable } from "@/lib/dbTableActions";
import { CreateTableWizard } from "@/components/database/schema/CreateTableWizard";
import { ExportModal } from "@/components/database/transfer/ExportModal";
import { ImportModal } from "@/components/database/transfer/ImportModal";
import { cn } from "@/lib/utils";
import type { DbConnectionRow } from "@/types/db";

/** Memoized, because typing SQL renders the workspace around it. */
export const DbSidebar = memo(function DbSidebar({ connection }: { connection: DbConnectionRow }) {
  const poolId = connection.id;
  const connected = useDbStore((s) => s.activePoolIds.has(poolId));
  const activeDatabase = useDbStore((s) => s.activeDatabases[poolId]);
  const setActiveDatabase = useDbStore((s) => s.setActiveDatabase);
  const openTab = useDbStore((s) => s.openTab);
  const openQueryTab = useDbStore((s) => s.openQueryTab);
  const databases = useDatabaseList(poolId);
  const tables = useTableList(poolId, activeDatabase);

  const [search, setSearch] = useState("");
  const [expandedTables, setExpandedTables] = useState(true);
  const [expandedViews, setExpandedViews] = useState(true);
  const [modal, setModal] = useState<"create" | "export" | "import" | null>(null);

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
    <div className="flex h-full w-full flex-col border-r border-border bg-background/60">
      {/* Connection header */}
      <div className="flex items-center gap-1 border-b border-border px-3 py-2.5">
        <span
          role="img"
          aria-label={connected ? "Connected" : "Connection lost"}
          title={connected ? "Connected" : "Connection lost"}
          className={cn("h-2 w-2 shrink-0 rounded-full", connected ? "bg-green-500" : "bg-amber-500")}
        />
        <span className="ml-1 flex-1 truncate text-xs font-semibold">{connection.name}</span>
        <HeaderButton
          label="Refresh"
          onClick={refresh}
          disabled={!connected || tables.loading || databases.loading}
        >
          <RefreshCw
            className={cn("h-3 w-3", (tables.loading || databases.loading) && "animate-spin")}
          />
        </HeaderButton>
        <HeaderButton
          label="ER diagram"
          onClick={() => open("er", `ER: ${activeDatabase}`)}
          disabled={!connected || !activeDatabase}
        >
          <GitFork className="h-3 w-3" />
        </HeaderButton>
        <HeaderButton
          label="Export"
          onClick={() => setModal("export")}
          disabled={!connected || !activeDatabase}
        >
          <Download className="h-3 w-3" />
        </HeaderButton>
        <HeaderButton
          label="Import"
          onClick={() => setModal("import")}
          disabled={!connected || !activeDatabase}
        >
          <Upload className="h-3 w-3" />
        </HeaderButton>
        <HeaderButton label="New query" onClick={() => openQueryTab(poolId)}>
          <Plus className="h-3 w-3" />
        </HeaderButton>
      </div>

      {/* Database or schema selector */}
      {connection.engine !== "sqlite" && databases.items && databases.items.length > 0 && (
        <div className="space-y-1 border-b border-border px-3 py-2">
          <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
            {kind}
          </span>
          <Select
            value={activeDatabase ?? ""}
            onValueChange={(name) => setActiveDatabase(poolId, name)}
          >
            <SelectTrigger className="h-7 text-xs" aria-label={`Select ${kind}`}>
              <SelectValue placeholder={`Select ${kind}...`} />
            </SelectTrigger>
            <SelectContent>
              {databases.items.map((d) => (
                <SelectItem key={d.name} value={d.name}>
                  <div className="flex items-center gap-1.5">
                    <Database className="h-3 w-3" />
                    {d.name}
                  </div>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {/* Search */}
      <div className="px-3 py-2">
        <div className="relative">
          <Search className="absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Filter tables..."
            aria-label="Filter tables"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-7 pl-7 text-xs"
          />
        </div>
      </div>

      {/* Object tree */}
      <div className="flex-1 overflow-x-auto overflow-y-auto px-1 pb-2">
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
            connected && <LoadingState compact label="Loading tables..." />
          )
        ) : (
          <>
            {tables.error && connected && !tables.loading ? (
              <button
                className="mx-1 mb-1 rounded-md bg-amber-500/10 px-2 py-1 text-left text-[11px] text-amber-600 hover:bg-amber-500/20 dark:text-amber-400"
                onClick={refresh}
              >
                Couldn't refresh, so this list may be out of date. Try again
              </button>
            ) : null}
            {/* Tables */}
            <TreeSection
              label="Tables"
              icon={<Table2 className="h-3.5 w-3.5" />}
              count={filteredTables.length}
              expanded={expandedTables}
              onToggle={() => setExpandedTables(!expandedTables)}
              onAction={connected ? () => setModal("create") : undefined}
              actionIcon={<PlusSquare className="h-3 w-3" />}
              actionTooltip="Create table"
            >
              {filteredTables.length === 0 && (
                <p className="px-2 py-1 text-[11px] text-muted-foreground">
                  {search ? `No tables match "${search}"` : `No tables in ${activeDatabase}`}
                </p>
              )}
              {filteredTables.map((t) => (
                <ContextMenu key={t.name}>
                  <ContextMenuTrigger asChild>
                    <div>
                      <TreeItem
                        name={t.name}
                        icon={<Table2 className="h-3 w-3 text-blue-400" />}
                        badge={t.row_count != null ? formatCount(t.row_count) : undefined}
                        onClick={() => open("table", t.name, t.name)}
                      />
                    </div>
                  </ContextMenuTrigger>
                  <ContextMenuContent>
                    <ContextMenuItem onClick={() => open("table", t.name, t.name)}>
                      <Table2 className="mr-2 h-3.5 w-3.5" />
                      Open data
                    </ContextMenuItem>
                    <ContextMenuItem onClick={() => open("structure", `Structure: ${t.name}`, t.name)}>
                      <Columns3 className="mr-2 h-3.5 w-3.5" />
                      View structure
                    </ContextMenuItem>
                    <ContextMenuItem
                      disabled={!connected}
                      onClick={() => void confirmTruncateTable(target(t))}
                      className="text-orange-400 focus:text-orange-400"
                    >
                      <Eraser className="mr-2 h-3.5 w-3.5" />
                      Delete all rows...
                    </ContextMenuItem>
                    <ContextMenuItem
                      disabled={!connected}
                      onClick={() => void confirmDropTable(target(t))}
                      className="text-red-400 focus:text-red-400"
                    >
                      <Trash2 className="mr-2 h-3.5 w-3.5" />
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
                icon={<Eye className="h-3.5 w-3.5" />}
                count={filteredViews.length}
                expanded={expandedViews}
                onToggle={() => setExpandedViews(!expandedViews)}
              >
                {filteredViews.map((v) => (
                  <TreeItem
                    key={v.name}
                    name={v.name}
                    icon={<Eye className="h-3 w-3 text-purple-400" />}
                    onClick={() => open("table", v.name, v.name)}
                  />
                ))}
              </TreeSection>
            )}
          </>
        )}
      </div>

      {modal === "create" && (
        <CreateTableWizard
          poolId={poolId}
          engine={connection.engine as DbEngine}
          database={activeDatabase}
          onClose={() => setModal(null)}
          onCreated={() => {
            setModal(null);
            refresh();
          }}
        />
      )}

      {modal === "export" && (
        <ExportModal poolId={poolId} database={activeDatabase} onClose={() => setModal(null)} />
      )}

      {modal === "import" && (
        <ImportModal
          poolId={poolId}
          database={activeDatabase}
          onClose={() => setModal(null)}
          onComplete={() => {
            refresh();
            notifyTableChanged({ poolId, database: activeDatabase ?? null, table: null });
          }}
        />
      )}
    </div>
  );
});

// ── Sub-components ──────────────────────────────────────────────────

function HeaderButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6"
          onClick={onClick}
          disabled={disabled}
          aria-label={label}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function TreeSection({
  label,
  icon,
  count,
  expanded,
  onToggle,
  onAction,
  actionIcon,
  actionTooltip,
  children,
}: {
  label: string;
  icon: React.ReactNode;
  count: number;
  expanded: boolean;
  onToggle: () => void;
  onAction?: () => void;
  actionIcon?: React.ReactNode;
  actionTooltip?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="group flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-white/5">
        <button
          className="flex flex-1 items-center gap-1.5"
          onClick={onToggle}
          aria-expanded={expanded}
        >
          {expanded ? (
            <ChevronDown className="h-3 w-3" />
          ) : (
            <ChevronRight className="h-3 w-3" />
          )}
          {icon}
          {label}
          <span className="ml-auto text-[10px]">{count}</span>
        </button>
        {onAction && actionIcon && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                className="opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100"
                aria-label={actionTooltip}
                onClick={(e) => { e.stopPropagation(); onAction(); }}
              >
                {actionIcon}
              </button>
            </TooltipTrigger>
            {actionTooltip && <TooltipContent>{actionTooltip}</TooltipContent>}
          </Tooltip>
        )}
      </div>
      {expanded && <div className="ml-3">{children}</div>}
    </div>
  );
}

function TreeItem({
  name,
  icon,
  badge,
  onClick,
}: {
  name: string;
  icon: React.ReactNode;
  badge?: string;
  onClick: () => void;
}) {
  return (
    <button
      className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-xs hover:bg-white/5"
      onClick={onClick}
    >
      {icon}
      <span className="flex-1 truncate text-left">{name}</span>
      {badge && (
        <span className="text-[10px] text-muted-foreground">{badge}</span>
      )}
    </button>
  );
}

function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

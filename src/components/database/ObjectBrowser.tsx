import { useState } from "react";
import {
  Table2,
  Eye,
  Search,
  RefreshCw,
  Columns3,
  Eraser,
  Trash2,
  PlusSquare,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import { refreshTables, useTableList, type TableInfo } from "@/hooks/useDbSchema";
import { useDbStore, type DbEngine } from "@/stores/dbStore";
import { confirmDropTable, confirmTruncateTable } from "@/lib/dbTableActions";
import { CreateTableWizard } from "@/components/database/schema/CreateTableWizard";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";

interface ObjectBrowserProps {
  poolId: string;
  engine: DbEngine;
}

type ObjectFilter = "tables" | "views";
type SortField = "name" | "row_count" | "data_length" | "engine" | "created_at" | "updated_at" | "collation" | "comment";
type SortDir = "asc" | "desc";

/** Tables and views of the database that is selected in the sidebar. */
export function ObjectBrowser({ poolId, engine }: ObjectBrowserProps) {
  const connected = useDbStore((s) => s.activePoolIds.has(poolId));
  const db = useDbStore((s) => s.activeDatabases[poolId]);
  const openTab = useDbStore((s) => s.openTab);
  const { items, error, loading } = useTableList(poolId, db);
  const tables = items ?? [];
  const [search, setSearch] = useState("");
  const [activeFilter, setActiveFilter] = useState<ObjectFilter>("tables");
  const [showCreateTable, setShowCreateTable] = useState(false);
  const [sortField, setSortField] = useState<SortField>("name");
  const [sortDir, setSortDir] = useState<SortDir>("asc");

  const refresh = () => {
    if (db) void refreshTables(poolId, db);
  };

  const filteredItems = tables
    .filter((t) => {
      const matchType =
        activeFilter === "tables" ? t.table_type === "table" : t.table_type === "view";
      const matchSearch = !search || t.name.toLowerCase().includes(search.toLowerCase());
      return matchType && matchSearch;
    })
    .sort((a, b) => {
      let cmp = 0;
      switch (sortField) {
        case "name":
          cmp = a.name.localeCompare(b.name);
          break;
        case "row_count":
          cmp = (a.row_count ?? 0) - (b.row_count ?? 0);
          break;
        case "data_length":
          cmp = (a.data_length ?? 0) - (b.data_length ?? 0);
          break;
        case "engine":
          cmp = (a.engine ?? "").localeCompare(b.engine ?? "");
          break;
        case "created_at":
          cmp = (a.created_at ?? "").localeCompare(b.created_at ?? "");
          break;
        case "updated_at":
          cmp = (a.updated_at ?? "").localeCompare(b.updated_at ?? "");
          break;
        case "collation":
          cmp = (a.collation ?? "").localeCompare(b.collation ?? "");
          break;
        case "comment":
          cmp = (a.comment ?? "").localeCompare(b.comment ?? "");
          break;
      }
      return sortDir === "asc" ? cmp : -cmp;
    });

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      setSortDir("asc");
    }
  };

  const handleOpenTable = (table: TableInfo) =>
    openTab({
      type: "table",
      title: table.name,
      connectionId: poolId,
      tableName: table.name,
      database: db,
    });

  const handleOpenStructure = (tableName: string) =>
    openTab({
      type: "structure",
      title: `Structure: ${tableName}`,
      connectionId: poolId,
      tableName,
      database: db,
    });

  const target = (table: TableInfo) => ({
    poolId,
    database: db ?? "",
    table: table.name,
    rowCount: table.row_count,
  });

  const tableCount = tables.filter((t) => t.table_type === "table").length;
  const viewCount = tables.filter((t) => t.table_type === "view").length;

  const SortIcon = ({ field }: { field: SortField }) => {
    if (sortField !== field) return <ArrowUpDown className="h-3 w-3 opacity-30" />;
    return sortDir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />;
  };

  return (
    <div className="flex h-full flex-col">
      {/* Toolbar */}
      <div className="flex items-center gap-2 border-b border-border/40 px-4 py-2.5">
        {/* Filter tabs */}
        <div className="flex items-center gap-0.5 rounded-md bg-muted/50 p-0.5">
          <button
            className={cn(
              "flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors",
              activeFilter === "tables"
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
            onClick={() => setActiveFilter("tables")}
          >
            <Table2 className="h-3 w-3" />
            Tables
            <span className="ml-0.5 text-[10px] text-muted-foreground">{tableCount}</span>
          </button>
          <button
            className={cn(
              "flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors",
              activeFilter === "views"
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
            onClick={() => setActiveFilter("views")}
          >
            <Eye className="h-3 w-3" />
            Views
            <span className="ml-0.5 text-[10px] text-muted-foreground">{viewCount}</span>
          </button>
        </div>

        {/* Search */}
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Filter objects..."
            aria-label="Filter objects"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-7 pl-7 text-xs"
          />
        </div>

        <div className="ml-auto flex items-center gap-1">
          {activeFilter === "tables" && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1.5 text-xs"
              onClick={() => setShowCreateTable(true)}
              disabled={!connected || !db}
            >
              <PlusSquare className="h-3 w-3" />
              Create table
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            onClick={refresh}
            disabled={!connected || loading}
            aria-label="Refresh"
            title="Refresh"
          >
            <RefreshCw className={cn("h-3 w-3", loading && "animate-spin")} />
          </Button>
        </div>
      </div>

      {error && items && connected && !loading ? (
        <p role="status" className="bg-amber-500/10 px-4 py-1.5 text-xs text-amber-600 dark:text-amber-400">
          Couldn't refresh, so this list may be out of date. {errorText(error)}
        </p>
      ) : null}

      {/* Table content */}
      <div className="flex-1 overflow-auto">
        {items === null ? (
          error && !loading ? (
            <ErrorState
              title="Couldn't load tables"
              error={error}
              onRetry={connected ? refresh : undefined}
            />
          ) : (
            connected && db && <LoadingState label="Loading tables..." />
          )
        ) : filteredItems.length === 0 ? (
          <EmptyState
            icon={activeFilter === "tables" ? Table2 : Eye}
            title={
              search ? `No ${activeFilter} match "${search}"` : `No ${activeFilter} in ${db}`
            }
            action={
              search && (
                <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setSearch("")}>
                  Clear filter
                </Button>
              )
            }
          />
        ) : (
          <table className="w-full text-xs">
            <thead className="sticky top-0 z-10 bg-background/95 backdrop-blur">
              <tr className="border-b border-border/40">
                <th className="whitespace-nowrap px-3 py-2 text-left font-medium text-muted-foreground">
                  <button className="flex items-center gap-1" onClick={() => handleSort("name")}>
                    Name <SortIcon field="name" />
                  </button>
                </th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium text-muted-foreground">
                  <button className="ml-auto flex items-center gap-1" onClick={() => handleSort("row_count")}>
                    Rows <SortIcon field="row_count" />
                  </button>
                </th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium text-muted-foreground">
                  <button className="ml-auto flex items-center gap-1" onClick={() => handleSort("data_length")}>
                    Data Length <SortIcon field="data_length" />
                  </button>
                </th>
                <th className="whitespace-nowrap px-3 py-2 text-left font-medium text-muted-foreground">
                  <button className="flex items-center gap-1" onClick={() => handleSort("engine")}>
                    Engine <SortIcon field="engine" />
                  </button>
                </th>
                <th className="whitespace-nowrap px-3 py-2 text-left font-medium text-muted-foreground">
                  <button className="flex items-center gap-1" onClick={() => handleSort("created_at")}>
                    Created <SortIcon field="created_at" />
                  </button>
                </th>
                <th className="whitespace-nowrap px-3 py-2 text-left font-medium text-muted-foreground">
                  <button className="flex items-center gap-1" onClick={() => handleSort("updated_at")}>
                    Modified <SortIcon field="updated_at" />
                  </button>
                </th>
                <th className="whitespace-nowrap px-3 py-2 text-left font-medium text-muted-foreground">
                  <button className="flex items-center gap-1" onClick={() => handleSort("collation")}>
                    Collation <SortIcon field="collation" />
                  </button>
                </th>
                <th className="whitespace-nowrap px-3 py-2 text-left font-medium text-muted-foreground">
                  <button className="flex items-center gap-1" onClick={() => handleSort("comment")}>
                    Comment <SortIcon field="comment" />
                  </button>
                </th>
              </tr>
            </thead>
            <tbody>
              {filteredItems.map((item) => (
                <ContextMenu key={item.name}>
                  <ContextMenuTrigger asChild>
                    <tr
                      className="cursor-pointer border-b border-border/20 transition-colors hover:bg-white/5"
                      onClick={() => handleOpenTable(item)}
                    >
                      <td className="whitespace-nowrap px-3 py-2">
                        <div className="flex items-center gap-2">
                          {item.table_type === "table" ? (
                            <Table2 className="h-3.5 w-3.5 shrink-0 text-blue-400" />
                          ) : (
                            <Eye className="h-3.5 w-3.5 shrink-0 text-purple-400" />
                          )}
                          <button
                            className="rounded font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenTable(item);
                            }}
                          >
                            {item.name}
                          </button>
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right text-muted-foreground">
                        {item.row_count != null ? formatNumber(item.row_count) : "—"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right text-muted-foreground">
                        {item.data_length != null ? formatBytes(item.data_length) : "—"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                        {item.engine ?? "—"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                        {item.created_at ? formatDate(item.created_at) : "—"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                        {item.updated_at ? formatDate(item.updated_at) : "—"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                        {item.collation ?? "—"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-muted-foreground max-w-[200px] truncate">
                        {item.comment || "—"}
                      </td>
                    </tr>
                  </ContextMenuTrigger>
                  <ContextMenuContent>
                    <ContextMenuItem onClick={() => handleOpenTable(item)}>
                      <Table2 className="mr-2 h-3.5 w-3.5" />
                      Open data
                    </ContextMenuItem>
                    <ContextMenuItem onClick={() => handleOpenStructure(item.name)}>
                      <Columns3 className="mr-2 h-3.5 w-3.5" />
                      View structure
                    </ContextMenuItem>
                    {item.table_type === "table" && (
                      <>
                        <ContextMenuItem
                          disabled={!connected}
                          onClick={() => void confirmTruncateTable(target(item))}
                          className="text-orange-400 focus:text-orange-400"
                        >
                          <Eraser className="mr-2 h-3.5 w-3.5" />
                          Delete all rows...
                        </ContextMenuItem>
                        <ContextMenuItem
                          disabled={!connected}
                          onClick={() => void confirmDropTable(target(item))}
                          className="text-red-400 focus:text-red-400"
                        >
                          <Trash2 className="mr-2 h-3.5 w-3.5" />
                          Drop table...
                        </ContextMenuItem>
                      </>
                    )}
                  </ContextMenuContent>
                </ContextMenu>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Create Table Wizard */}
      {showCreateTable && (
        <CreateTableWizard
          poolId={poolId}
          engine={engine}
          database={db}
          onClose={() => setShowCreateTable(false)}
          onCreated={() => {
            setShowCreateTable(false);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function formatNumber(n: number): string {
  return n.toLocaleString();
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  const val = bytes / Math.pow(1024, i);
  return `${val.toFixed(i > 0 ? 1 : 0)} ${units[i]}`;
}

function formatDate(dateStr: string): string {
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    return d.toLocaleDateString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return dateStr;
  }
}

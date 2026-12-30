import { useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Eye, Plus, Search, Table2 } from "lucide-react";
import { CreateTableWizard } from "@/components/database/schema/CreateTableWizard";
import { tableMenu } from "@/components/database/tableMenu";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { SearchField } from "@/components/ui/field";
import { RefreshIcon } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { Tip } from "@/components/ui/tooltip";
import { EmptyState } from "@/components/ui/view-state";
import { refreshTables, useTableList, type TableInfo } from "@/hooks/useDbSchema";
import { errorText } from "@/lib/errors";
import { useDbStore, type DbEngine } from "@/stores/dbStore";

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

  const tryAgain = connected && (
    <Button size="sm" variant="outline" onClick={refresh}>
      Try again
    </Button>
  );

  const tableCount = tables.filter((t) => t.table_type === "table").length;
  const viewCount = tables.filter((t) => t.table_type === "view").length;

  const SortIcon = ({ field }: { field: SortField }) => {
    if (sortField !== field) return <ArrowUpDown className="size-3 opacity-30" />;
    return sortDir === "asc" ? <ArrowUp className="size-3 text-primary" /> : <ArrowDown className="size-3 text-primary" />;
  };

  return (
    <div className="surface-card flex h-full flex-col overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center gap-2.5 px-5 pt-4 pb-3">
        <h2 className="max-w-60 truncate font-display text-[17px] font-semibold">{db ?? "Tables"}</h2>
        <Segmented
          label="Show"
          value={activeFilter}
          onChange={setActiveFilter}
          options={[
            { value: "tables", label: <>Tables <Count n={tableCount} /></> },
            { value: "views", label: <>Views <Count n={viewCount} /></> },
          ]}
          className="bg-well shadow-none"
        />
        <SearchField
          value={search}
          onChange={setSearch}
          label="Filter objects"
          placeholder={`Find a ${activeFilter === "tables" ? "table" : "view"}`}
          className="max-w-xs min-w-40 flex-1 [&_input]:h-8 [&_input]:border-transparent [&_input]:bg-well [&_input]:text-[13px]"
        />
        <div className="ml-auto flex items-center gap-1">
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
          {activeFilter === "tables" && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setShowCreateTable(true)}
              disabled={!connected || !db}
            >
              <Plus />
              Create table
            </Button>
          )}
        </div>
      </div>

      <NoticeSlot className="mx-5 mb-2">
        {error && items && connected && !loading ? (
          <Notice tone="warning" title="This list may be old" action={tryAgain}>
            Couldn't refresh it. {errorText(error)}
          </Notice>
        ) : null}
      </NoticeSlot>

      {/* Table content */}
      <div className="min-h-0 flex-1 overflow-auto px-2 pb-24">
        {items === null ? (
          error && !loading ? (
            <Notice title="Couldn't load tables" className="mx-3" action={tryAgain}>
              {errorText(error)}
            </Notice>
          ) : (
            connected && db && (
              <div role="status" aria-label="Loading tables" className="space-y-[26px] px-3 py-4">
                {[38, 24, 32, 46, 28, 35].map((width) => (
                  <Skeleton key={width} className="h-3 rounded-full" style={{ width: `${width}%` }} />
                ))}
              </div>
            )
          )
        ) : filteredItems.length === 0 ? (
          <EmptyState
            icon={search ? Search : activeFilter === "tables" ? Table2 : Eye}
            title={search ? `No ${activeFilter} match “${search}”` : `No ${activeFilter} in ${db}`}
            description={!search && activeFilter === "tables" ? "Create one, or import a file." : undefined}
            action={
              search ? (
                <Button variant="secondary" size="sm" onClick={() => setSearch("")}>
                  Clear search
                </Button>
              ) : (
                activeFilter === "tables" &&
                connected && (
                  <Button variant="secondary" size="sm" onClick={() => setShowCreateTable(true)}>
                    <Plus />
                    Create table
                  </Button>
                )
              )
            }
          />
        ) : (
          <table className="w-full text-[13px]">
            <thead className="sticky top-0 z-10 bg-card text-xs shadow-[inset_0_-1px_0_var(--color-border)]">
              <tr>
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
                    Size <SortIcon field="data_length" />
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
                      className="h-10 cursor-pointer transition-colors hover:bg-well"
                      onClick={() => handleOpenTable(item)}
                    >
                      <td className="whitespace-nowrap px-3 py-2">
                        <div className="flex items-center gap-2">
                          {item.table_type === "table" ? (
                            <Table2 className="size-3.5 shrink-0 text-muted-foreground" />
                          ) : (
                            <Eye className="size-3.5 shrink-0 text-muted-foreground" />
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
                        {item.row_count != null ? formatNumber(item.row_count) : "–"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right text-muted-foreground">
                        {item.data_length != null ? formatBytes(item.data_length) : "–"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                        {item.engine ?? "–"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                        {item.created_at ? formatDate(item.created_at) : "–"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                        {item.updated_at ? formatDate(item.updated_at) : "–"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                        {item.collation ?? "–"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-muted-foreground max-w-[200px] truncate">
                        {item.comment || "–"}
                      </td>
                    </tr>
                  </ContextMenuTrigger>
                  <ContextMenuContent menu={() => tableMenu(poolId, db ?? "", item)} />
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

function Count({ n }: { n: number }) {
  return <span className="text-[11px] font-normal text-muted-foreground tabular-nums">{n}</span>;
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

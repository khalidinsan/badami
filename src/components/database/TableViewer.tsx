import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Ban,
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  Copy,
  Filter,
  Lock,
  Plus,
  RefreshCw,
  Save,
  Table2,
  Trash2,
  Type,
  Undo2,
} from "lucide-react";
import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import { useTabKeydown } from "@/components/layout/TabActive";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import type { ColumnInfo } from "@/hooks/useDbSchema";
import { useTableChanged, useTableData, type RowsQuery } from "@/hooks/useTableData";
import { useTableStructure } from "@/hooks/useTableStructure";
import { confirmAction } from "@/lib/confirm";
import {
  applyTableChanges,
  type ColumnValue,
  type DbValue,
  type TableChangeError,
} from "@/lib/dbApi";
import { quoteIdentifier } from "@/lib/ddlGenerator";
import { errorText, toastError } from "@/lib/errors";
import {
  applyEditsToPage,
  buildChanges,
  isBinaryType,
  isTextType,
  parseCellText,
  rowId,
  rowKey,
  rowToSql,
  setCell,
  type NewRow,
  type RowEdits,
} from "@/lib/tableEdits";
import { cn } from "@/lib/utils";
import { useDbStore, type DbEngine } from "@/stores/dbStore";
import { copyText } from "./copyText";
import { FILTER_LABELS, FilterBar, filterNeedsValue } from "./table/FilterBar";
import { GridRow, type GridActions } from "./table/GridRow";
import type { AfterEdit } from "./table/CellEditor";

interface TableViewerProps {
  poolId: string;
  tableName: string;
  database?: string;
  engine?: DbEngine;
  /** False while another tab of the database page is shown. The viewer stays mounted. */
  isActive: boolean;
  onDirtyChange: (dirty: boolean) => void;
}

/** A line in the grid: a stored row, or a new one when `row` is null */
interface GridLine {
  id: string | null;
  key: ColumnValue[] | null;
  row: DbValue[] | null;
  values?: Record<string, DbValue>;
}

interface Failure {
  title: string;
  message: string;
  /** The row that caused it, when known */
  rowId: string | null;
}

const NO_EDITS: RowEdits = new Map();

/** What a column gets when a new row leaves it out */
function columnHint(column: ColumnInfo): string {
  // MySQL's DEFAULT_GENERATED only means that the default is an expression
  const automatic = /auto_increment|^identity$|^generated$|(virtual|stored) generated/i;
  if (automatic.test(column.extra ?? "")) return "auto";
  if (column.default_value !== null) return "default";
  return column.is_nullable ? "NULL" : "required";
}

function omit<T>(values: Record<string, T>, name: string): Record<string, T> {
  const { [name]: _, ...rest } = values;
  return rest;
}

export function TableViewer({
  poolId,
  tableName,
  database,
  engine,
  isActive,
  onDirtyChange,
}: TableViewerProps) {
  const schema = database ?? null;
  const [query, setQuery] = useState<RowsQuery>({
    filter: null,
    sort: null,
    page: 1,
    pageSize: 100,
  });
  const { page, setPage, loading, error, reload, cancel } = useTableData(
    poolId,
    schema,
    tableName,
    query,
  );
  const { structure, reload: reloadStructure } = useTableStructure(poolId, schema, tableName);

  const [edits, setEdits] = useState<RowEdits>(NO_EDITS);
  const [newRows, setNewRows] = useState<NewRow[]>([]);
  const [selected, setSelected] = useState<ReadonlyMap<string, ColumnValue[]>>(new Map());
  const [editing, setEditing] = useState<{ id: string; column: string } | null>(null);
  /** The open editor holds text that was typed and not committed */
  const [typed, setTyped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [menu, setMenu] = useState<{ line: GridLine; column: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const refresh = () => {
    void reload();
    void reloadStructure();
  };
  useTableChanged(poolId, schema, tableName, refresh);

  const columns = page?.columns ?? [];
  const readOnly = page !== null && page.primary_key.length === 0;

  const lines = useMemo<GridLine[]>(() => {
    const stored = (page?.rows ?? []).map((row): GridLine => {
      const key = rowKey(page!, row);
      return { id: key && rowId(key), key, row };
    });
    return [...stored, ...newRows.map(({ id, values }) => ({ id, key: null, row: null, values }))];
  }, [page, newRows]);

  const hints = useMemo(() => {
    if (!structure) return undefined;
    return page?.columns.map(({ name }) => {
      const column = structure.columns.find((c) => c.name === name);
      return column ? columnHint(column) : "";
    });
  }, [page, structure]);

  // The ticked rows may not be on the page that just arrived
  useEffect(() => setSelected(new Map()), [page]);
  useEffect(() => {
    if (editing && !lines.some((line) => line.id === editing.id)) {
      setEditing(null);
      setTyped(false);
    }
  }, [lines, editing]);

  // Deleting rows, here or elsewhere, can leave the current page past the end
  useEffect(() => {
    if (loading || !page || page.rows.length > 0 || query.page === 1) return;
    const last = Math.max(1, Math.ceil((page.total_rows ?? 0) / query.pageSize));
    setQuery((q) => (q.page > last ? { ...q, page: last } : q));
  }, [loading, page, query]);

  const dirty =
    edits.size > 0 || typed || newRows.some((row) => Object.keys(row.values).length > 0);
  const reportDirty = useRef(onDirtyChange);
  reportDirty.current = onDirtyChange;
  useEffect(() => reportDirty.current(dirty), [dirty]);

  useTabKeydown((e) => {
    if (!isActive || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.key !== "d") return;
    e.preventDefault();
    useDbStore.getState().openTab({
      id: uuidv4(),
      type: "structure",
      title: `Structure: ${tableName}`,
      connectionId: poolId,
      tableName,
      database,
    });
  });

  // ── Editing ─────────────────────────────────────────────────────

  const focusCell = (line: number, column: number) => {
    requestAnimationFrame(() => {
      scrollRef.current
        ?.querySelector<HTMLElement>(`td[data-row="${line}"][data-column="${column}"]`)
        ?.focus();
    });
  };

  const startEdit = (id: string, column: string) => {
    setTyped(false);
    setEditing({ id, column });
  };

  const setValue = (line: GridLine, index: number, value: DbValue) => {
    const { name } = columns[index];
    setFailure(null);
    if (line.key && line.row) {
      const { key, row } = line;
      setEdits((current) => setCell(current, key, name, value, row[index]));
    } else {
      setNewRows((rows) =>
        rows.map((r) => (r.id === line.id ? { ...r, values: { ...r.values, [name]: value } } : r)),
      );
    }
  };

  /** Back to the stored value, or for a new row to the default */
  const resetValue = (line: GridLine, index: number) => {
    if (line.row) return setValue(line, index, line.row[index]);
    setFailure(null);
    setNewRows((rows) =>
      rows.map((r) =>
        r.id === line.id ? { ...r, values: omit(r.values, columns[index].name) } : r,
      ),
    );
  };

  const commitEdit = (id: string, column: string, text: string | null, after: AfterEdit) => {
    const lineIndex = lines.findIndex((line) => line.id === id);
    const columnIndex = columns.findIndex((c) => c.name === column);
    setTyped(false);
    setEditing((current) =>
      current?.id === id && current.column === column ? null : current,
    );
    if (lineIndex < 0 || columnIndex < 0) return;

    if (text !== null) {
      const line = lines[lineIndex];
      const value = parseCellText(text, columns[columnIndex].type_name);
      if (!line.row && text === "" && value === null) resetValue(line, columnIndex);
      else setValue(line, columnIndex, value);
    }
    if (after === "blur") return;

    if (after !== "stay") {
      const step = after === "next" ? 1 : -1;
      const count = columns.length;
      let cell = lineIndex * count + columnIndex + step;
      for (; cell >= 0 && cell < lines.length * count; cell += step) {
        const target = lines[Math.floor(cell / count)];
        const { name, type_name } = columns[cell % count];
        if (target.id !== null && !isBinaryType(type_name)) return startEdit(target.id, name);
      }
    }
    focusCell(lineIndex, columnIndex);
  };

  const handlers: GridActions = {
    select: (id, on) =>
      setSelected((current) => {
        const next = new Map(current);
        const key = lines.find((line) => line.id === id)?.key;
        if (on && key) next.set(id, key);
        else next.delete(id);
        return next;
      }),
    startEdit,
    touch: () => setTyped(true),
    commit: commitEdit,
    cancel: () => {
      if (editing) {
        focusCell(
          lines.findIndex((line) => line.id === editing.id),
          columns.findIndex((c) => c.name === editing.column),
        );
      }
      setTyped(false);
      setEditing(null);
    },
    removeNewRow: (id) => {
      setFailure(null);
      setNewRows((rows) => rows.filter((row) => row.id !== id));
    },
  };
  // One stable object, so that typing does not render every row again
  const latest = useRef(handlers);
  latest.current = handlers;
  const actions = useMemo<GridActions>(
    () => ({
      select: (...args) => latest.current.select(...args),
      startEdit: (...args) => latest.current.startEdit(...args),
      touch: () => latest.current.touch(),
      commit: (...args) => latest.current.commit(...args),
      cancel: () => latest.current.cancel(),
      removeNewRow: (...args) => latest.current.removeNewRow(...args),
    }),
    [],
  );

  const addRow = (values: Record<string, DbValue> = {}) => {
    const id = uuidv4();
    setNewRows((rows) => [...rows, { id, values }]);
    // The editor takes focus, which scrolls the new row into view
    const editable = columns.filter((c) => !isBinaryType(c.type_name));
    const first =
      editable.find((c) => hints?.[columns.indexOf(c)] !== "auto" && !(c.name in values)) ??
      editable[0];
    if (first) startEdit(id, first.name);
  };

  const cloneRow = (row: DbValue[], changes: Record<string, DbValue> = {}) => {
    const values: Record<string, DbValue> = {};
    let skippedBinary = false;
    columns.forEach(({ name, type_name }, i) => {
      if (page?.primary_key.includes(name) || hints?.[i] === "auto") return;
      if (isBinaryType(type_name)) skippedBinary ||= row[i] !== null;
      else values[name] = name in changes ? changes[name] : row[i];
    });
    addRow(values);
    if (skippedBinary) toast.info("Binary values were left out of the copy");
  };

  // ── Saving ──────────────────────────────────────────────────────

  const applyPending = async () => {
    setBusy(true);
    setEditing(null);
    setFailure(null);
    try {
      await applyTableChanges({
        poolId,
        database: schema,
        table: tableName,
        changes: buildChanges(edits, newRows),
      });
      // Maybe another page by now. Edits are matched by primary key.
      setPage((shown) => shown && applyEditsToPage(shown, edits));
      setEdits(NO_EDITS);
      setNewRows([]);
      toast.success(`Changes saved to ${tableName}`);
      void reload();
    } catch (err) {
      const { message, kind, index } =
        typeof err === "object" && err !== null && "kind" in err
          ? (err as TableChangeError)
          : { message: errorText(err), kind: null, index: null };
      setFailure({
        title: kind
          ? "Nothing was saved, because one change failed"
          : "Couldn't save your changes",
        message,
        rowId:
          index === null
            ? null
            : kind === "update"
              ? ([...edits.keys()][index] ?? null)
              : kind === "insert"
                ? (newRows[index]?.id ?? null)
                : null,
      });
    } finally {
      setBusy(false);
    }
  };

  const discardPending = async () => {
    if (
      dirty &&
      !(await confirmAction({
        title: "Discard your changes?",
        description: `The changes to ${tableName} that you haven't applied will be lost.`,
        confirmLabel: "Discard changes",
        destructive: true,
      }))
    ) {
      return;
    }
    setEdits(NO_EDITS);
    setNewRows([]);
    setFailure(null);
  };

  const deleteRows = async (rows: ReadonlyMap<string, ColumnValue[]>) => {
    const count = rows.size === 1 ? "1 row" : `${rows.size} rows`;
    const confirmed = await confirmAction({
      title: `Delete ${count}?`,
      description: `${count} will be deleted from ${database ? `${database}.` : ""}${tableName}. This can't be undone.`,
      confirmLabel: `Delete ${count}`,
      destructive: true,
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      await applyTableChanges({
        poolId,
        database: schema,
        table: tableName,
        changes: { updates: [], inserts: [], deletes: [...rows.values()] },
      });
      setEdits((current) => new Map([...current].filter(([id]) => !rows.has(id))));
      setSelected(new Map());
      toast.success(`${count} deleted`);
      void reload();
    } catch (err) {
      const message =
        typeof err === "object" && err !== null && "message" in err ? err.message : err;
      toastError(`Couldn't delete ${count}`, message);
    } finally {
      setBusy(false);
    }
  };

  // ── Row menu ────────────────────────────────────────────────────

  const copySql = (kind: "insert" | "update" | "delete", line: GridLine) => {
    if (!line.row) return;
    // The text form of a binary value is not valid SQL
    const kept = columns.flatMap((c, i) => (isBinaryType(c.type_name) ? [] : [i]));
    const name = quoteIdentifier(tableName, engine);
    const sql = rowToSql(kind, {
      table:
        database && engine !== "sqlite" ? `${quoteIdentifier(database, engine)}.${name}` : name,
      columns: kept.map((i) => columns[i]),
      row: kept.map((i) => line.row![i]),
      key: line.key ?? [],
      engine,
    });
    const partial = kind !== "delete" && kept.length < columns.length;
    void copyText(
      sql,
      `${kind.toUpperCase()} copied${partial ? " without the binary columns" : ""}`,
    );
  };

  const setSort = (column: string) =>
    setQuery((q) => ({
      ...q,
      page: 1,
      sort: { column, descending: q.sort?.column === column && !q.sort.descending },
    }));

  const clearFilter = () => {
    setQuery((q) => ({ ...q, filter: null, page: 1 }));
    setFilterOpen(false);
  };

  // ── Render ──────────────────────────────────────────────────────

  const { filter, sort } = query;
  const storedIds = lines.filter((line) => line.row && line.id !== null);
  const pendingCount = edits.size + newRows.length;
  const hiddenEdits =
    edits.size - storedIds.reduce((n, line) => n + (edits.has(line.id!) ? 1 : 0), 0);
  const totalRows = page?.total_rows ?? null;
  const totalPages = totalRows === null ? null : Math.max(1, Math.ceil(totalRows / query.pageSize));
  const hasNextPage =
    totalPages === null ? page?.rows.length === query.pageSize : query.page < totalPages;
  const selectable = !readOnly || newRows.length > 0;
  const allSelected = storedIds.length > 0 && selected.size === storedIds.length;
  const menuColumn = menu ? columns[menu.column] : undefined;
  const menuValues = menu?.line.row ? edits.get(menu.line.id ?? "")?.values : menu?.line.values;
  const menuEditable =
    !!menu && menu.line.id !== null && !!menuColumn && !isBinaryType(menuColumn.type_name) && !busy;

  return (
    <div className="flex h-full flex-col">
      {/* Toolbar */}
      <div className="flex items-center gap-2 border-b border-border px-3 py-1.5">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              aria-label="Filter"
              aria-expanded={filterOpen}
              disabled={columns.length === 0}
              onClick={() => setFilterOpen(!filterOpen)}
            >
              <Filter className={cn("h-3.5 w-3.5", filter && "text-primary")} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Filter</TooltipContent>
        </Tooltip>
        {filter && !filterOpen && (
          <button
            className="max-w-64 truncate rounded bg-primary/10 px-2 py-1 text-[11px] text-primary transition-colors hover:bg-primary/15"
            onClick={() => setFilterOpen(true)}
          >
            {filter.column} {FILTER_LABELS[filter.operator].toLowerCase()}
            {filterNeedsValue(filter.operator) && ` "${filter.value}"`}
          </button>
        )}

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              aria-label="Refresh"
              onClick={refresh}
              disabled={loading || busy}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Refresh</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              aria-label="Add row"
              onClick={() => addRow()}
              disabled={!page || busy}
            >
              <Plus className="h-3.5 w-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Add row</TooltipContent>
        </Tooltip>

        {selected.size > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs text-destructive hover:text-destructive"
            onClick={() => void deleteRows(selected)}
            disabled={busy}
          >
            <Trash2 className="mr-1 h-3 w-3" />
            Delete ({selected.size})
          </Button>
        )}

        {readOnly && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Badge variant="secondary" tabIndex={0} className="gap-1 text-[10px] font-normal">
                <Lock className="h-3 w-3" />
                No primary key: read-only
              </Badge>
            </TooltipTrigger>
            <TooltipContent className="max-w-64">
              Rows of this table can't be told apart, so they can't be edited or deleted here. You
              can still add rows.
            </TooltipContent>
          </Tooltip>
        )}

        {pendingCount > 0 && (
          <>
            <div className="mx-1 h-4 w-px bg-border" />
            <Button
              size="sm"
              className="h-7 text-xs"
              onClick={() => void applyPending()}
              disabled={busy}
            >
              <Save className="mr-1 h-3 w-3" />
              {busy ? "Applying..." : `Apply (${pendingCount})`}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="h-7 text-xs"
              onClick={() => void discardPending()}
              disabled={busy}
            >
              <Undo2 className="mr-1 h-3 w-3" />
              Discard
            </Button>
            {hiddenEdits > 0 && (
              <span className="text-[11px] text-muted-foreground">
                {hiddenEdits} not on this page
              </span>
            )}
          </>
        )}

        {loading && (
          <Button
            size="sm"
            variant="ghost"
            className="view-state-delayed h-7 text-xs"
            onClick={cancel}
          >
            Stop loading
          </Button>
        )}

        <div className="flex-1" />

        {page && (
          <span className="whitespace-nowrap text-[11px] text-muted-foreground">
            {totalRows !== null &&
              `${totalRows.toLocaleString()} row${totalRows === 1 ? "" : "s"}${filter ? " match" : ""} · `}
            {page.duration_ms} ms
          </span>
        )}

        <div className="flex items-center gap-1">
          <Select
            value={String(query.pageSize)}
            onValueChange={(v) => setQuery((q) => ({ ...q, pageSize: Number(v), page: 1 }))}
          >
            <SelectTrigger aria-label="Rows per page" className="h-7 w-[80px] text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[50, 100, 500, 1000].map((size) => (
                <SelectItem key={size} value={String(size)}>
                  {size}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            aria-label="Previous page"
            disabled={query.page <= 1}
            onClick={() => setQuery((q) => ({ ...q, page: q.page - 1 }))}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </Button>
          <span className="text-xs text-muted-foreground">
            {query.page}
            {totalPages !== null && `/${totalPages}`}
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            aria-label="Next page"
            disabled={!hasNextPage}
            onClick={() => setQuery((q) => ({ ...q, page: q.page + 1 }))}
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {filterOpen && (
        <FilterBar
          applied={filter}
          columns={columns.map((c) => c.name)}
          onApply={(next) => setQuery((q) => ({ ...q, filter: next, page: 1 }))}
          onClear={clearFilter}
        />
      )}

      {failure && (
        <div
          role="alert"
          className="flex items-start gap-3 border-b border-border bg-destructive/10 px-3 py-2 text-xs"
        >
          <div className="min-w-0 flex-1">
            <p className="font-medium text-destructive">{failure.title}</p>
            <p className="mt-0.5 break-words text-muted-foreground">{failure.message}</p>
          </div>
          <Button
            size="sm"
            variant="ghost"
            className="h-6 text-xs"
            onClick={() => setFailure(null)}
          >
            Dismiss
          </Button>
        </div>
      )}
      {page && error && (
        <div
          role="alert"
          className="flex items-center gap-3 border-b border-border bg-destructive/10 px-3 py-2 text-xs"
        >
          <p className="min-w-0 flex-1 break-words text-muted-foreground">
            <span className="font-medium text-destructive">
              Couldn't load rows. These are the earlier ones.
            </span>{" "}
            {error}
          </p>
          <Button size="sm" variant="outline" className="h-6 text-xs" onClick={refresh}>
            Retry
          </Button>
        </div>
      )}

      {!page ? (
        error ? (
          <ErrorState title={`Couldn't load ${tableName}`} error={error} onRetry={refresh} />
        ) : (
          <LoadingState label="Loading rows..." />
        )
      ) : (
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div
              ref={scrollRef}
              aria-busy={loading}
              className={cn(
                "flex-1 overflow-auto transition-opacity duration-200",
                loading && "opacity-60 delay-200",
              )}
              onContextMenu={(e) => {
                const cell = (e.target as HTMLElement).closest<HTMLElement>("td[data-row]");
                const line = cell && lines[Number(cell.dataset.row)];
                if (!line) return e.preventDefault();
                setMenu({ line, column: Number(cell.dataset.column) });
              }}
              onKeyDown={(e) => {
                const cell = e.target as HTMLElement;
                if (!cell.matches("td[data-row]")) return;
                const line = Number(cell.dataset.row);
                const column = Number(cell.dataset.column);
                const move = {
                  ArrowUp: [-1, 0],
                  ArrowDown: [1, 0],
                  ArrowLeft: [0, -1],
                  ArrowRight: [0, 1],
                }[e.key];
                if (move) {
                  e.preventDefault();
                  focusCell(line + move[0], column + move[1]);
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  const id = lines[line].id;
                  if (id !== null && !busy && !isBinaryType(columns[column].type_name)) {
                    startEdit(id, columns[column].name);
                  }
                }
              }}
            >
              <table className="w-full border-collapse text-xs">
                <thead className="sticky top-0 z-30 bg-background">
                  <tr>
                    {selectable && (
                      <th className="w-8 border-b-2 border-r border-b-black/15 border-r-border bg-muted/60 px-2 py-1.5 text-center dark:border-b-white/20">
                        <input
                          type="checkbox"
                          aria-label="Select all rows on this page"
                          className="h-3 w-3 align-middle"
                          disabled={storedIds.length === 0 || busy}
                          checked={allSelected}
                          onChange={() =>
                            setSelected(
                              new Map(
                                allSelected ? [] : storedIds.map((line) => [line.id!, line.key!]),
                              ),
                            )
                          }
                        />
                      </th>
                    )}
                    {columns.map(({ name, type_name }) => (
                      <th
                        key={name}
                        aria-sort={
                          sort?.column === name
                            ? sort.descending
                              ? "descending"
                              : "ascending"
                            : undefined
                        }
                        className={cn(
                          "border-b-2 border-r border-r-border p-0",
                          editing?.column === name
                            ? "border-b-primary bg-primary/10 text-primary"
                            : "border-b-black/15 bg-muted/60 text-muted-foreground dark:border-b-white/20",
                        )}
                      >
                        <button
                          title={type_name}
                          className="flex w-full items-center gap-1 whitespace-nowrap px-3 py-1.5 text-left text-[10px] font-semibold uppercase tracking-wider transition-colors hover:bg-muted/80"
                          onClick={() => setSort(name)}
                        >
                          {name}
                          {page.primary_key.includes(name) && (
                            <Badge className="h-3.5 bg-yellow-500/15 px-1 text-[9px] text-yellow-600">
                              PK
                            </Badge>
                          )}
                          {sort?.column !== name ? (
                            <ArrowUpDown className="h-3 w-3 opacity-20" />
                          ) : sort.descending ? (
                            <ArrowDown className="h-3 w-3 text-primary" />
                          ) : (
                            <ArrowUp className="h-3 w-3 text-primary" />
                          )}
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line, i) => (
                    <GridRow
                      key={line.id ?? `row-${i}`}
                      index={i}
                      id={line.id}
                      columns={columns}
                      row={line.row}
                      values={line.row ? edits.get(line.id ?? "")?.values : line.values}
                      hints={line.row ? undefined : hints}
                      selectable={selectable}
                      selected={line.id !== null && selected.has(line.id)}
                      editingColumn={
                        editing !== null && editing.id === line.id ? editing.column : null
                      }
                      busy={busy}
                      error={
                        failure !== null && failure.rowId !== null && failure.rowId === line.id
                          ? failure.message
                          : undefined
                      }
                      actions={actions}
                    />
                  ))}
                </tbody>
              </table>

              {lines.length === 0 &&
                (filter ? (
                  <EmptyState
                    icon={Filter}
                    title="No rows match the filter"
                    action={
                      <Button size="sm" variant="outline" onClick={clearFilter}>
                        Clear filter
                      </Button>
                    }
                  />
                ) : (
                  <EmptyState
                    icon={Table2}
                    title="This table is empty"
                    action={
                      <Button size="sm" variant="outline" onClick={() => addRow()} disabled={busy}>
                        Add row
                      </Button>
                    }
                  />
                ))}
            </div>
          </ContextMenuTrigger>

          {menu && menuColumn && (
            <ContextMenuContent
              onCloseAutoFocus={(e) => {
                // "Clone row" opens an editor, which has to keep the focus
                if (editing) e.preventDefault();
              }}
            >
              {menu.line.row && (
                <>
                  <ContextMenuItem
                    onSelect={() =>
                      void copyText(String(menu.line.row![menu.column] ?? "NULL"), "Cell copied")
                    }
                  >
                    <Copy /> Copy cell
                  </ContextMenuItem>
                  <ContextMenuItem
                    onSelect={() =>
                      void copyText(
                        menu.line.row!.map((v) => String(v ?? "NULL")).join("\t"),
                        "Row copied",
                      )
                    }
                  >
                    <Copy /> Copy row
                  </ContextMenuItem>
                  <ContextMenuItem onSelect={() => copySql("insert", menu.line)}>
                    <ClipboardCopy /> Copy as INSERT
                  </ContextMenuItem>
                  <ContextMenuItem
                    disabled={!menu.line.key}
                    onSelect={() => copySql("update", menu.line)}
                  >
                    <ClipboardCopy /> Copy as UPDATE
                  </ContextMenuItem>
                  <ContextMenuItem
                    disabled={!menu.line.key}
                    onSelect={() => copySql("delete", menu.line)}
                  >
                    <ClipboardCopy /> Copy as DELETE
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                </>
              )}
              <ContextMenuItem
                disabled={!menuEditable}
                onSelect={() => setValue(menu.line, menu.column, null)}
              >
                <Ban /> Set NULL
              </ContextMenuItem>
              {isTextType(menuColumn.type_name) && (
                <ContextMenuItem
                  disabled={!menuEditable}
                  onSelect={() => setValue(menu.line, menu.column, "")}
                >
                  <Type /> Set empty text
                </ContextMenuItem>
              )}
              {menuValues && menuColumn.name in menuValues && (
                <ContextMenuItem
                  disabled={!menuEditable}
                  onSelect={() => resetValue(menu.line, menu.column)}
                >
                  <Undo2 /> {menu.line.row ? "Undo change" : "Leave out"}
                </ContextMenuItem>
              )}
              <ContextMenuSeparator />
              {menu.line.row ? (
                <>
                  <ContextMenuItem
                    disabled={busy}
                    // The open menu would take the focus back from the new row's editor
                    onSelect={() => setTimeout(() => cloneRow(menu.line.row!, menuValues))}
                  >
                    <Plus /> Clone row
                  </ContextMenuItem>
                  <ContextMenuItem
                    variant="destructive"
                    disabled={!menu.line.key || busy}
                    onSelect={() =>
                      void deleteRows(new Map([[menu.line.id!, menu.line.key!]]))
                    }
                  >
                    <Trash2 /> Delete row...
                  </ContextMenuItem>
                </>
              ) : (
                <ContextMenuItem
                  variant="destructive"
                  disabled={busy}
                  onSelect={() => actions.removeNewRow(menu.line.id!)}
                >
                  <Trash2 /> Remove new row
                </ContextMenuItem>
              )}
            </ContextMenuContent>
          )}
        </ContextMenu>
      )}
    </div>
  );
}

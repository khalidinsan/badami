import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Ban,
  CircleMinus,
  CodeXml,
  Copy,
  CopyPlus,
  Filter,
  Lock,
  Pencil,
  Plus,
  Rows3,
  SquarePlus,
  Table2,
  Trash2,
  Type,
  Undo2,
  X,
} from "lucide-react";
import { v4 as uuidv4 } from "uuid";
import { useTabActive, useTabKeydown } from "@/components/layout/TabActive";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import type { MenuDef } from "@/components/ui/menu";
import { RefreshIcon } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Plate } from "@/components/ui/plate";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tip, Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { EmptyState } from "@/components/ui/view-state";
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
import { errorText } from "@/lib/errors";
import {
  applyEditsToPage,
  buildChanges,
  isBinaryType,
  isNumberType,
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
import { useActivityStore } from "@/stores/activityStore";
import { useAppTabStore } from "@/stores/appTabStore";
import { useDbStore, type DbEngine } from "@/stores/dbStore";
import { copyText } from "./copyText";
import type { AfterEdit } from "./table/CellEditor";
import { FILTER_LABELS, FilterForm, filterNeedsValue } from "./table/FilterForm";
import { GridFooter } from "./table/GridFooter";
import { GridRow, type GridActions, type GridColumn } from "./table/GridRow";
import { GridSkeleton } from "./table/GridSkeleton";
import { PendingBar } from "./table/PendingBar";
import { ReviewChangesDialog } from "./table/ReviewChangesDialog";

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
  /** That row in words */
  row?: string;
}

/** In and out of the header, such as the chip of the filter */
const CHIP_MOTION = {
  initial: { opacity: 0, scale: 0.9 },
  animate: { opacity: 1, scale: 1 },
  exit: { opacity: 0, scale: 0.9 },
  transition: { duration: 0.16, ease: "easeOut" },
} as const;

const NO_EDITS: RowEdits = new Map();
/** How long the bar says that something worked */
const DONE_SHOWN_MS = 1800;

const plural = (n: number, word: string) =>
  `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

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
  /** What is being written to the table right now */
  const [work, setWork] = useState<string | null>(null);
  const busy = work !== null;
  /** What just worked, for a moment */
  const [done, setDone] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [menu, setMenu] = useState<{ line: GridLine; index: number; column: number } | null>(null);
  /** Something to know about what was just done */
  const [note, setNote] = useState<string | null>(null);
  /** Deleted, and fading until the page without them is there */
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  const scrollRef = useRef<HTMLDivElement>(null);

  const refresh = () => {
    void reload();
    void reloadStructure();
  };
  useTableChanged(poolId, schema, tableName, refresh);

  const columns = useMemo<GridColumn[]>(
    () =>
      (page?.columns ?? []).map(({ name, type_name }) => ({
        name,
        type_name,
        binary: isBinaryType(type_name),
        numeric: isNumberType(type_name),
        primary: page!.primary_key.includes(name),
      })),
    [page],
  );
  // Of the rows on screen, which stay while the next page loads
  const firstRow = useMemo(() => (query.page - 1) * query.pageSize + 1, [page]);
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
  useEffect(() => {
    setSelected(new Map());
    setLeaving(new Set());
  }, [page]);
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
    setNote(skippedBinary ? "Binary values were left out of the copy" : null);
  };

  // ── Saving ──────────────────────────────────────────────────────

  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(null), DONE_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [done]);

  // The bar in the card says how it went. The Island does when nobody sees the card.
  const { tabId } = useTabActive();
  const activityId = `db:${poolId}:${JSON.stringify([schema, tableName])}`;
  const visible = useRef(isActive);
  visible.current = isActive;
  useEffect(() => {
    if (isActive) useActivityStore.getState().dismissActivity(activityId);
  }, [isActive, activityId]);
  useEffect(() => () => useActivityStore.getState().dismissActivity(activityId), [activityId]);

  const succeed = (title: string) => {
    setDone(title);
    if (!visible.current) {
      useActivityStore.getState().finishActivity(activityId, { title, detail: tableName });
    }
  };
  const fail = (next: Failure) => {
    setFailure(next);
    if (visible.current) return;
    const show = () => {
      if (tabId) useAppTabStore.getState().setActiveTab(tabId);
      useDbStore.getState().openTab({
        type: "table",
        title: tableName,
        connectionId: poolId,
        tableName,
        database,
      });
    };
    useActivityStore.getState().failActivity(activityId, {
      title: next.title,
      detail: next.message,
      onOpen: show,
      action: { label: "Show", run: show },
    });
  };

  const applyPending = async () => {
    const count = plural(edits.size + newRows.length, "change");
    setReviewing(false);
    setWork(`Saving ${count}`);
    setDone(null);
    setEditing(null);
    setFailure(null);
    setNote(null);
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
      succeed(`${count} saved`);
      void reload();
    } catch (err) {
      const { message, kind, index } =
        typeof err === "object" && err !== null && "kind" in err
          ? (err as TableChangeError)
          : { message: errorText(err), kind: null, index: null };
      const edit = kind === "update" && index !== null ? [...edits][index] : undefined;
      const newRow = kind === "insert" && index !== null ? newRows[index] : undefined;
      fail({
        title: kind
          ? "Nothing was saved, because one change failed"
          : "Couldn't save your changes",
        message,
        rowId: edit?.[0] ?? newRow?.id ?? null,
        row: edit
          ? `Row with ${edit[1].key.map((k) => `${k.column} ${k.value}`).join(", ")}`
          : newRow && `New row ${index! + 1}`,
      });
    } finally {
      setWork(null);
    }
  };

  const discardPending = async () => {
    if (
      dirty &&
      !(await confirmAction({
        title: "Discard your changes?",
        description: `The changes to ${tableName} that aren't saved are lost.`,
        icon: Undo2,
        tone: "amber",
        confirmLabel: "Discard changes",
        cancelLabel: "Keep them",
        destructive: true,
      }))
    ) {
      return;
    }
    setEdits(NO_EDITS);
    setNewRows([]);
    setFailure(null);
    setNote(null);
  };

  const deleteRows = async (rows: ReadonlyMap<string, ColumnValue[]>) => {
    const count = plural(rows.size, "row");
    const confirmed = await confirmAction({
      title: `Delete ${count}?`,
      description: `${rows.size === 1 ? "It goes" : "They go"} from ${database ? `${database}.` : ""}${tableName}. This can't be undone.`,
      confirmLabel: `Delete ${count}`,
      cancelLabel: rows.size === 1 ? "Keep it" : "Keep them",
      destructive: true,
    });
    if (!confirmed) return;
    setWork(`Deleting ${count}`);
    setDone(null);
    setFailure(null);
    try {
      await applyTableChanges({
        poolId,
        database: schema,
        table: tableName,
        changes: { updates: [], inserts: [], deletes: [...rows.values()] },
      });
      setEdits((current) => new Map([...current].filter(([id]) => !rows.has(id))));
      setSelected(new Map());
      setLeaving(new Set(rows.keys()));
      succeed(`${count} deleted`);
      void reload();
    } catch (err) {
      const message =
        typeof err === "object" && err !== null && "message" in err ? err.message : err;
      fail({ title: `Couldn't delete ${count}`, message: errorText(message), rowId: null });
    } finally {
      setWork(null);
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
  /** Why the cell of the menu can't be changed */
  const menuLocked =
    menu?.line.id === null
      ? "The table has no primary key"
      : menuColumn && isBinaryType(menuColumn.type_name)
        ? "Binary values can't be edited here"
        : undefined;
  const cellMenu = (): MenuDef => {
    const { line, index, column } = menu!;
    const { name, type_name } = menuColumn!;
    const { row, key } = line;
    const isChanged = !!menuValues && name in menuValues;
    const values = [
      {
        label: "Set NULL",
        icon: Ban,
        disabled: busy,
        reason: menuLocked,
        onSelect: () => setValue(line, column, null),
      },
      isTextType(type_name) && {
        label: "Set empty text",
        icon: Type,
        disabled: busy || !!menuLocked,
        onSelect: () => setValue(line, column, ""),
      },
      isChanged && {
        label: row ? "Undo change" : "Leave out",
        icon: row ? Undo2 : CircleMinus,
        disabled: busy || !!menuLocked,
        onSelect: () => resetValue(line, column),
      },
    ];
    if (!row) {
      return {
        header: {
          lead: <Plate icon={Plus} tone="almond" />,
          title: `${name} in new row ${index - (page?.rows.length ?? 0) + 1}`,
          subtitle: type_name,
        },
        groups: [{ items: values }],
        danger: [
          { label: "Remove new row", icon: Trash2, disabled: busy, onSelect: () => actions.removeNewRow(line.id!) },
        ],
      };
    }
    const noKey = key ? undefined : "The table has no primary key";
    return {
      header: {
        lead: Table2,
        title: `${name} in row ${(firstRow + index).toLocaleString()}`,
        subtitle: `${type_name}${isChanged ? ", changed" : ""}`,
      },
      tiles: [
        {
          label: "Copy cell",
          icon: Copy,
          onSelect: () => void copyText(String(row[column] ?? "NULL"), "Cell copied"),
        },
        {
          label: "Copy row",
          icon: Rows3,
          onSelect: () => void copyText(row.map((v) => String(v ?? "NULL")).join("\t"), "Row copied"),
        },
        {
          label: "Clone row",
          icon: CopyPlus,
          disabled: busy,
          takesFocus: true,
          // The open menu would take the focus back from the new row's editor
          onSelect: () => setTimeout(() => cloneRow(row, menuValues)),
        },
      ],
      groups: [
        {
          items: [
            {
              label: "Copy as SQL",
              icon: CodeXml,
              groups: [
                {
                  items: [
                    { label: "INSERT", icon: SquarePlus, onSelect: () => copySql("insert", line) },
                    { label: "UPDATE", icon: Pencil, reason: noKey, onSelect: () => copySql("update", line) },
                    { label: "DELETE", icon: Trash2, reason: noKey, onSelect: () => copySql("delete", line) },
                  ],
                },
              ],
            },
          ],
        },
        { items: values },
      ],
      danger: [
        {
          label: "Delete row",
          icon: Trash2,
          disabled: busy,
          reason: noKey,
          onSelect: () => void deleteRows(new Map([[line.id!, key!]])),
        },
      ],
    };
  };

  const range =
    !page || page.rows.length === 0
      ? "No rows"
      : `Rows ${firstRow.toLocaleString()} to ${(firstRow + page.rows.length - 1).toLocaleString()}` +
        (totalRows === null ? "" : ` of ${totalRows.toLocaleString()}`);

  return (
    <div className="surface-card relative flex h-full flex-col overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-5 pt-4 pb-2">
        <h2 className="min-w-0 truncate font-display text-[17px] font-semibold">{tableName}</h2>
        {totalRows !== null && (
          <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
            {plural(totalRows, "row")}
            {filter && " match"}
          </span>
        )}
        {readOnly && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Badge variant="secondary" tabIndex={0}>
                <Lock />
                No primary key: read-only
              </Badge>
            </TooltipTrigger>
            <TooltipContent className="max-w-64">
              Rows of this table can't be told apart, so they can't be edited or deleted here. You
              can still add rows.
            </TooltipContent>
          </Tooltip>
        )}

        <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
          {loading && (
            <Button size="sm" variant="ghost" className="view-state-delayed" onClick={cancel}>
              Stop loading
            </Button>
          )}
          <AnimatePresence initial={false}>
            {selected.size > 0 && (
              <motion.span key="delete" {...CHIP_MOTION}>
                <Button variant="destructive" size="sm" onClick={() => void deleteRows(selected)} disabled={busy}>
                  <Trash2 />
                  Delete {plural(selected.size, "row")}
                </Button>
              </motion.span>
            )}
          </AnimatePresence>
          <AnimatePresence initial={false}>
            {filter && (
              <motion.span
                key="chip"
                {...CHIP_MOTION}
                className="flex h-8 max-w-80 min-w-0 items-center rounded-full bg-blue-soft pr-1 pl-3 text-[13px] font-medium text-blue-ink"
              >
                <button
                  type="button"
                  className="flex min-w-0 items-center gap-1.5"
                  onClick={() => setFilterOpen(true)}
                >
                  <Filter className="size-3.5 shrink-0 fill-current" />
                  <span className="truncate">
                    {filter.column} {FILTER_LABELS[filter.operator].toLowerCase()}
                    {filterNeedsValue(filter.operator) && ` “${filter.value}”`}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label="Remove filter"
                  className="ml-1 grid size-6 shrink-0 place-items-center rounded-full transition-colors hover:bg-card"
                  onClick={clearFilter}
                >
                  <X className="size-3.5" />
                </button>
              </motion.span>
            )}
          </AnimatePresence>
          <Popover open={filterOpen && isActive} onOpenChange={setFilterOpen}>
            <Tooltip>
              <TooltipTrigger asChild>
                <PopoverTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Filter"
                    className="data-[state=open]:bg-blue-soft data-[state=open]:text-blue-ink"
                    disabled={columns.length === 0}
                  >
                    <Filter />
                  </Button>
                </PopoverTrigger>
              </TooltipTrigger>
              {!filterOpen && <TooltipContent side="bottom">Filter</TooltipContent>}
            </Tooltip>
            <PopoverContent align="end" className="w-[500px]">
              <FilterForm
                applied={filter}
                columns={columns.map((c) => c.name)}
                onApply={(next) => {
                  setQuery((q) => ({ ...q, filter: next, page: 1 }));
                  setFilterOpen(false);
                }}
                onClear={clearFilter}
              />
            </PopoverContent>
          </Popover>
          <Tip label="Refresh" side="bottom">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Refresh"
              onClick={() => !loading && refresh()}
              disabled={busy}
            >
              <RefreshIcon busy={loading} />
            </Button>
          </Tip>
          <Button variant="secondary" size="sm" onClick={() => addRow()} disabled={!page || busy}>
            <Plus />
            Add row
          </Button>
        </div>
      </div>

      <NoticeSlot className="mx-4 mb-2">
        {failure && (
          <Notice
            title={failure.title}
            action={
              <Button size="sm" variant="ghost" onClick={() => setFailure(null)}>
                Dismiss
              </Button>
            }
          >
            {failure.row ? `${failure.row}: ${failure.message}` : failure.message}
          </Notice>
        )}
      </NoticeSlot>
      <NoticeSlot className="mx-4 mb-2">
        {note && (
          <Notice
            tone="blue"
            title={note}
            action={
              <Button size="sm" variant="ghost" onClick={() => setNote(null)}>
                Dismiss
              </Button>
            }
          />
        )}
      </NoticeSlot>
      <NoticeSlot className="mx-4 mb-2">
        {error && !(loading && !page) && (
          <Notice
            tone={page ? "warning" : "danger"}
            title={page ? "Couldn't load rows. These are the earlier ones." : `Couldn't load ${tableName}`}
            action={
              <Button size="sm" variant="outline" onClick={refresh}>
                Try again
              </Button>
            }
          >
            {error}
          </Notice>
        )}
      </NoticeSlot>

      {!page ? (
        error ? (
          <div className="flex-1" />
        ) : (
          <GridSkeleton label={`Loading the rows of ${tableName}`} />
        )
      ) : (
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div
              ref={scrollRef}
              aria-busy={loading}
              className={cn(
                "min-h-0 flex-1 scroll-pt-10 scroll-pb-24 overflow-auto px-2 pb-24 transition-opacity duration-200",
                loading && "opacity-70 delay-300",
              )}
              onContextMenu={(e) => {
                const cell = (e.target as HTMLElement).closest<HTMLElement>("td[data-row]");
                const line = cell && lines[Number(cell.dataset.row)];
                if (!line) return e.preventDefault();
                setMenu({ line, index: Number(cell.dataset.row), column: Number(cell.dataset.column) });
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
              <table className="w-full border-separate border-spacing-0 text-[13px]">
                <thead className="sticky top-0 z-30 bg-card">
                  <tr>
                    {selectable && (
                      <th className="w-9 border-b border-border px-2 text-center">
                        <Checkbox
                          aria-label="Select all rows on this page"
                          className="mx-auto"
                          disabled={storedIds.length === 0 || busy}
                          checked={allSelected}
                          onCheckedChange={() =>
                            setSelected(
                              new Map(allSelected ? [] : storedIds.map((line) => [line.id!, line.key!])),
                            )
                          }
                        />
                      </th>
                    )}
                    {columns.map(({ name, type_name, numeric, primary }) => (
                      <th
                        key={name}
                        aria-sort={
                          sort?.column === name
                            ? sort.descending
                              ? "descending"
                              : "ascending"
                            : undefined
                        }
                        className="border-b border-border p-0"
                      >
                        <button
                          title={type_name}
                          className={cn(
                            "group flex w-full items-center gap-1 px-3 py-2 text-xs font-medium whitespace-nowrap transition-colors outline-none hover:text-foreground focus-visible:text-blue-ink focus-visible:underline",
                            numeric && "justify-end",
                            editing?.column === name || sort?.column === name
                              ? "text-blue-ink"
                              : "text-ink-2",
                          )}
                          onClick={() => setSort(name)}
                        >
                          {name}
                          {primary && (
                            <Badge variant="secondary" className="px-1 py-0 text-[11px]">
                              PK
                            </Badge>
                          )}
                          {sort?.column !== name ? (
                            <ArrowUpDown className="size-3 opacity-0 transition-opacity group-hover:opacity-50 group-focus-visible:opacity-50" />
                          ) : sort.descending ? (
                            <ArrowDown className="size-3" />
                          ) : (
                            <ArrowUp className="size-3" />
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
                      leaving={line.id !== null && leaving.has(line.id)}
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
                      <Button size="sm" variant="secondary" onClick={clearFilter}>
                        Clear filter
                      </Button>
                    }
                  />
                ) : (
                  <EmptyState
                    icon={Table2}
                    title="This table is empty"
                    action={
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => addRow()}
                        disabled={busy}
                      >
                        <Plus />
                        Add row
                      </Button>
                    }
                  />
                ))}
            </div>
          </ContextMenuTrigger>

          {menu && menuColumn && (
            <ContextMenuContent
              menu={cellMenu}
              onCloseAutoFocus={(e) => {
                // "Clone row" opens an editor, which has to keep the focus
                if (editing) e.preventDefault();
              }}
            />
          )}
        </ContextMenu>
      )}

      {page && (
        <GridFooter
          range={range}
          timing={loading ? null : `Loaded in ${page.duration_ms.toLocaleString()} ms`}
          page={query.page}
          totalPages={totalPages}
          hasNextPage={hasNextPage}
          pageSize={query.pageSize}
          onPage={(next) => setQuery((q) => ({ ...q, page: next }))}
          onPageSize={(pageSize) => setQuery((q) => ({ ...q, pageSize, page: 1 }))}
        />
      )}

      <PendingBar
        state={work ? "saving" : done ? "saved" : pendingCount > 0 ? "pending" : null}
        label={work ?? done ?? `${plural(pendingCount, "change")}, not saved yet`}
        note={hiddenEdits > 0 && `${hiddenEdits} not on this page`}
        onReview={() => setReviewing(true)}
        onUndoAll={() => void discardPending()}
      />
      {reviewing && isActive && pendingCount > 0 && (
        <ReviewChangesDialog
          target={database ? `${database}.${tableName}` : tableName}
          edits={edits}
          newRows={newRows}
          storedValue={(id, column) =>
            lines.find((line) => line.id === id)?.row?.[columns.findIndex((c) => c.name === column)]
          }
          onSave={() => void applyPending()}
          onClose={() => setReviewing(false)}
        />
      )}
    </div>
  );
}

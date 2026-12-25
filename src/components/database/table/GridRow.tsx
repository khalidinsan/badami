import { memo } from "react";
import { X } from "lucide-react";
import type { DbColumn, DbValue } from "@/lib/dbApi";
import { isBinaryType } from "@/lib/tableEdits";
import { cn } from "@/lib/utils";
import { CellValue } from "../CellValue";
import { CellEditor, type AfterEdit } from "./CellEditor";

export interface GridActions {
  select: (id: string, selected: boolean) => void;
  startEdit: (id: string, column: string) => void;
  touch: () => void;
  commit: (id: string, column: string, text: string | null, after: AfterEdit) => void;
  cancel: () => void;
  removeNewRow: (id: string) => void;
}

interface GridRowProps {
  /** Position in the grid, new rows included */
  index: number;
  /** Null when the row can't be identified, which makes it read-only */
  id: string | null;
  columns: DbColumn[];
  /** Stored values. Null for a row that is not in the table yet. */
  row: DbValue[] | null;
  /** Changed or, for a new row, filled in values */
  values?: Record<string, DbValue>;
  /** For new rows: what each column gets when it is left out */
  hints?: string[];
  /** Whether the grid has the column with checkboxes */
  selectable: boolean;
  selected: boolean;
  editingColumn: string | null;
  /** Editing is off while changes are being saved */
  busy: boolean;
  /** Why saving this row failed */
  error?: string;
  actions: GridActions;
}

export const GridRow = memo(function GridRow({
  index,
  id,
  columns,
  row,
  values,
  hints,
  selectable,
  selected,
  editingColumn,
  busy,
  error,
  actions,
}: GridRowProps) {
  const isNew = row === null;
  return (
    <tr
      title={error}
      className={cn(
        "transition-colors hover:bg-primary/5",
        index % 2 === 1 && "bg-muted/40",
        isNew && "bg-green-500/5",
        selected && "bg-primary/10",
        error && "bg-destructive/10",
      )}
    >
      {selectable && (
        <td className="border-b border-r border-border px-2 py-1.5 text-center">
          {isNew ? (
            <button
              aria-label="Remove new row"
              title="Remove new row"
              disabled={busy}
              className="rounded p-0.5 align-middle text-muted-foreground transition-colors hover:text-destructive"
              onClick={() => id && actions.removeNewRow(id)}
            >
              <X className="h-3 w-3" />
            </button>
          ) : (
            <input
              type="checkbox"
              aria-label={`Select row ${index + 1}`}
              className="h-3 w-3 align-middle"
              disabled={id === null || busy}
              checked={selected}
              onChange={(e) => id && actions.select(id, e.target.checked)}
            />
          )}
        </td>
      )}
      {columns.map((column, i) => {
        const { name } = column;
        const changed = values !== undefined && name in values;
        const value = changed ? values[name] : row ? row[i] : undefined;
        const binary = isBinaryType(column.type_name);
        const editable = id !== null && !binary && !busy;

        return (
          <td
            key={name}
            data-row={index}
            data-column={i}
            tabIndex={index === 0 && i === 0 ? 0 : -1}
            title={
              id === null
                ? "This row can't be told apart from others, so it can't be edited here"
                : binary
                  ? "Binary values can't be edited here"
                  : undefined
            }
            className={cn(
              "max-w-[300px] border-b border-r border-border focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary",
              editingColumn === name ? "p-0" : "truncate px-3 py-1.5",
              editable && "cursor-text",
              changed && !isNew && "bg-yellow-500/15",
            )}
            onClick={() => {
              if (editable && editingColumn !== name) actions.startEdit(id, name);
            }}
          >
            {editingColumn === name && id !== null ? (
              <CellEditor
                label={name}
                initial={value === null || value === undefined ? "" : String(value)}
                onTouched={actions.touch}
                onCommit={(text, after) => actions.commit(id, name, text, after)}
                onCancel={actions.cancel}
              />
            ) : value === undefined ? (
              <span className="italic text-muted-foreground/50">{hints?.[i]}</span>
            ) : (
              <CellValue value={value} />
            )}
          </td>
        );
      })}
    </tr>
  );
});

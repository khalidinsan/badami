import { memo } from "react";
import { X } from "lucide-react";
import type { DbValue } from "@/lib/dbApi";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { CellValue } from "../CellValue";
import { CellEditor, type AfterEdit } from "./CellEditor";

/** A column with what every cell of it needs to know */
export interface GridColumn {
  name: string;
  type_name: string;
  binary: boolean;
  numeric: boolean;
  primary: boolean;
}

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
  columns: GridColumn[];
  /** Stored values. Null for a row that is not in the table yet. */
  row: DbValue[] | null;
  /** Changed or, for a new row, filled in values */
  values?: Record<string, DbValue>;
  /** For new rows: what each column gets when it is left out */
  hints?: string[];
  /** Whether the grid has the column with checkboxes */
  selectable: boolean;
  selected: boolean;
  /** Just deleted */
  leaving?: boolean;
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
  leaving,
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
        "transition-opacity duration-200 hover:bg-well",
        isNew && "animate-[ov-fade-in_260ms_ease-out] bg-almond-soft/50",
        leaving && "pointer-events-none opacity-0",
        selected && "bg-blue-soft hover:bg-blue-soft",
        error && "bg-danger-soft hover:bg-danger-soft",
      )}
    >
      {selectable && (
        <td className="border-b border-border px-2 text-center">
          {isNew ? (
            <button
              aria-label="Remove new row"
              disabled={busy}
              className="grid size-6 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-danger-soft hover:text-danger-ink"
              onClick={() => id && actions.removeNewRow(id)}
            >
              <X className="size-3.5" />
            </button>
          ) : (
            <Checkbox
              aria-label={`Select row ${index + 1}`}
              className="mx-auto"
              disabled={id === null || busy}
              checked={selected}
              onCheckedChange={(on) => id && actions.select(id, on === true)}
            />
          )}
        </td>
      )}
      {columns.map((column, i) => {
        const { name, binary, numeric } = column;
        const changed = values !== undefined && name in values;
        const value = changed ? values[name] : row ? row[i] : undefined;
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
            aria-invalid={(error && changed) || undefined}
            className={cn(
              "max-w-[300px] border-b border-border transition-[background-color] duration-[400ms] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary",
              editingColumn === name ? "p-0" : "h-9 truncate px-3 py-2",
              numeric && "text-right tabular-nums",
              column.primary && "font-mono text-xs",
              editable && "cursor-text",
              changed && !isNew && "bg-almond-soft text-almond-ink",
              error && changed && "bg-danger-soft font-medium text-danger-ink",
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
              <span className="text-xs text-muted-foreground/70 italic">{hints?.[i]}</span>
            ) : (
              <CellValue value={value} />
            )}
          </td>
        );
      })}
    </tr>
  );
});

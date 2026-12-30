import { ArrowRight, Save } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ColumnValue, DbValue } from "@/lib/dbApi";
import type { NewRow, RowEdits } from "@/lib/tableEdits";
import { CellValue } from "../CellValue";
import { DbDialog } from "../DbDialog";

const describeKey = (key: ColumnValue[]) => key.map((k) => `${k.column} ${k.value}`).join(", ");

/** Everything that saving will write, before it is written. */
export function ReviewChangesDialog({
  target,
  edits,
  newRows,
  storedValue,
  onSave,
  onClose,
}: {
  target: string;
  edits: RowEdits;
  newRows: NewRow[];
  /** Undefined when the row is not on the loaded page */
  storedValue: (rowId: string, column: string) => DbValue | undefined;
  onSave: () => void;
  onClose: () => void;
}) {
  const count = edits.size + newRows.length;
  return (
    <DbDialog
      title="Review and save"
      onClose={onClose}
      className="sm:max-w-xl"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Keep editing
          </Button>
          <Button size="sm" onClick={onSave}>
            <Save />
            Save {count === 1 ? "1 change" : `${count} changes`}
          </Button>
        </>
      }
    >
      <p className="text-[13px] text-ink-2">
        These go to <strong className="font-semibold text-foreground">{target}</strong> together. If
        one fails, nothing is saved.
      </p>
      <ul className="space-y-2">
        {[...edits].map(([id, { key, values }]) => (
          <li key={id} className="rounded-2xl bg-well px-4 py-3">
            <div className="flex items-center gap-2">
              <Badge>Edited</Badge>
              <span className="truncate text-[13px] font-semibold">{describeKey(key)}</span>
            </div>
            <dl className="mt-2 space-y-1.5 text-[13px]">
              {Object.entries(values).map(([column, value]) => {
                const before = storedValue(id, column);
                return (
                  <div key={column} className="flex items-baseline gap-2">
                    <dt className="w-32 shrink-0 truncate text-muted-foreground" title={column}>
                      {column}
                    </dt>
                    <dd className="flex min-w-0 flex-1 items-baseline gap-2 break-words">
                      {before !== undefined && (
                        <>
                          <span className="min-w-0 truncate text-muted-foreground">
                            <CellValue value={before} />
                          </span>
                          <ArrowRight aria-label="becomes" className="size-3 shrink-0 self-center text-muted-foreground" />
                        </>
                      )}
                      <span className="min-w-0 font-medium">
                        <CellValue value={value} />
                      </span>
                    </dd>
                  </div>
                );
              })}
            </dl>
          </li>
        ))}
        {newRows.map(({ id, values }) => {
          const filled = Object.entries(values);
          return (
            <li key={id} className="rounded-2xl bg-well px-4 py-3">
              <Badge variant="almond">New row</Badge>
              {filled.length === 0 ? (
                <p className="mt-2 text-[13px] text-muted-foreground">Every column gets its default.</p>
              ) : (
                <dl className="mt-2 space-y-1.5 text-[13px]">
                  {filled.map(([column, value]) => (
                    <div key={column} className="flex items-baseline gap-2">
                      <dt className="w-32 shrink-0 truncate text-muted-foreground" title={column}>
                        {column}
                      </dt>
                      <dd className="min-w-0 flex-1 font-medium break-words">
                        <CellValue value={value} />
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </li>
          );
        })}
      </ul>
    </DbDialog>
  );
}

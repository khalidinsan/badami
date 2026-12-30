import { memo, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Braces, Copy, Rows3 } from "lucide-react";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Notice } from "@/components/ui/notice";
import { EmptyState } from "@/components/ui/view-state";
import type { DbValue, StatementResult } from "@/lib/dbApi";
import { isNumberType } from "@/lib/tableEdits";
import { cn } from "@/lib/utils";
import { CellValue } from "./CellValue";
import { copyText } from "./copyText";

interface ResultGridProps {
  /** A result with columns. Statements without a result set have nothing to show here. */
  result: StatementResult;
  className?: string;
}

interface Sort {
  column: number;
  descending: boolean;
}

function compareValues(a: DbValue, b: DbValue, numeric: boolean): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? -1 : 1;
  if (numeric) {
    const difference = Number(a) - Number(b);
    if (difference) return difference;
  }
  return String(a).localeCompare(String(b), undefined, { numeric });
}

export const ResultGrid = memo(function ResultGrid({ result, className }: ResultGridProps) {
  const { rows, truncated } = result;
  const columns = useMemo(
    () => (result.columns ?? []).map((c) => ({ ...c, numeric: isNumberType(c.type_name) })),
    [result],
  );
  const [sort, setSort] = useState<Sort | null>(null);
  const [menuCell, setMenuCell] = useState<{ row: DbValue[]; column: number } | null>(null);

  // A sort belongs to one result
  const [sortedResult, setSortedResult] = useState(result);
  if (sortedResult !== result) {
    setSortedResult(result);
    setSort(null);
  }

  const sortedRows = useMemo(() => {
    if (!sort || !columns[sort.column]) return rows;
    const numeric = isNumberType(columns[sort.column].type_name);
    const direction = sort.descending ? -1 : 1;
    return [...rows].sort(
      (a, b) => direction * compareValues(a[sort.column], b[sort.column], numeric),
    );
  }, [rows, columns, sort]);

  const copyRowAsJson = (row: DbValue[]) => {
    const object: Record<string, DbValue> = {};
    columns.forEach(({ name }, i) => {
      // A join can return the same column name twice
      let key = name;
      for (let n = 2; key in object; n++) key = `${name} (${n})`;
      object[key] = row[i];
    });
    void copyText(JSON.stringify(object, null, 2), "Row copied");
  };

  return (
    <div className={cn("flex flex-col overflow-hidden", className)}>
      {truncated && (
        <Notice tone="warning" title={`First ${rows.length.toLocaleString()} rows`} className="mx-4 mb-2 shrink-0">
          There are more, and sorting covers only these.
        </Notice>
      )}

      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            className="min-h-0 flex-1 overflow-auto px-2 pb-24"
            onContextMenu={(event) => {
              const cell = (event.target as HTMLElement).closest<HTMLElement>("[data-row]");
              if (!cell) return event.preventDefault();
              setMenuCell({
                row: sortedRows[Number(cell.dataset.row)],
                column: Number(cell.dataset.column),
              });
            }}
          >
            <table className="w-full border-separate border-spacing-0 text-[13px]">
              <thead className="sticky top-0 z-10 bg-card">
                <tr>
                  <th className="w-10 border-b border-border px-3 py-2 text-right text-xs font-medium text-muted-foreground">
                    <span aria-label="Row number">#</span>
                  </th>
                  {columns.map((column, i) => (
                    <th
                      key={i}
                      aria-sort={
                        sort?.column === i ? (sort.descending ? "descending" : "ascending") : undefined
                      }
                      className="border-b border-border p-0"
                    >
                      <button
                        title={column.type_name}
                        className={cn(
                          "flex w-full items-center gap-1 px-3 py-2 text-xs font-medium whitespace-nowrap transition-colors outline-none hover:text-foreground focus-visible:text-blue-ink focus-visible:underline",
                          column.numeric && "justify-end",
                          sort?.column === i ? "text-blue-ink" : "text-ink-2",
                        )}
                        onClick={() =>
                          setSort({
                            column: i,
                            descending: sort?.column === i && !sort.descending,
                          })
                        }
                      >
                        <span className="truncate">{column.name}</span>
                        {sort?.column === i &&
                          (sort.descending ? (
                            <ArrowDown className="size-3 shrink-0" />
                          ) : (
                            <ArrowUp className="size-3 shrink-0" />
                          ))}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sortedRows.map((row, rowIndex) => (
                  <tr key={rowIndex} className="hover:bg-well">
                    <td className="border-b border-border px-3 py-2 text-right text-xs text-muted-foreground tabular-nums">
                      {rowIndex + 1}
                    </td>
                    {row.map((value, i) => (
                      <td
                        key={i}
                        data-row={rowIndex}
                        data-column={i}
                        className={cn(
                          "max-w-[300px] truncate border-b border-border px-3 py-2",
                          columns[i]?.numeric && "text-right tabular-nums",
                        )}
                      >
                        <CellValue value={value} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.length === 0 && (
              <EmptyState compact icon={Rows3} title="No rows" description="The query ran and found nothing." />
            )}
          </div>
        </ContextMenuTrigger>
        {menuCell && (
          <ContextMenuContent
            menu={() => ({
              groups: [
                {
                  items: [
                    {
                      label: "Copy cell",
                      icon: Copy,
                      onSelect: () => void copyText(String(menuCell.row[menuCell.column] ?? "NULL"), "Cell copied"),
                    },
                    { label: "Copy row as JSON", icon: Braces, onSelect: () => copyRowAsJson(menuCell.row) },
                  ],
                },
              ],
            })}
          />
        )}
      </ContextMenu>
    </div>
  );
});

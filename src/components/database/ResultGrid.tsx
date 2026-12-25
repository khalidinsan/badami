import { memo, useMemo, useState } from "react";
import { ChevronDown, ChevronUp, Copy, FileJson } from "lucide-react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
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
  const { rows, truncated, duration_ms } = result;
  const columns = useMemo(() => result.columns ?? [], [result]);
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
      <div className="flex items-center gap-3 border-b border-border px-3 py-1 text-xs text-muted-foreground">
        {truncated ? (
          <span className="text-foreground">
            First {rows.length.toLocaleString()} rows. There are more, and sorting covers only
            these.
          </span>
        ) : (
          <span>
            {rows.length.toLocaleString()} row{rows.length === 1 ? "" : "s"}
          </span>
        )}
        <span>{duration_ms} ms</span>
      </div>

      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            className="flex-1 overflow-auto"
            onContextMenu={(event) => {
              const cell = (event.target as HTMLElement).closest<HTMLElement>("[data-row]");
              if (!cell) return event.preventDefault();
              setMenuCell({
                row: sortedRows[Number(cell.dataset.row)],
                column: Number(cell.dataset.column),
              });
            }}
          >
            <table className="w-full border-collapse text-xs">
              <thead className="sticky top-0 z-10 bg-background">
                <tr>
                  <th className="w-10 border-b-2 border-r border-b-black/15 border-r-border bg-muted/60 px-2 py-2 text-center text-[10px] font-semibold uppercase tracking-wider text-muted-foreground dark:border-b-white/20">
                    #
                  </th>
                  {columns.map((column, i) => (
                    <th
                      key={i}
                      aria-sort={
                        sort?.column === i ? (sort.descending ? "descending" : "ascending") : undefined
                      }
                      className="border-b-2 border-r border-b-black/15 border-r-border bg-muted/60 p-0 dark:border-b-white/20"
                    >
                      <button
                        title={column.type_name}
                        className="flex w-full items-center gap-1 whitespace-nowrap px-2 py-2 text-left text-[10px] font-semibold uppercase tracking-wider text-muted-foreground transition-colors hover:bg-muted/80"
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
                            <ChevronDown className="h-3 w-3 shrink-0 text-primary" />
                          ) : (
                            <ChevronUp className="h-3 w-3 shrink-0 text-primary" />
                          ))}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sortedRows.map((row, rowIndex) => (
                  <tr
                    key={rowIndex}
                    className={cn(
                      "transition-colors hover:bg-primary/5",
                      rowIndex % 2 === 1 && "bg-muted/40",
                    )}
                  >
                    <td className="border-b border-r border-border px-2 py-1.5 text-center text-muted-foreground/50">
                      {rowIndex + 1}
                    </td>
                    {row.map((value, i) => (
                      <td
                        key={i}
                        data-row={rowIndex}
                        data-column={i}
                        className="max-w-[300px] truncate border-b border-r border-border px-2 py-1.5"
                      >
                        <CellValue value={value} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.length === 0 && (
              <p className="p-6 text-center text-xs text-muted-foreground">
                The query ran and returned no rows.
              </p>
            )}
          </div>
        </ContextMenuTrigger>
        {menuCell && (
          <ContextMenuContent>
            <ContextMenuItem
              onSelect={() =>
                void copyText(String(menuCell.row[menuCell.column] ?? "NULL"), "Cell copied")
              }
            >
              <Copy />
              Copy cell
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => copyRowAsJson(menuCell.row)}>
              <FileJson />
              Copy row as JSON
            </ContextMenuItem>
          </ContextMenuContent>
        )}
      </ContextMenu>
    </div>
  );
});

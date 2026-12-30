import { memo, type ReactNode } from "react";
import { CheckCircle2, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { StatusPill } from "@/components/ui/status-pill";
import { Elapsed, formatTook } from "@/components/database/elapsed";
import { ResultGrid } from "@/components/database/ResultGrid";
import type { QueryRun } from "@/hooks/useQueryEditor";
import type { StatementResult } from "@/lib/dbApi";
import { isReadStatement } from "@/lib/sqlDialect";
import { cn } from "@/lib/utils";

interface QueryResultsProps {
  run: QueryRun;
  /** Null follows the newest result */
  selected: number | null;
  onSelect: (position: number) => void;
  connected: boolean;
  onExportInserts: (result: StatementResult) => void;
  /** Runs the statement again, so it is only offered for one that reads */
  onExportAll: (statement: string) => void;
}

const rowCount = (n: number) => `${n.toLocaleString()} ${n === 1 ? "row" : "rows"}`;

function titleOf(result: StatementResult): string {
  if (result.cancelled) return "Query stopped";
  if (result.error) return "This statement failed";
  if (result.columns) return rowCount(result.rows.length);
  return result.rows_affected === null ? "Done" : `${rowCount(result.rows_affected)} affected`;
}

/** Memoized, because typing SQL must not render the rows again. */
export const QueryResults = memo(function QueryResults({
  run,
  selected,
  onSelect,
  connected,
  onExportInserts,
  onExportAll,
}: QueryResultsProps) {
  const { results, statements, status, error } = run;
  const position = selected ?? results.length - 1;
  const result = results[position];
  const busy = status === "running" || status === "stopping";
  const next = (results[results.length - 1]?.index ?? -1) + 1;
  // Stopped between two statements, so no result says it
  const cutShort =
    status === "stopped" && next < statements.length && !results.some((r) => r.cancelled || r.error);

  return (
    <section aria-label="Results" className="surface-card flex h-full flex-col overflow-hidden">
      <header className="flex min-h-[52px] shrink-0 flex-wrap items-center gap-2.5 px-5 pt-3 pb-2">
        <h2 className="font-display text-[17px] font-semibold">
          {result ? titleOf(result) : busy ? "Waiting for the result" : cutShort ? "Query stopped" : "No result"}
        </h2>
        {result && (
          <StatusPill tone={result.cancelled ? "idle" : result.error ? "failed" : "ok"}>
            {result.cancelled ? "Stopped after" : result.error ? "Failed after" : "Done in"}{" "}
            {formatTook(result.duration_ms)}
          </StatusPill>
        )}
        {busy && (
          <span role="status">
            <StatusPill tone="working">
              {status === "stopping"
                ? "Stopping"
                : statements.length > 1
                  ? `Statement ${Math.min(next + 1, statements.length)} of ${statements.length}`
                  : "Running"}
              <Elapsed since={run.startedAt} />
            </StatusPill>
          </span>
        )}
        {result?.columns && result.rows.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="ml-auto">
                <Download />
                Export
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                disabled={!isReadStatement(statements[result.index]) || !connected}
                onClick={() => onExportAll(statements[result.index])}
              >
                All rows as CSV or JSON...
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onExportInserts(result)}>
                {result.rows.length.toLocaleString()} loaded {result.rows.length === 1 ? "row" : "rows"}{" "}
                as SQL INSERT...
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </header>

      {results.length > 1 && (
        <div className="flex shrink-0 items-center gap-1 overflow-x-auto px-4 pb-2 [scrollbar-width:none]">
          {results.map((r, i) => (
            <button
              key={i}
              onClick={() => onSelect(i)}
              aria-pressed={i === position}
              title={statements[r.index]}
              className={cn(
                "h-7 shrink-0 rounded-full px-3 text-xs font-medium transition-colors",
                i === position ? "bg-blue-soft text-blue-ink" : "text-ink-2 hover:bg-well",
                r.error && !r.cancelled && "text-danger-ink",
                r.error && !r.cancelled && i === position && "bg-danger-soft",
              )}
            >
              Result {i + 1}
              {r.cancelled ? " (stopped)" : r.error ? " (failed)" : ""}
            </button>
          ))}
        </div>
      )}

      {cutShort && (
        <Notice>
          {next} of {statements.length} statements ran.
        </Notice>
      )}
      {error && (
        <Notice title="The run didn't finish normally" failed>
          {error}
        </Notice>
      )}

      {result && (
        <div className="min-h-0 flex-1 overflow-auto">
          {result.cancelled ? (
            <Notice>{cancelledNote(statements.length, result.index)}</Notice>
          ) : result.error ? (
            <>
              <Notice title="The database said" failed>
                <span className="font-mono">{result.error}</span>
              </Notice>
              <Notice title="Statement">
                <code className="font-mono">{statements[result.index]}</code>
              </Notice>
              {result.index + 1 < statements.length && (
                <p className="px-5 pb-4 text-xs text-muted-foreground">
                  {statements.length - result.index - 1 === 1
                    ? "The statement after it did not run."
                    : `The ${statements.length - result.index - 1} statements after it did not run.`}
                </p>
              )}
            </>
          ) : result.columns ? (
            <ResultGrid result={result} className="h-full" />
          ) : (
            <div className="flex items-center gap-2 px-5 py-2 text-sm text-ink-2">
              <CheckCircle2 className="size-4 text-success" />
              The statement ran and returned no table.
            </div>
          )}
        </div>
      )}
    </section>
  );
});

function cancelledNote(total: number, index: number): string {
  if (total === 1) return "You stopped the query before it finished.";
  return `Statement ${index + 1} of ${total} was stopped. The ones after it did not run.`;
}

function Notice({
  title,
  failed,
  children,
}: {
  title?: string;
  failed?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      role={failed ? "alert" : undefined}
      className={cn(
        "mx-4 mb-3 shrink-0 rounded-xl px-4 py-3 text-[13px] select-text",
        failed ? "bg-danger-soft text-danger-ink" : "bg-well text-ink-2",
      )}
    >
      {title && <p className="mb-1 text-xs font-semibold">{title}</p>}
      <div className="break-words whitespace-pre-wrap">{children}</div>
    </div>
  );
}

import { memo, type ComponentType, type ReactNode } from "react";
import { Ban, Braces, CircleCheck, CodeXml, Download, FileSpreadsheet } from "lucide-react";
import { SqlBlock } from "@/components/database/SqlBlock";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { MenuDef } from "@/components/ui/menu";
import { Notice, NoticeSlot } from "@/components/ui/notice";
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
  /** The loaded rows are being written to a file */
  exporting: boolean;
  /** Runs the statement again, so it is only offered for one that reads */
  onExportAll: (statement: string, format: "csv" | "json") => void;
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
  exporting,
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

  const exportMenu = (r: StatementResult) => (): MenuDef => {
    const statement = statements[r.index];
    const reason = !isReadStatement(statement)
      ? "Only for a query that reads"
      : !connected
        ? "Reconnect first"
        : undefined;
    return {
      groups: [
        {
          label: "All rows, the query runs again",
          items: [
            { label: "CSV", icon: FileSpreadsheet, reason, onSelect: () => onExportAll(statement, "csv") },
            { label: "JSON", icon: Braces, reason, onSelect: () => onExportAll(statement, "json") },
          ],
        },
        {
          label: r.rows.length === 1 ? "Only the row shown" : `Only the ${r.rows.length.toLocaleString()} rows shown`,
          items: [{ label: "SQL INSERT", icon: CodeXml, onSelect: () => onExportInserts(r) }],
        },
      ],
    };
  };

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
              <Button variant="ghost" size="sm" className="ml-auto" loading={exporting}>
                <Download />
                {exporting ? "Exporting" : "Export"}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" menu={exportMenu(result)} />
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
              className={cn(
                "h-7 shrink-0 rounded-full px-3 text-xs font-medium transition-colors",
                i === position ? "bg-blue-soft text-blue-ink" : "text-ink-2 hover:bg-well",
                r.error && !r.cancelled && "text-danger-ink",
                r.error && !r.cancelled && i === position && "bg-danger-soft",
              )}
            >
              Result {i + 1}
              {r.cancelled ? ", stopped" : r.error ? ", failed" : ""}
            </button>
          ))}
        </div>
      )}

      <NoticeSlot className="mx-4 mb-3">
        {run.stopError && busy && <Notice title="Couldn't stop the query">{run.stopError}</Notice>}
      </NoticeSlot>
      {cutShort && (
        <Line icon={Ban}>
          You stopped it. {next} of {statements.length} statements ran.
        </Line>
      )}
      {error && <Notice title="The run didn't finish normally" raw={error} className="mx-4 mb-3 select-text" />}

      {result && (
        <div className="min-h-0 flex-1 overflow-auto">
          {result.cancelled ? (
            <Line icon={Ban}>{cancelledNote(statements.length, result.index)}</Line>
          ) : result.error ? (
            <>
              <Notice title="The database said" raw={result.error} className="mx-4 mb-3 select-text" />
              <div className="mx-4 mb-3 select-text">
                <SqlBlock>{statements[result.index]}</SqlBlock>
              </div>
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
            <Line icon={CircleCheck} done>
              The statement ran and returned no table.
            </Line>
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

/** How a run ended when there is nothing to show */
function Line({ icon: Icon, done, children }: { icon: ComponentType<{ className?: string }>; done?: boolean; children: ReactNode }) {
  return (
    <p role="status" className="mx-4 mb-3 flex shrink-0 items-center gap-2.5 rounded-2xl bg-well px-4 py-3 text-[13px] text-ink-2">
      <Icon className={cn("size-4 shrink-0", done && "text-success-ink")} />
      {children}
    </p>
  );
}

import { memo } from "react";
import { AlertCircle, Ban, CheckCircle2, Loader2 } from "lucide-react";
import { ResultGrid } from "@/components/database/ResultGrid";
import type { QueryRun } from "@/hooks/useQueryEditor";
import { cn } from "@/lib/utils";

interface QueryResultsProps {
  run: QueryRun;
  /** Null follows the newest result */
  selected: number | null;
  onSelect: (position: number) => void;
}

/** Memoized, because typing SQL must not render the rows again. */
export const QueryResults = memo(function QueryResults({
  run,
  selected,
  onSelect,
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
    <div className="flex h-2/5 flex-col border-t border-white/10">
      {results.length > 1 && (
        <div className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-white/10 px-2 py-0.5">
          {results.map((r, i) => (
            <button
              key={i}
              onClick={() => onSelect(i)}
              aria-pressed={i === position}
              title={statements[r.index]}
              className={cn(
                "shrink-0 rounded px-2 py-0.5 text-xs transition-colors",
                i === position
                  ? "bg-white/10 text-foreground"
                  : "text-muted-foreground hover:bg-white/5",
                r.error && !r.cancelled && "text-red-400",
              )}
            >
              Result {i + 1}
              {r.cancelled ? " (cancelled)" : r.error ? " (failed)" : ""}
            </button>
          ))}
        </div>
      )}

      {busy && (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 border-b border-white/10 px-3 py-1.5 text-xs text-muted-foreground"
        >
          <Loader2 className="h-3 w-3 animate-spin" />
          {status === "stopping"
            ? "Stopping..."
            : statements.length > 1
              ? `Running statement ${Math.min(next + 1, statements.length)} of ${statements.length}...`
              : "Running..."}
        </div>
      )}
      {cutShort && (
        <Notice icon={Ban} title="Cancelled">
          {next} of {statements.length} statements ran.
        </Notice>
      )}
      {error && (
        <Notice icon={AlertCircle} title="The run didn't finish normally" destructive>
          {error}
        </Notice>
      )}

      {result && (
        <div className="min-h-0 flex-1 overflow-auto">
          {result.cancelled ? (
            <Notice icon={Ban} title="Cancelled">
              {cancelledNote(statements.length, result.index)}
            </Notice>
          ) : result.error ? (
            <Notice icon={AlertCircle} title="This statement failed" destructive>
              {result.error}
              <code className="mt-2 block whitespace-pre-wrap text-muted-foreground">
                {statements[result.index]}
              </code>
              {result.index + 1 < statements.length && (
                <span className="mt-2 block text-muted-foreground">
                  The {statements.length - result.index - 1} statements after it did not run.
                </span>
              )}
            </Notice>
          ) : result.columns ? (
            <ResultGrid result={result} className="h-full" />
          ) : (
            <div className="flex items-center gap-2 p-3 text-sm text-green-600 dark:text-green-400">
              <CheckCircle2 className="h-4 w-4" />
              {result.rows_affected === null
                ? "Done"
                : `${result.rows_affected.toLocaleString()} ${result.rows_affected === 1 ? "row" : "rows"} affected`}
              <span className="text-muted-foreground">({result.duration_ms} ms)</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

function cancelledNote(total: number, index: number): string {
  if (total === 1) return "The query was stopped.";
  return `Statement ${index + 1} of ${total} was stopped. The ones after it did not run.`;
}

function Notice({
  icon: Icon,
  title,
  destructive,
  children,
}: {
  icon: typeof Ban;
  title: string;
  destructive?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      role={destructive ? "alert" : "status"}
      className={cn(
        "flex items-start gap-2 p-3 text-sm",
        destructive ? "text-red-600 dark:text-red-400" : "text-muted-foreground",
      )}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0">
        <p className="font-medium">{title}</p>
        <div className="mt-1 whitespace-pre-wrap break-words text-xs">{children}</div>
      </div>
    </div>
  );
}

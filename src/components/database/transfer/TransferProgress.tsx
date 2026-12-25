import { AlertCircle, CheckCircle2, Loader2, XCircle } from "lucide-react";
import type { ExportResult, ImportResult, TransferProgress as Progress } from "@/lib/dbApi";
import { cn } from "@/lib/utils";

export interface TransferSummary {
  tone: "success" | "warning" | "error";
  title: string;
  detail: string;
  errors: string[];
}

const count = (n: number, unit: "row" | "statement") =>
  `${n.toLocaleString()} ${unit}${n === 1 ? "" : "s"}`;
const seconds = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

export function summarizeExport(result: ExportResult): TransferSummary {
  if (result.cancelled) {
    return {
      tone: "warning",
      title: "Export cancelled",
      detail: "No file was written.",
      errors: [],
    };
  }
  return {
    tone: "success",
    title: "Export complete",
    detail: `${count(result.rows_exported, "row")} in ${seconds(result.duration_ms)}, saved to ${result.file_path}`,
    errors: [],
  };
}

export function summarizeImport(
  result: ImportResult,
  unit: "row" | "statement",
  /** The import was told to stop at the first problem */
  stopOnError: boolean,
): TransferSummary {
  const { rows_imported, rows_failed, errors, cancelled, rolled_back } = result;
  const verb = unit === "row" ? "imported" : "run";
  const done = `${count(rows_imported, unit)} ${verb}`;
  const undone = "Nothing was changed: the whole import was undone.";
  const failed = rows_failed > 0 || errors.length > 0;

  if (cancelled) {
    return {
      tone: "warning",
      title: "Import cancelled",
      detail: rolled_back
        ? undone
        : rows_imported === 0
          ? "Nothing was changed."
          : `${done} before that. They stay in the database.`,
      errors,
    };
  }
  if (!failed) {
    return {
      tone: "success",
      title: "Import complete",
      detail: `${done} in ${seconds(result.duration_ms)}.`,
      errors,
    };
  }
  if (rolled_back) return { tone: "error", title: "Import failed", detail: undone, errors };
  if (rows_imported === 0) {
    return {
      tone: "error",
      title: "Import failed",
      detail: `Nothing was ${verb}. ${count(rows_failed, unit)} failed.`,
      errors,
    };
  }
  if (stopOnError) {
    return {
      tone: "error",
      title: "Import stopped at an error",
      detail: `${done} before it. They stay in the database.`,
      errors,
    };
  }
  return {
    tone: "warning",
    title: "Imported with errors",
    detail: `${done}, ${rows_failed.toLocaleString()} failed and skipped.`,
    errors,
  };
}

export function TransferProgress({
  label,
  progress,
  cancelling,
}: {
  label: string;
  progress: Progress | null;
  cancelling: boolean;
}) {
  const total = progress?.total ?? null;
  const percent =
    progress && total ? Math.min(100, Math.round((progress.done / total) * 100)) : null;
  return (
    <div role="status" className="space-y-2 py-2">
      <div className="flex items-center gap-2 text-sm">
        <Loader2 className="h-4 w-4 animate-spin text-primary" />
        {cancelling ? "Cancelling..." : label}
      </div>
      {percent !== null && (
        <div className="h-1.5 overflow-hidden rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-primary transition-[width] duration-200"
            style={{ width: `${percent}%` }}
          />
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {progress
          ? `${progress.done.toLocaleString()}${total === null ? "" : ` of ${total.toLocaleString()}`} ${progress.unit}`
          : "Starting..."}
      </p>
    </div>
  );
}

const TONES = {
  success: { icon: CheckCircle2, color: "text-green-500" },
  warning: { icon: AlertCircle, color: "text-yellow-500" },
  error: { icon: XCircle, color: "text-destructive" },
};

export function TransferResult({ summary }: { summary: TransferSummary }) {
  const { icon: Icon, color } = TONES[summary.tone];
  return (
    <div className="space-y-3 py-2">
      <div className="flex items-start gap-2">
        <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", color)} />
        <div className="min-w-0 space-y-0.5">
          <p className="text-sm font-medium">{summary.title}</p>
          <p className="break-words text-xs text-muted-foreground">{summary.detail}</p>
        </div>
      </div>
      {summary.errors.length > 0 && (
        <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg bg-destructive/10 p-2 text-xs">
          {summary.errors.map((error, i) => (
            <p key={i} className="break-words text-muted-foreground">
              {error}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

/** The transfer could not run, or was cut off */
export function TransferError({ title, error }: { title: string; error: string }) {
  return (
    <div role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs">
      <p className="font-medium text-destructive">{title}</p>
      <p className="mt-0.5 break-words text-muted-foreground">{error}</p>
    </div>
  );
}

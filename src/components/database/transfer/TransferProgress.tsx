import { motion } from "framer-motion";
import { CircleAlert, CircleCheck, CircleX } from "lucide-react";
import { ProgressBar } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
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

/** Such as "1,200 of 5,000 rows" */
export const progressText = ({ done, total, unit }: Progress) =>
  `${done.toLocaleString()}${total === null ? "" : ` of ${total.toLocaleString()}`} ${unit}`;

export function TransferProgress({
  label,
  progress,
  cancelling,
  canHide,
}: {
  label: string;
  progress: Progress | null;
  cancelling: boolean;
  canHide: boolean;
}) {
  const value = progress?.total ? Math.min(1, progress.done / progress.total) : undefined;
  return (
    <div role="status" className="space-y-3 rounded-2xl bg-well p-4">
      <div className="flex items-center gap-2.5 text-sm font-semibold">
        <Spinner className="text-primary" />
        <span className="min-w-0 flex-1 truncate">{cancelling ? "Stopping" : label}</span>
        {value !== undefined && (
          <span className="font-display tabular-nums">{Math.floor(value * 100)}%</span>
        )}
      </div>
      <ProgressBar value={value} label={label} />
      <p className="text-xs text-muted-foreground tabular-nums">
        {progress ? progressText(progress) : "Starting"}
      </p>
      {canHide && !cancelling && (
        <p className="text-xs text-muted-foreground">
          You can hide this. It goes on, and the top of the window shows how far it is.
        </p>
      )}
    </div>
  );
}

const TONES = {
  success: { icon: CircleCheck, color: "bg-success-soft text-success-ink" },
  warning: { icon: CircleAlert, color: "bg-warning-soft text-warning-ink" },
  error: { icon: CircleX, color: "bg-danger-soft text-danger-ink" },
};

export function TransferResult({ summary }: { summary: TransferSummary }) {
  const { icon: Icon, color } = TONES[summary.tone];
  return (
    <div role={summary.tone === "error" ? "alert" : "status"} className="space-y-3">
      <div className="flex items-start gap-3">
        <motion.span
          initial={{ scale: 0.4 }}
          animate={{ scale: 1 }}
          transition={{ type: "spring", stiffness: 480, damping: 18 }}
          className={cn("grid size-10 shrink-0 place-items-center rounded-2xl", color)}
        >
          <Icon className="size-5" />
        </motion.span>
        <div className="min-w-0 space-y-0.5">
          <p className="text-sm font-semibold">{summary.title}</p>
          <p className="text-[13px] break-words text-ink-2">{summary.detail}</p>
        </div>
      </div>
      {summary.errors.length > 0 && (
        <div className="max-h-48 space-y-1 overflow-y-auto rounded-2xl bg-well p-3 text-xs">
          {summary.errors.map((error, i) => (
            <p key={i} className="break-words text-ink-2">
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
    <div role="alert" className="rounded-2xl bg-danger-soft px-4 py-3 text-[13px]">
      <p className="font-semibold text-danger-ink">{title}</p>
      <p className="mt-0.5 break-words text-ink-2">{error}</p>
    </div>
  );
}

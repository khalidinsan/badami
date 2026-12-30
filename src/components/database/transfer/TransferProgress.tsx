import { CircleAlert, CircleCheck, CircleX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Plate } from "@/components/ui/plate";
import { ProgressBar } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import type { ExportResult, ImportResult, TransferProgress as Progress } from "@/lib/dbApi";
import { DbDialog } from "../DbDialog";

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
      title: "Export stopped",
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
  const undone = "Nothing was added. The whole import was undone.";
  const failed = rows_failed > 0 || errors.length > 0;

  if (cancelled) {
    return {
      tone: "warning",
      title: "Import stopped",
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

/** The dialog while a transfer runs. */
export function TransferRunning({
  kind,
  title,
  progress,
  cancelling,
  cancelError,
  onCancel,
  onHide,
}: {
  kind: "import" | "export";
  title: string;
  progress: Progress | null;
  cancelling: boolean;
  cancelError: string | null;
  onCancel: () => void;
  /** Missing when it can't go on by itself */
  onHide?: () => void;
}) {
  const value = progress?.total ? Math.min(1, progress.done / progress.total) : undefined;
  return (
    <DbDialog
      title={cancelling ? "Stopping" : title}
      description={
        <span role="status" className="tabular-nums">
          {progress ? progressText(progress) : "Starting"}
        </span>
      }
      icon={<Plate icon={<Spinner className="size-5" />} size="md" />}
      busy={!onHide}
      onClose={onHide ?? (() => {})}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel} loading={cancelling}>
            {cancelling ? "Stopping" : `Stop ${kind}`}
          </Button>
          {onHide && (
            <Button variant="secondary" onClick={onHide}>
              Hide
            </Button>
          )}
        </>
      }
    >
      <div className="flex items-center gap-3">
        <ProgressBar value={value} label={title} className="flex-1" />
        {value !== undefined && (
          <span className="font-display text-[17px] font-semibold tabular-nums">{Math.floor(value * 100)}%</span>
        )}
      </div>
      {cancelError && <Notice title={`Couldn't stop the ${kind}`}>{cancelError}</Notice>}
      {onHide && !cancelling && (
        <p className="text-xs text-muted-foreground">
          You can hide this. It goes on, and the top of the window shows how far it is.
        </p>
      )}
    </DbDialog>
  );
}

const TONES = {
  success: { icon: CircleCheck, tone: "success" },
  warning: { icon: CircleAlert, tone: "warning" },
  error: { icon: CircleX, tone: "danger" },
} as const;

/** The dialog when a transfer is over. */
export function TransferEnd({
  summary,
  onBack,
  onClose,
}: {
  summary: TransferSummary;
  onBack: () => void;
  onClose: () => void;
}) {
  const { icon, tone } = TONES[summary.tone];
  return (
    <DbDialog
      title={summary.title}
      description={
        <span role={summary.tone === "error" ? "alert" : "status"} className="[overflow-wrap:anywhere]">
          {summary.detail}
        </span>
      }
      icon={<Plate icon={icon} tone={tone} size="md" className="motion-mark" />}
      onClose={onClose}
      footer={
        <>
          {summary.tone !== "success" && (
            <Button variant="ghost" onClick={onBack}>
              Back to the form
            </Button>
          )}
          <Button onClick={onClose}>Close</Button>
        </>
      }
    >
      {summary.errors.length > 0 && (
        <div className="max-h-56 space-y-1 overflow-y-auto rounded-2xl bg-well px-4 py-3 font-mono text-xs">
          {summary.errors.map((error, i) => (
            <p key={i} className="text-ink-2 [overflow-wrap:anywhere] select-text">
              {error}
            </p>
          ))}
        </div>
      )}
    </DbDialog>
  );
}

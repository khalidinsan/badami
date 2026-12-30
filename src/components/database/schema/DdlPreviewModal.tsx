import { AlertTriangle, Copy, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { joinStatements } from "@/lib/ddlGenerator";
import { copyText } from "../copyText";
import { DbDialog } from "../DbDialog";

interface DdlPreviewModalProps {
  /** Statements that have not run yet */
  statements: string[];
  /** Name of the dangerous action, such as "Drop column". Absent for additions. */
  destructiveLabel?: string;
  /** Where the statements run */
  target: string;
  running: boolean;
  /** Why the first of `statements` failed */
  error: string | null;
  onExecute: () => void;
  onClose: () => void;
}

export function DdlPreviewModal({
  statements,
  destructiveLabel,
  target,
  running,
  error,
  onExecute,
  onClose,
}: DdlPreviewModalProps) {
  const sql = joinStatements(statements);
  return (
    <DbDialog
      title={destructiveLabel ? `${destructiveLabel}?` : "Review changes"}
      icon={destructiveLabel && <AlertTriangle className="size-5 text-danger" />}
      busy={running}
      onClose={onClose}
      className="sm:max-w-xl"
      footer={
        <>
          <Button
            variant="ghost"
            size="sm"
            className="mr-auto"
            onClick={() => void copyText(sql, "SQL copied")}
          >
            <Copy />
            Copy
          </Button>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={running}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant={destructiveLabel ? "destructive" : "default"}
            onClick={onExecute}
            loading={running}
          >
            <Play />
            {running ? "Running" : (destructiveLabel ?? "Execute")}
          </Button>
        </>
      }
    >
      <p className="text-[13px] text-ink-2">
        {destructiveLabel
          ? `This runs on ${target} and can't be undone.`
          : `This runs on ${target}, one statement at a time.`}
      </p>
      <DdlError error={error} />
      <SqlBlock>{sql}</SqlBlock>
    </DbDialog>
  );
}

export function SqlBlock({ children }: { children: string }) {
  return (
    <pre className="bg-console rounded-2xl p-4 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-[#dce6ff]">
      {children}
    </pre>
  );
}

export function DdlError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <div role="alert" className="rounded-2xl bg-danger-soft px-4 py-3 text-[13px]">
      <p className="font-semibold text-danger-ink">
        This couldn't finish. Statements that already ran are no longer listed below.
      </p>
      <p className="mt-0.5 break-words text-ink-2">{error}</p>
    </div>
  );
}

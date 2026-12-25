import { AlertTriangle, Copy, Loader2, Play } from "lucide-react";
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
      icon={destructiveLabel && <AlertTriangle className="h-4 w-4 text-destructive" />}
      busy={running}
      onClose={onClose}
      className="sm:max-w-xl"
      footer={
        <>
          <Button
            variant="ghost"
            size="sm"
            className="gap-1 text-xs"
            onClick={() => void copyText(sql, "SQL copied")}
          >
            <Copy className="h-3.5 w-3.5" />
            Copy
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="text-xs"
            onClick={onClose}
            disabled={running}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            variant={destructiveLabel ? "destructive" : "default"}
            className="gap-1 text-xs"
            onClick={onExecute}
            disabled={running}
          >
            {running ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            {running ? "Running..." : (destructiveLabel ?? "Execute")}
          </Button>
        </>
      }
    >
      <p className="text-xs text-muted-foreground">
        {destructiveLabel
          ? `This runs on ${target} and can't be undone.`
          : `This runs on ${target}, one statement at a time.`}
      </p>
      <DdlError error={error} />
      <pre className="whitespace-pre-wrap break-words rounded-lg bg-muted p-3 font-mono text-xs leading-relaxed text-foreground">
        {sql}
      </pre>
    </DbDialog>
  );
}

export function DdlError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <div role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs">
      <p className="font-medium text-destructive">
        This couldn't finish. Statements that already ran are no longer listed below.
      </p>
      <p className="mt-0.5 break-words text-muted-foreground">{error}</p>
    </div>
  );
}

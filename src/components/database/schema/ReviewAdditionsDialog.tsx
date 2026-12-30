import { ListChecks } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Notice } from "@/components/ui/notice";
import { joinStatements } from "@/lib/ddlGenerator";
import { DbDialog } from "../DbDialog";
import { SqlBlock } from "../SqlBlock";

/** The exact SQL of the additions, before it runs. */
export function ReviewAdditionsDialog({
  statements,
  target,
  running,
  error,
  onSave,
  onClose,
}: {
  /** Statements that have not run yet */
  statements: string[];
  /** Where they run */
  target: string;
  running: boolean;
  /** Why the first of `statements` failed */
  error: string | null;
  onSave: () => void;
  onClose: () => void;
}) {
  const sql = joinStatements(statements);
  const count = statements.length === 1 ? "1 addition" : `${statements.length} additions`;
  return (
    <DbDialog
      title="Review and save"
      description={`This SQL runs on ${target}, one statement at a time.`}
      icon={ListChecks}
      busy={running}
      onClose={onClose}
      left={
        <CopyButton text={sql} label="Copy SQL" size="default" className="text-blue-ink hover:text-blue-ink">
          Copy SQL
        </CopyButton>
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={running}>
            Cancel
          </Button>
          <Button onClick={onSave} loading={running}>
            {running ? "Saving" : `Save ${count}`}
          </Button>
        </>
      }
    >
      {error && (
        <Notice title="This couldn't finish. Only what's left is shown below." raw={error} />
      )}
      <SqlBlock>{sql}</SqlBlock>
    </DbDialog>
  );
}

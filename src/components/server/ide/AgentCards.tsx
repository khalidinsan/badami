import { useMemo } from "react";
import { motion } from "framer-motion";
import { Check, CircleAlert, FileCode, FilePlus, Terminal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { baseName } from "@/stores/ideStore";
import type { AgentApproval, AgentEdit } from "@/stores/ideAgentStore";
import { useIdeSession } from "./ideSession";
import { lineDiff } from "./lineDiff";

const card = "rounded-2xl bg-well p-3 text-[13px]";
const code =
  "overflow-auto whitespace-pre-wrap break-all rounded-xl bg-console p-2.5 font-mono text-[11px] text-[#dce6ff]";
const appear = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0 },
  transition: { type: "spring", stiffness: 420, damping: 34 },
} as const;

/** Waiting for an answer stands out, so that it isn't missed. */
function CardIcon({ icon: Icon, waiting }: { icon: typeof Terminal; waiting: boolean }) {
  return (
    <span
      className={cn(
        "grid size-7 shrink-0 place-items-center rounded-lg transition-colors",
        waiting ? "bg-almond-soft text-almond-ink" : "bg-blue-soft text-blue-ink",
      )}
    >
      <Icon className="size-4" />
    </span>
  );
}

const APPROVAL_STATUS: Record<Exclude<AgentApproval["status"], "pending">, string> = {
  running: "Running",
  done: "Done",
  failed: "Failed",
  rejected: "Rejected. Nothing was changed.",
  stopped: "Stopped",
};

interface ApprovalCardProps {
  approval: AgentApproval;
  onAnswer: (approved: boolean) => void;
  onAllowCommands: () => void;
}

/** A command or new file: what exactly will happen, the user's answer, and the result. */
export function ApprovalCard({ approval, onAnswer, onAllowCommands }: ApprovalCardProps) {
  const session = useIdeSession();
  const { kind, status, text, target, output } = approval;
  const isCommand = kind === "command";
  const Icon = isCommand ? Terminal : FilePlus;

  return (
    <motion.div {...appear} className={card}>
      <div className="mb-1.5 flex items-center gap-2 font-semibold">
        <CardIcon icon={Icon} waiting={status === "pending"} />
        {status === "pending"
          ? isCommand
            ? "Run this command?"
            : "Create this file?"
          : isCommand
            ? "Command"
            : "New file"}
      </div>
      <p className="mb-2 text-xs break-all text-ink-2">
        {isCommand ? `In ${target}` : target} on {session.serverName()}
      </p>
      <pre className={cn(code, "max-h-48")}>{text || "(empty file)"}</pre>
      {output && <pre className={cn(code, "mt-2 max-h-64 text-[#8fa3d1]")}>{output}</pre>}
      {status === "pending" ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <Button size="sm" onClick={() => onAnswer(true)}>
            {isCommand ? "Run" : "Create"}
          </Button>
          <Button size="sm" variant="outline" onClick={() => onAnswer(false)}>
            Reject
          </Button>
          {isCommand && (
            <Button size="sm" variant="ghost" onClick={onAllowCommands}>
              Allow commands for this session
            </Button>
          )}
        </div>
      ) : (
        <p
          role="status"
          className={cn(
            "mt-2 flex items-center gap-1.5 text-xs",
            status === "failed"
              ? "text-danger-ink"
              : status === "done"
                ? "text-success-ink"
                : status === "running"
                  ? "text-blue-ink"
                  : "text-muted-foreground",
          )}
        >
          {status === "running" && <Spinner className="size-3.5" />}
          {status === "done" && <Check className="size-3.5" />}
          {status === "failed" && <CircleAlert className="size-3.5" />}
          {APPROVAL_STATUS[status]}
        </p>
      )}
    </motion.div>
  );
}

const EDIT_STATUS: Record<Exclude<AgentEdit["status"], "pending" | "applying">, string> = {
  applied: "Applied to the editor. Review it, then save the file.",
  dismissed: "Dismissed",
  outdated:
    "Not applied: the file changed after this edit was proposed. Ask the agent to try again.",
};

const DIFF_STYLE = {
  added: { sign: "+", className: "text-[#7de6be]" },
  removed: { sign: "-", className: "text-[#ffa3a6]" },
  same: { sign: " ", className: "text-[#8fa3d1]" },
  gap: { sign: "...", className: "text-[#8fa3d1]" },
};

interface EditCardProps {
  edit: AgentEdit;
  onApply: () => void;
  onDismiss: () => void;
}

/** A proposed edit, compared with the file the agent worked from. */
export function EditCard({ edit, onApply, onDismiss }: EditCardProps) {
  const { status, error } = edit;
  const diff = useMemo(() => lineDiff(edit.base, edit.content), [edit.base, edit.content]);
  const open = status === "pending" || status === "applying";

  return (
    <motion.div {...appear} className={card}>
      <div className="mb-1.5 flex items-center gap-2 font-semibold" title={edit.path}>
        <CardIcon icon={FileCode} waiting={status === "pending"} />
        <span className="truncate">{baseName(edit.path)}</span>
      </div>
      {edit.description && <p className="mb-2 text-xs text-ink-2">{edit.description}</p>}
      <div className={cn(code, "leading-4", open ? "max-h-64" : "max-h-24")}>
        {diff.map((line, i) => (
          <div key={i} className={DIFF_STYLE[line.type].className}>
            {DIFF_STYLE[line.type].sign} {line.text}
          </div>
        ))}
        {diff.length === 0 && <div className="text-[#8fa3d1]">Only line endings change</div>}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-xs text-danger-ink">
          Couldn't apply the edit. {error}
        </p>
      )}
      {open ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <Button size="sm" loading={status === "applying"} onClick={onApply}>
            {status === "applying" ? "Applying" : "Apply"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={status === "applying"}
            onClick={onDismiss}
          >
            Dismiss
          </Button>
          <span className="text-[11px] text-muted-foreground">You save the file yourself.</span>
        </div>
      ) : (
        <p
          role="status"
          className={cn(
            "mt-2 flex items-start gap-1.5 text-xs",
            status === "outdated"
              ? "text-warning-ink"
              : status === "applied"
                ? "text-success-ink"
                : "text-muted-foreground",
          )}
        >
          {status === "applied" && <Check className="mt-0.5 size-3.5 shrink-0" />}
          {status === "outdated" && <CircleAlert className="mt-0.5 size-3.5 shrink-0" />}
          {EDIT_STATUS[status]}
        </p>
      )}
    </motion.div>
  );
}

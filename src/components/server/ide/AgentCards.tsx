import { useMemo, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Ban, Check, CircleAlert, CircleStop, FileCode, FilePlus, Terminal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EASE_OUT } from "@/components/ui/motion";
import { Plate } from "@/components/ui/plate";
import { Spinner } from "@/components/ui/spinner";
import { Tip } from "@/components/ui/tooltip";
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
  transition: { duration: 0.26, ease: EASE_OUT },
} as const;

/** Waiting for an answer stands out, so that it isn't missed. */
function CardHead({
  icon,
  waiting,
  title,
  children,
}: {
  icon: typeof Terminal;
  waiting: boolean;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="mb-2.5 flex items-start gap-2.5">
      <Plate icon={icon} tone={waiting ? "almond" : "blue"} className="transition-colors duration-200" />
      <div className="min-w-0 self-center">
        <p className="font-semibold break-words">{title}</p>
        {children && <p className="text-xs [overflow-wrap:anywhere] text-ink-2">{children}</p>}
      </div>
    </div>
  );
}

/** The buttons fade into one line with the answer. The place keeps its height meanwhile. */
function Answer({ open, buttons, children }: { open: boolean; buttons: ReactNode; children: ReactNode }) {
  return (
    <div className="mt-2.5 grid grid-cols-1 *:[grid-area:1/1]">
      <AnimatePresence initial={false}>
        <motion.div
          key={open ? "buttons" : "answer"}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: "none" }}
          transition={{ duration: 0.2, ease: "easeOut" }}
          className="flex flex-wrap items-center gap-1.5 self-start"
        >
          {open ? buttons : children}
        </motion.div>
      </AnimatePresence>
    </div>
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
      <CardHead
        icon={Icon}
        waiting={status === "pending"}
        title={
          status === "pending"
            ? isCommand
              ? "Run this command?"
              : "Create this file?"
            : isCommand
              ? "Command"
              : "New file"
        }
      >
        {isCommand ? `In ${target}` : target}, on {session.serverName()}
      </CardHead>
      <pre className={cn(code, "max-h-48")}>{text || "(empty file)"}</pre>
      {output && <pre className={cn(code, "mt-2 max-h-64 text-[#8fa3d1]")}>{output}</pre>}
      <Answer
        open={status === "pending"}
        buttons={
          <>
            <Button size="sm" onClick={() => onAnswer(true)}>
              {isCommand ? "Run" : "Create"}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => onAnswer(false)}>
              Reject
            </Button>
            {isCommand && (
              <Tip label="Allow commands for this session">
                <Button size="sm" variant="ghost" aria-label="Allow commands for this session" onClick={onAllowCommands}>
                  Allow for this session
                </Button>
              </Tip>
            )}
          </>
        }
      >
        {status !== "pending" && (
          <p
            role="status"
            className={cn(
              "flex items-center gap-1.5 text-xs font-medium",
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
            {status === "done" && <Check className="motion-mark size-3.5" />}
            {status === "failed" && <CircleAlert className="size-3.5" />}
            {status === "rejected" && <Ban className="size-3.5" />}
            {status === "stopped" && <CircleStop className="size-3.5" />}
            {APPROVAL_STATUS[status]}
          </p>
        )}
      </Answer>
    </motion.div>
  );
}

const EDIT_STATUS: Record<Exclude<AgentEdit["status"], "pending" | "applying">, string> = {
  applied: "Applied to the editor. Review it, then save the file.",
  dismissed: "Dismissed",
  outdated:
    "Not applied: the file changed since. Ask the agent to try again.",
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
      <CardHead
        icon={FileCode}
        waiting={open}
        title={open ? `Change ${baseName(edit.path)}?` : baseName(edit.path)}
      >
        {edit.description || edit.path}
      </CardHead>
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
      <Answer
        open={open}
        buttons={
          <>
            <Button size="sm" loading={status === "applying"} onClick={onApply}>
              {status === "applying" ? "Applying" : "Apply"}
            </Button>
            <Button size="sm" variant="secondary" disabled={status === "applying"} onClick={onDismiss}>
              Dismiss
            </Button>
            <span className="pl-1 text-xs text-muted-foreground">You save the file yourself.</span>
          </>
        }
      >
        {!open && (
          <p
            role="status"
            className={cn(
              "flex items-start gap-1.5 text-xs font-medium",
              status === "outdated"
                ? "text-warning-ink"
                : status === "applied"
                  ? "text-success-ink"
                  : "text-muted-foreground",
            )}
          >
            {status === "applied" && <Check className="motion-mark mt-px size-3.5 shrink-0" />}
            {status === "outdated" && <CircleAlert className="mt-px size-3.5 shrink-0" />}
            {status === "dismissed" && <Ban className="mt-px size-3.5 shrink-0" />}
            {EDIT_STATUS[status]}
          </p>
        )}
      </Answer>
    </motion.div>
  );
}

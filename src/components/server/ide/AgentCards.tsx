import { useMemo } from "react";
import { Check, FileCode, FilePlus, Loader2, Terminal } from "lucide-react";
import { cn } from "@/lib/utils";
import { baseName } from "@/stores/ideStore";
import type { AgentApproval, AgentEdit } from "@/stores/ideAgentStore";
import { useIdeSession } from "./ideSession";
import { lineDiff } from "./lineDiff";

const card = "rounded-lg border border-[#4c4c4c] bg-[#1e1e1e] p-3 text-xs";
const primary =
  "flex items-center gap-1 rounded bg-[#238636] px-2 py-1 text-white hover:bg-[#2ea043]";
const secondary = "rounded bg-[#3c3c3c] px-2 py-1 text-[#ccc] hover:bg-[#4c4c4c]";
const code =
  "overflow-auto whitespace-pre-wrap break-all rounded border border-[#333] bg-[#1a1a1a] p-2 font-mono text-[11px]";

const APPROVAL_STATUS: Record<Exclude<AgentApproval["status"], "pending">, string> = {
  running: "Running...",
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
    <div className={card}>
      <div className="mb-1 flex items-center gap-2 font-medium text-[#569cd6]">
        <Icon className="h-3.5 w-3.5 shrink-0" />
        {status === "pending"
          ? isCommand
            ? "Run this command?"
            : "Create this file?"
          : isCommand
            ? "Command"
            : "New file"}
      </div>
      <p className="mb-2 break-all text-[11px] text-[#aaa]">
        {isCommand ? `In ${target}` : target} on {session.serverName()}
      </p>
      <pre className={cn(code, "max-h-48 text-[#d4d4d4]")}>{text || "(empty file)"}</pre>
      {output && <pre className={cn(code, "mt-2 max-h-64 text-[#aaa]")}>{output}</pre>}
      {status === "pending" ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button className={primary} onClick={() => onAnswer(true)}>
            {isCommand ? "Run" : "Create"}
          </button>
          <button className={secondary} onClick={() => onAnswer(false)}>
            Reject
          </button>
          {isCommand && (
            <button
              className="rounded px-2 py-1 text-[11px] text-[#aaa] hover:bg-[#3c3c3c] hover:text-white"
              onClick={onAllowCommands}
            >
              Allow commands for this session
            </button>
          )}
        </div>
      ) : (
        <p
          role="status"
          className={cn(
            "mt-2 flex items-center gap-1 text-[11px]",
            status === "failed" ? "text-[#f48771]" : "text-[#888]",
          )}
        >
          {status === "running" && <Loader2 className="h-3 w-3 animate-spin" />}
          {status === "done" && <Check className="h-3 w-3" />}
          {APPROVAL_STATUS[status]}
        </p>
      )}
    </div>
  );
}

const EDIT_STATUS: Record<Exclude<AgentEdit["status"], "pending" | "applying">, string> = {
  applied: "Applied to the editor. Review it, then save the file.",
  dismissed: "Dismissed",
  outdated:
    "Not applied: the file changed after this edit was proposed. Ask the agent to try again.",
};

const DIFF_STYLE = {
  added: { sign: "+", className: "text-[#4ec9b0]" },
  removed: { sign: "-", className: "text-[#f48771]" },
  same: { sign: " ", className: "text-[#888]" },
  gap: { sign: "...", className: "text-[#666]" },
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
    <div className={card}>
      <div className="mb-1 flex items-center gap-2 font-medium text-[#569cd6]" title={edit.path}>
        <FileCode className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{baseName(edit.path)}</span>
      </div>
      {edit.description && <p className="mb-2 text-[#aaa]">{edit.description}</p>}
      <div className={cn(code, "leading-4", open ? "max-h-64" : "max-h-24")}>
        {diff.map((line, i) => (
          <div key={i} className={DIFF_STYLE[line.type].className}>
            {DIFF_STYLE[line.type].sign} {line.text}
          </div>
        ))}
        {diff.length === 0 && <div className="text-[#888]">Only line endings change</div>}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-[11px] text-[#f48771]">
          Couldn't apply the edit. {error}
        </p>
      )}
      {open ? (
        <div className="mt-2 flex items-center gap-2">
          <button
            className={cn(primary, "disabled:opacity-60")}
            disabled={status === "applying"}
            onClick={onApply}
          >
            {status === "applying" && <Loader2 className="h-3 w-3 animate-spin" />}
            Apply
          </button>
          <button
            className={cn(secondary, "disabled:opacity-60")}
            disabled={status === "applying"}
            onClick={onDismiss}
          >
            Dismiss
          </button>
          <span className="text-[10px] text-[#888]">You save the file yourself.</span>
        </div>
      ) : (
        <p
          role="status"
          className={cn(
            "mt-2 text-[11px]",
            status === "outdated" ? "text-[#f48771]" : "text-[#888]",
          )}
        >
          {EDIT_STATUS[status]}
        </p>
      )}
    </div>
  );
}

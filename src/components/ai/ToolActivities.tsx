import { useState } from "react";
import { ArrowUpRight, Ban, Check, CircleAlert, CircleHelp, Loader2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ToolActivity } from "@/lib/aiChat";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useAiChatStore } from "@/stores/aiChatStore";
import { ApprovalCard, type ApprovalAnswer } from "./ApprovalCard";
import { useComposerId } from "./Composer";
import { showItem } from "./ItemLink";

/** What the assistant did in one turn, below its text. */
export function ToolActivities({
  chatId,
  activities,
}: {
  chatId: string;
  activities: ToolActivity[];
}) {
  // Steps that only read something share one line.
  const plain = activities.filter((a) => a.status === "done" && !a.change);
  const counts = new Map<string, number>();
  for (const { label } of plain) counts.set(label, (counts.get(label) ?? 0) + 1);

  return (
    <div className="ml-10 space-y-1.5">
      {plain.length > 0 && (
        <p className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
          <Check className="mt-0.5 h-3 w-3 shrink-0" aria-label="Done" />
          <span>
            {[...counts].map(([label, n]) => (n > 1 ? `${label} (${n}×)` : label)).join(" · ")}
          </span>
        </p>
      )}
      {activities.map((activity) =>
        activity.change ? (
          <ChangeCard key={activity.callId} chatId={chatId} activity={activity} />
        ) : (
          activity.status !== "done" && (
            <ActivityRow key={activity.callId} chatId={chatId} activity={activity} />
          )
        ),
      )}
    </div>
  );
}

const STATES = {
  running: { icon: Loader2, text: "", color: "animate-spin text-primary" },
  waiting: { icon: CircleHelp, text: "waiting for your answer", color: "text-amber-500" },
  failed: { icon: CircleAlert, text: "failed", color: "text-destructive" },
  rejected: { icon: Ban, text: "you refused", color: "" },
  stopped: { icon: Ban, text: "stopped", color: "" },
};

function ActivityRow({ chatId, activity }: { chatId: string; activity: ToolActivity }) {
  const { callId, status, label, error } = activity;
  const approval = useAiChatStore((s) => {
    const pending = status === "waiting" ? s.chats[chatId]?.run?.approval : null;
    return pending?.callId === callId ? pending.approval : null;
  });
  const composerId = useComposerId(chatId);
  if (status === "done") return null;
  const { icon: Icon, text, color } = STATES[status];

  const handleAnswer = (answer: ApprovalAnswer) => {
    useAiChatStore.getState().answerApproval(chatId, answer);
    // The focused button is about to disappear.
    document.getElementById(composerId)?.focus();
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
        <Icon className={cn("mt-0.5 h-3 w-3 shrink-0", color)} aria-hidden />
        <div className="min-w-0">
          <p>
            {label}
            {status === "running" ? "..." : `: ${text}`}
          </p>
          {status === "failed" && error && (
            <p className="line-clamp-2 break-words opacity-80" title={error}>
              {error}
            </p>
          )}
        </div>
      </div>
      {approval && <ApprovalCard key={callId} approval={approval} onAnswer={handleAnswer} />}
    </div>
  );
}

function ChangeCard({ chatId, activity }: { chatId: string; activity: ToolActivity }) {
  const { callId, change, canUndo, undo } = activity;
  const [error, setError] = useState<string | null>(null);
  if (!change) return null;
  const { summary, item } = change;
  const undone = undo === "undone";

  const handleUndo = async () => {
    setError(null);
    try {
      await useAiChatStore.getState().undoChange(chatId, callId);
    } catch (err) {
      console.error("Couldn't undo an AI change", err);
      setError(errorText(err));
    }
  };

  return (
    <div className="max-w-[calc(80%+2.5rem)] rounded-lg border border-border/60 bg-card px-3 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <p
          className={cn(
            "flex min-w-[160px] flex-1 items-start gap-2 text-xs",
            undone && "text-muted-foreground",
          )}
        >
          {undone ? (
            <Undo2 className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
          ) : (
            <Check className="mt-0.5 h-3 w-3 shrink-0 text-green-500" aria-hidden />
          )}
          <span className={cn("min-w-0 break-words", undone && "line-through")}>{summary}</span>
        </p>
        <div className="flex items-center gap-1" role="status">
          {undone && <span className="text-[11px] text-muted-foreground">Undone</span>}
        </div>
        {!undone && (
          <div className="flex items-center gap-1">
            {item && (
              <Button
                size="xs"
                variant="ghost"
                onClick={() => void showItem(item)}
                aria-label={`Open ${item.title}`}
              >
                <ArrowUpRight />
                Open
              </Button>
            )}
            {canUndo && (
              <Button size="xs" variant="ghost" onClick={handleUndo} disabled={undo === "undoing"}>
                {undo === "undoing" ? <Loader2 className="animate-spin" /> : <Undo2 />}
                {undo === "undoing" ? "Undoing..." : error ? "Try again" : "Undo"}
              </Button>
            )}
          </div>
        )}
      </div>
      {error && !undone && (
        <p role="alert" className="mt-1 break-words text-xs text-destructive">
          Couldn't undo: {error}
        </p>
      )}
    </div>
  );
}

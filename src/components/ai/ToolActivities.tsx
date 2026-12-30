import { useEffect, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Ban, Check, ChevronDown, CircleAlert, ShieldAlert, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapse, EASE_LEAVE, EASE_OUT, ListRow } from "@/components/ui/motion";
import { Spinner } from "@/components/ui/spinner";
import type { ToolActivity } from "@/lib/aiChat";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useAiChatStore } from "@/stores/aiChatStore";
import { ApprovalCard, type ApprovalAnswer } from "./ApprovalCard";
import { useComposerId } from "./Composer";
import { showItem } from "./ItemLink";
import { doneLabel, toolIcon } from "./toolLook";

/** More finished lines than this fold into one */
const MAX_LINES = 4;

interface Line {
  activity: ToolActivity;
  /** How often the same step was done */
  count: number;
}

/** A step that only read something */
const isPlain = ({ status, change }: ToolActivity) => status === "done" && !change;

/** What the assistant did in one turn, below its text. */
export function ToolActivities({
  chatId,
  activities,
}: {
  chatId: string;
  activities: ToolActivity[];
}) {
  const [expanded, setExpanded] = useState(false);
  const pending = useAiChatStore((s) => {
    const approval = s.chats[chatId]?.run?.approval;
    return approval && activities.some((a) => a.callId === approval.callId) ? approval : null;
  });
  const composerId = useComposerId(chatId);

  // The same plain steps share one line.
  const lines: Line[] = [];
  const plain = new Map<string, Line>();
  for (const activity of activities) {
    if (activity.callId === pending?.callId) continue; // its card says it all
    const same = isPlain(activity) ? plain.get(activity.label) : undefined;
    if (same) {
      same.count++;
      continue;
    }
    const line = { activity, count: 1 };
    lines.push(line);
    if (isPlain(activity)) plain.set(activity.label, line);
  }

  const folds = plain.size > MAX_LINES;
  const inFold = folds ? lines.filter((l) => isPlain(l.activity)) : [];
  const shown = folds ? lines.filter((l) => !isPlain(l.activity)) : lines;
  let steps = 0;
  for (const { count } of plain.values()) steps += count;

  const handleAnswer = (answer: ApprovalAnswer) => {
    useAiChatStore.getState().answerApproval(chatId, answer);
    // The focused button is about to disappear.
    document.getElementById(composerId)?.focus();
  };

  return (
    <div className="space-y-2.5">
      {lines.length > 0 && (
        <div className="surface-card p-1.5">
          {folds && (
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
              className="flex w-full items-center gap-2.5 rounded-xl p-1.5 text-left text-[13px] font-medium transition-colors outline-none hover:bg-well focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-blue-soft text-blue-ink">
                <Check className="size-3.5" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">{steps} steps done</span>
              <span className="text-xs font-semibold text-blue-ink">{expanded ? "Hide" : "Show"}</span>
              <ChevronDown
                className={cn(
                  "mr-1 size-3.5 text-blue-ink transition-transform duration-200 ease-out-quint",
                  expanded && "rotate-180",
                )}
                aria-hidden
              />
            </button>
          )}
          <Collapse open={expanded && folds}>
            {inFold.map(({ activity, count }) => (
              <ActivityLine key={activity.callId} chatId={chatId} activity={activity} count={count} />
            ))}
          </Collapse>
          <AnimatePresence initial={false}>
            {shown.map(({ activity, count }) => (
              <ListRow key={activity.callId}>
                <ActivityLine chatId={chatId} activity={activity} count={count} />
              </ListRow>
            ))}
          </AnimatePresence>
        </div>
      )}
      <AnimatePresence mode="popLayout">
        {pending && (
          <motion.div
            key={pending.callId}
            initial={{ opacity: 0, y: 18, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.97, pointerEvents: "none", transition: { duration: 0.17, ease: EASE_LEAVE } }}
            transition={{ duration: 0.42, ease: EASE_OUT }}
          >
            <ApprovalCard approval={pending.approval} onAnswer={handleAnswer} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function DoneMark() {
  return (
    <span className="grid size-4 shrink-0 place-items-center rounded-full bg-success text-white dark:text-night-deep">
      <Check className="size-2.5" strokeWidth={3.5} role="img" aria-label="Done" />
    </span>
  );
}

function Elapsed({ chatId }: { chatId: string }) {
  const since = useAiChatStore((s) => s.chats[chatId]?.run?.stepStartedAt ?? null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  if (since === null) return null;
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return (
    <span className="tabular-nums">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </span>
  );
}

function ActivityLine({
  chatId,
  activity,
  count,
}: {
  chatId: string;
  activity: ToolActivity;
  count: number;
}) {
  const { callId, name, status, label, change, canUndo, undo, error, foundNothing } = activity;
  const [undoError, setUndoError] = useState<string | null>(null);
  // Only a step that ends in front of the user gets the bounce.
  const [wasDone] = useState(status === "done");
  const undone = undo === "undone";
  const Icon = toolIcon(name);

  const handleUndo = async () => {
    setUndoError(null);
    try {
      await useAiChatStore.getState().undoChange(chatId, callId);
    } catch (err) {
      console.error("Couldn't undo an AI change", err);
      setUndoError(errorText(err));
    }
  };

  let result: ReactNode = null;
  let mark: ReactNode = null;
  if (undone) {
    result = "Undone";
    mark = <Undo2 className="size-4 shrink-0" aria-hidden />;
  } else if (status === "done" && foundNothing) {
    result = "Nothing found";
  } else if (status === "done") {
    result = count > 1 && `${count} times`;
    mark = (
      <motion.span
        initial={wasDone ? false : { scale: 0.3 }}
        animate={{ scale: 1 }}
        transition={{ type: "spring", stiffness: 480, damping: 18 }}
      >
        <DoneMark />
      </motion.span>
    );
  } else if (status === "running") {
    result = <Elapsed chatId={chatId} />;
    mark = <Spinner className="text-primary" />;
  } else if (status === "waiting") {
    result = "Waiting for you";
    mark = <ShieldAlert className="size-4 shrink-0 text-almond-ink" aria-hidden />;
  } else if (status === "failed") {
    result = <span className="font-semibold text-danger-ink">Failed</span>;
    mark = <CircleAlert className="size-4 shrink-0 text-danger" aria-hidden />;
  } else {
    result = status === "rejected" ? "You said no" : "Stopped";
    mark = <Ban className="size-4 shrink-0" aria-hidden />;
  }

  const item = !undone && change?.item;
  const problem = undoError && !undone ? `Couldn't undo: ${undoError}` : status === "failed" && error;

  return (
    <div className="flex items-start gap-2.5 p-1.5 text-[13px]">
      <span
        className={cn(
          "grid size-7 shrink-0 place-items-center rounded-lg",
          status === "failed"
            ? "bg-danger-soft text-danger-ink"
            : foundNothing
              ? "bg-track text-ink-2"
              : "bg-blue-soft text-blue-ink",
        )}
      >
        <Icon className="size-3.5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex min-h-7 flex-wrap items-center gap-x-2.5 gap-y-1">
          <p
            className={cn(
              "min-w-[120px] flex-1 font-medium break-words",
              undone && "text-muted-foreground line-through",
            )}
          >
            {change?.summary ?? (status === "done" ? doneLabel(label) : label)}
          </p>
          {(item || (canUndo && !undone)) && (
            <div className="flex items-center">
              {item && (
                <Button
                  size="xs"
                  variant="ghost"
                  className="text-blue-ink"
                  onClick={() => void showItem(item)}
                  aria-label={`Open ${item.title}`}
                >
                  Open
                </Button>
              )}
              {canUndo && !undone && (
                <Button size="xs" variant="ghost" className="text-blue-ink" onClick={handleUndo} loading={undo === "undoing"}>
                  {undo === "undoing" ? "Undoing" : undoError ? "Try again" : "Undo"}
                </Button>
              )}
            </div>
          )}
          <span
            role={change ? "status" : undefined}
            className="flex items-center gap-2 pr-1 text-xs text-muted-foreground"
          >
            {result}
            {mark}
          </span>
        </div>
        {problem && (
          <p
            role={undoError ? "alert" : undefined}
            className="max-h-24 overflow-y-auto pb-1 text-xs break-words text-ink-2 select-text"
          >
            {problem}
          </p>
        )}
      </div>
    </div>
  );
}

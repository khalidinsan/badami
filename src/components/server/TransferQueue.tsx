import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Collapse, EASE_OUT, ListRow } from "@/components/ui/motion";
import { Tip } from "@/components/ui/tooltip";
import { explainRefusal } from "@/lib/serverErrors";
import {
  Ban,
  Check,
  ChevronDown,
  CircleAlert,
  Copy,
  Download,
  FolderInput,
  Package,
  PackageOpen,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
  X,
  type LucideIcon,
} from "lucide-react";
import { Art } from "@/components/ui/art";
import { Button } from "@/components/ui/button";
import { ProgressBar } from "@/components/ui/progress";
import {
  finishedTransfers,
  isTask,
  isTransferActive,
  type QueueItem,
  type TransferItem,
} from "@/hooks/useFileTransfers";
import { taskTitle, transferTitle } from "@/lib/serverTransfers";
import { cn } from "@/lib/utils";
import type { FileTask } from "@/types/server";
import { plural } from "./files/format";

interface TransferQueueProps {
  transfers: QueueItem[];
  /** Who is signed in, for what the server refuses */
  username: string;
  onClear: () => void;
  onCancel: (item: QueueItem) => void;
  onRetry: (item: QueueItem) => void;
}

const named = (items: TransferItem[]) => items.map((t) => ({ ...t, folder: t.folder !== undefined }));

/** One title for items of any kind that are in the same state */
function titleOf(state: "running" | "done" | "failed", items: QueueItem[]): string {
  if (items.length === 1 && isTask(items[0])) return taskTitle(state, items[0].task);
  const transfers = items.filter((t): t is TransferItem => !isTask(t));
  if (transfers.length === items.length) return transferTitle(state, named(transfers));
  const count = plural(items.length, "task");
  return state === "running" ? `Working on ${count}` : state === "done" ? `Finished ${count}` : `${count} failed`;
}

const CLOSE_AFTER_MS = 4000;

/** What the card says about everything that runs together, or how it all ended. */
function summarize(transfers: QueueItem[], username: string) {
  const runs = new Set(transfers.filter(isTransferActive).map((t) => t.run));
  if (runs.size > 0) {
    const items = transfers.filter((t) => runs.has(t.run) && t.status !== "cancelled");
    const ended = items.filter((t) => !isTransferActive(t)).length;
    const percent =
      items.reduce((sum, t) => sum + (isTransferActive(t) ? t.progress : 100), 0) / items.length;
    const count = items.length > 1 ? `${ended} of ${items.length} done` : "";
    return {
      title: titleOf("running", items),
      detail: [percent > 0 ? `${Math.floor(percent)}%` : !count && (items.some(isTask) ? "Working on the server" : "Starting"), count].filter(Boolean).join(", "),
      // Unknown until the first bytes arrive
      progress: percent > 0 ? percent / 100 : undefined,
    };
  }
  const failed = transfers.filter((t) => t.status === "failed");
  const done = transfers.filter((t) => t.status === "completed");
  if (failed.length > 0) {
    // The same reason for all is said once, up here
    const reason = failed.every((t) => t.error === failed[0].error) ? failed[0].error : undefined;
    return {
      title: titleOf("failed", failed),
      detail:
        reason !== undefined
          ? explainRefusal(reason, { username }).text
          : done.length > 0
            ? `${titleOf("done", done)}.`
            : "For different reasons.",
      failed: true,
      sharedReason: reason !== undefined,
    };
  }
  return done.length > 0
    ? { title: titleOf("done", done), detail: "Everything is done" }
    : { title: "Stopped", detail: "You canceled it", stopped: true };
}

export function TransferQueue({ transfers, username, onClear, onCancel, onRetry }: TransferQueueProps) {
  const active = transfers.filter(isTransferActive);
  const retriable = transfers.filter((t) => t.status === "failed" && canRetry(t));
  const failedCount = transfers.filter((t) => t.status === "failed").length;
  const [open, setOpen] = useState(false);
  const { title, detail, progress, failed, stopped, sharedReason } = summarize(transfers, username);
  const showList = open || failedCount > 0;
  const canClear = finishedTransfers(transfers).length > 0;

  // Nothing is left to do, so make room for the list, but not while the user looks at it.
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const closes = active.length === 0 && failedCount === 0 && !open && !hovered && !focused;
  const clear = useRef(onClear);
  clear.current = onClear;
  useEffect(() => {
    if (!closes) return;
    const timer = setTimeout(() => clear.current(), CLOSE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [closes]);

  return (
    <motion.section
      aria-label="Transfers and tasks"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => setFocused(e.currentTarget.contains(e.relatedTarget))}
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0, transition: { duration: 0.2, ease: EASE_OUT } }}
      transition={{ duration: 0.26, ease: EASE_OUT }}
      className="shrink-0 overflow-hidden"
    >
      <div className="mx-3 mt-2 mb-3 rounded-2xl bg-well p-3 [@media(max-height:560px)]:mt-1 [@media(max-height:560px)]:mb-1.5 [@media(max-height:560px)]:py-1.5">
        <div className="flex items-center gap-3">
          {active.length > 0 ? (
            <Art name="sync" className="size-11 [@media(max-height:560px)]:size-8" />
          ) : (
            <motion.span
              initial={{ scale: 0.4 }}
              animate={{ scale: 1 }}
              transition={{ type: "spring", stiffness: 480, damping: 18 }}
              className={cn(
                "grid size-8 shrink-0 place-items-center rounded-full",
                failed
                  ? "bg-danger-soft text-danger-ink"
                  : stopped
                    ? "bg-track text-ink-2"
                    : "bg-success-soft text-success-ink",
              )}
            >
              {failed ? <CircleAlert className="size-4" /> : stopped ? <Ban className="size-4" /> : <Check className="size-4" strokeWidth={3} />}
            </motion.span>
          )}
          <div className="min-w-0 flex-1" role="status">
            <p className="truncate text-[13px] font-semibold">{title}</p>
            <p className={cn("text-xs text-muted-foreground tabular-nums", failed ? "break-words" : "truncate")}>{detail}</p>
          </div>
          {failedCount === 0 && !stopped && (
            <Tip label={open ? "Hide the files" : "Show the files"}>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-expanded={open}
                aria-label={open ? "Hide the files" : "Show the files"}
                onClick={() => setOpen(!open)}
              >
                <ChevronDown className={cn("transition-transform duration-200 ease-out-quint", !open && "rotate-180")} />
              </Button>
            </Tip>
          )}
          {retriable.length > 1 && (
            <Button variant="secondary" size="sm" onClick={() => retriable.forEach(onRetry)}>
              <RotateCcw />
              Try all again
            </Button>
          )}
          {canClear && (
            <Button variant="ghost" size="sm" onClick={onClear}>
              Clear finished
            </Button>
          )}
          {active.length > 0 && (
            <Tip label={active.length === 1 ? "Cancel" : "Cancel all"}>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={active.length === 1 ? "Cancel" : "Cancel all"}
                // The waiting ones first, so that none starts in between
                onClick={() => [...active].reverse().forEach(onCancel)}
              >
                <X />
              </Button>
            </Tip>
          )}
        </div>
        {active.length > 0 && <ProgressBar className="mt-2.5" value={progress} label={title} />}

        <Collapse open={showList}>
          {/* Room on the right for the floating AI button */}
          <ul className="mt-2 max-h-36 overflow-y-auto pr-16 [@media(max-height:560px)]:mt-1 [@media(max-height:560px)]:max-h-14">
            <AnimatePresence initial={false}>
              {/* What went wrong first: the list is short in a small window */}
              {[...transfers].sort((a, b) => Number(b.status === "failed") - Number(a.status === "failed")).map((item) => (
                <ListRow key={item.id}>
                  <TransferRow
                    item={item}
                    reason={sharedReason || !item.error ? undefined : explainRefusal(item.error, { username }).text}
                    onCancel={onCancel}
                    onRetry={onRetry}
                  />
                </ListRow>
              ))}
            </AnimatePresence>
          </ul>
        </Collapse>
      </div>
    </motion.section>
  );
}

const TASK_ICONS: Record<FileTask["kind"], LucideIcon> = {
  copy: Copy,
  move: FolderInput,
  delete: Trash2,
  compress: Package,
  extract: PackageOpen,
  permissions: ShieldCheck,
  downloadUrl: Download,
};

/** What an item is about, for its row */
function describe(item: QueueItem) {
  if (isTask(item)) {
    const { task } = item;
    const state = item.status === "completed" ? "done" : "running";
    const where = "toDir" in task ? task.toDir : "archive" in task ? task.archive : task.paths.join("\n");
    return { Icon: TASK_ICONS[task.kind], kind: "On the server", text: taskTitle(state, task), title: where };
  }
  const down = item.direction === "download";
  return { Icon: down ? Download : Upload, kind: down ? "Download" : "Upload", text: item.fileName, title: item.remotePath };
}

// A file from a code editor is uploaded again by saving it there
const canRetry = (item: QueueItem) => isTask(item) || item.expectedMtime === undefined;

function TransferRow({
  item,
  reason,
  onCancel,
  onRetry,
}: {
  item: QueueItem;
  /** Why it failed, unless it is said for all */
  reason?: string;
  onCancel: (item: QueueItem) => void;
  onRetry: (item: QueueItem) => void;
}) {
  const { Icon, kind, text, title } = describe(item);
  return (
    <li className="flex min-h-9 items-center gap-2 px-1 text-[13px]">
      <Icon className="size-3.5 shrink-0 text-blue-ink" aria-label={kind} />
      <div className="min-w-0 flex-1">
        <p className="truncate" title={title}>
          {text}
        </p>
        {reason && (
          <p className="text-xs break-words text-danger-ink" role="alert">
            {reason}
          </p>
        )}
      </div>

      {item.status === "pending" && <span className="text-muted-foreground">Waiting</span>}
      {item.status === "transferring" && (
        <>
          <ProgressBar
            className="w-20"
            value={item.progress > 0 ? item.progress / 100 : undefined}
            label={item.fileName}
          />
          <span className="w-8 text-right text-muted-foreground tabular-nums">
            {item.progress > 0 && `${item.progress}%`}
          </span>
        </>
      )}
      {isTransferActive(item) && (
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={() => onCancel(item)}
          aria-label={`Cancel ${item.fileName}`}
        >
          <X />
        </Button>
      )}
      {item.status === "completed" && (
        <span className="flex items-center gap-1 text-success-ink">
          <Check className="size-3.5" /> Done
        </span>
      )}
      {item.status === "cancelled" && (
        <span className="flex items-center gap-1 text-muted-foreground">
          <Ban className="size-3.5" /> Canceled
        </span>
      )}
      {item.status === "failed" && canRetry(item) && (
        <Button variant="ghost" size="xs" onClick={() => onRetry(item)}>
          <RotateCcw />
          Try again
        </Button>
      )}
    </li>
  );
}

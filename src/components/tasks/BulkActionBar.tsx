import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, Flag, FolderKanban, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { confirmAction } from "@/lib/confirm";
import type { ProjectRow } from "@/types/db";
import { PRIORITIES } from "./taskDisplay";

interface BulkActionBarProps {
  count: number;
  projects: ProjectRow[];
  onComplete: () => Promise<unknown>;
  onDelete: () => Promise<unknown>;
  onSetPriority: (priority: string) => Promise<unknown>;
  onMoveToProject: (projectId: string | null) => Promise<unknown>;
  onCancel: () => void;
}

const actionClass = "text-on-night hover:bg-white/15 hover:text-on-night data-[state=open]:bg-white/15";

/** What can be done with the selected tasks. Leaves room for the chat button in the corner. */
export function BulkActionBar({ count, ...actions }: BulkActionBarProps) {
  return (
    <div className="pointer-events-none fixed right-[var(--ai-dock,0px)] bottom-6 left-0 z-30 flex justify-center px-24">
      <AnimatePresence>
        {count > 0 && (
          <motion.div
            key="bar"
            role="toolbar"
            aria-label="Selected tasks"
            initial={{ opacity: 0, y: 32, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 32, scale: 0.96, transition: { duration: 0.16, ease: "easeOut" } }}
            transition={{ type: "spring", stiffness: 420, damping: 34 }}
            className="bg-night elev-pop pointer-events-auto flex flex-wrap items-center justify-center gap-1 rounded-3xl py-1.5 pr-2 pl-4 text-on-night"
          >
            <BarContent count={count} {...actions} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function BarContent({
  count,
  projects,
  onComplete,
  onDelete,
  onSetPriority,
  onMoveToProject,
  onCancel,
}: BulkActionBarProps) {
  /** What runs now, in words */
  const [running, setRunning] = useState<string | null>(null);
  const busy = running !== null;

  const run = async (label: string, action: () => Promise<unknown>) => {
    setRunning(label);
    await action();
    setRunning(null);
  };

  const handleDelete = async () => {
    const what = count === 1 ? "this task" : `${count} tasks`;
    const confirmed = await confirmAction({
      title: `Delete ${what}?`,
      description: "The selected tasks and all their steps will be permanently deleted.",
      confirmLabel: count === 1 ? "Delete task" : `Delete ${count} tasks`,
      destructive: true,
    });
    if (confirmed) await run("Deleting", onDelete);
  };

  return (
    <>
      <span role="status" className="mr-2 flex items-center gap-2 text-[13px] font-semibold tabular-nums">
        {busy && <Spinner className="size-3.5" />}
        {running ?? `${count} selected`}
      </span>

      <Button
        size="sm"
        variant="ghost"
        className={actionClass}
        disabled={busy}
        onClick={() => run("Completing", onComplete)}
      >
        <Check />
        Complete
      </Button>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="ghost" className={actionClass} disabled={busy}>
            <FolderKanban />
            Move
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" className="max-h-72 overflow-y-auto">
          <DropdownMenuItem onClick={() => run("Moving", () => onMoveToProject(null))}>
            No project
          </DropdownMenuItem>
          {projects.map((p) => (
            <DropdownMenuItem key={p.id} onClick={() => run("Moving", () => onMoveToProject(p.id))}>
              {p.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="ghost" className={actionClass} disabled={busy}>
            <Flag />
            Priority
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top">
          {PRIORITIES.map(({ value, label, icon: Icon, color }) => (
            <DropdownMenuItem key={value} onClick={() => run("Changing priority", () => onSetPriority(value))}>
              <Icon className={color} />
              {label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      <Button
        size="sm"
        variant="ghost"
        className="text-[#ffa3a6] hover:bg-danger hover:text-white"
        disabled={busy}
        onClick={handleDelete}
      >
        <Trash2 />
        Delete
      </Button>

      <Button
        size="icon-sm"
        variant="ghost"
        className="text-on-night-2 hover:bg-white/15 hover:text-on-night"
        aria-label="Clear selection"
        title="Clear selection"
        onClick={onCancel}
      >
        <X />
      </Button>
    </>
  );
}

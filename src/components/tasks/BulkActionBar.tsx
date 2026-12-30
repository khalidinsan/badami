import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, Flag, Folder, Trash2, X, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { MenuGroup } from "@/components/ui/menu";
import { EASE_LEAVE, EASE_OUT, RollingNumber } from "@/components/ui/motion";
import { Spinner } from "@/components/ui/spinner";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { ProjectRow } from "@/types/db";
import { priorityItems, projectGroups } from "./taskOptions";

interface BulkActionBarProps {
  count: number;
  projects: ProjectRow[];
  onComplete: () => Promise<unknown>;
  /** Asks first, and shows in the question that it runs */
  onDelete: () => Promise<unknown>;
  onSetPriority: (priority: string) => Promise<unknown>;
  onMoveToProject: (project: ProjectRow | null) => Promise<unknown>;
  onCancel: () => void;
}

const actionClass = "text-on-night hover:bg-white/15 hover:text-on-night aria-expanded:bg-white/15 disabled:opacity-40";

/** What can be done with the selected tasks. Leaves room for the chat button in the corner. */
export function BulkActionBar({ count, ...actions }: BulkActionBarProps) {
  return (
    <div className="pointer-events-none fixed right-[var(--ai-dock,0px)] bottom-6 left-0 z-30 flex justify-center px-20">
      <AnimatePresence>
        {count > 0 && (
          <motion.div
            key="bar"
            role="toolbar"
            aria-label="Selected tasks"
            initial={{ opacity: 0, y: 32, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 32, scale: 0.96, transition: { duration: 0.2, ease: EASE_LEAVE } }}
            transition={{ duration: 0.42, ease: EASE_OUT, opacity: { duration: 0.14 } }}
            className="bg-night elev-pop pointer-events-auto flex items-center gap-1 rounded-full py-1.5 pr-2 pl-4 text-on-night"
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

  // In a narrow window, and while something runs, only the icons are there
  const label = (text: string) => <span className={cn("max-[720px]:sr-only", busy && "sr-only")}>{text}</span>;

  const menu = (name: string, icon: LucideIcon, groups: MenuGroup[]) => {
    const Icon = icon;
    return (
      <DropdownMenu>
        <Tip label={name} side="top">
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="ghost" className={actionClass} disabled={busy}>
              <Icon />
              {label(name)}
            </Button>
          </DropdownMenuTrigger>
        </Tip>
        <DropdownMenuContent side="top" align="center" sideOffset={12} menu={{ groups }} />
      </DropdownMenu>
    );
  };

  return (
    <>
      <span
        role="status"
        className="mr-2 flex items-center gap-2 text-[13px] font-semibold whitespace-nowrap tabular-nums"
      >
        {busy ? (
          <>
            <Spinner className="size-3.5" />
            {running}
          </>
        ) : (
          <span className="flex gap-1">
            <RollingNumber value={count} />
            <span className="max-[720px]:sr-only">selected</span>
          </span>
        )}
      </span>

      <Tip label="Complete" side="top">
        <Button
          size="sm"
          variant="ghost"
          className={actionClass}
          disabled={busy}
          onClick={() => run("Completing", onComplete)}
        >
          <Check />
          {label("Complete")}
        </Button>
      </Tip>
      {menu(
        "Move",
        Folder,
        projectGroups(projects, undefined, (project) => void run("Moving", () => onMoveToProject(project))),
      )}
      {menu("Priority", Flag, [
        { items: priorityItems(undefined, (priority) => void run("Changing priority", () => onSetPriority(priority))) },
      ])}
      <Tip label="Delete" side="top">
        <Button
          size="sm"
          variant="ghost"
          className="text-[#ffa3a6] hover:bg-danger hover:text-white disabled:opacity-40"
          disabled={busy}
          onClick={() => void onDelete()}
        >
          <Trash2 />
          {label("Delete")}
        </Button>
      </Tip>

      <span aria-hidden className="mx-1 h-5 w-px bg-white/20" />
      <Tip label="Clear selection" side="top">
        <Button
          size="icon-sm"
          variant="ghost"
          className="text-on-night-2 hover:bg-white/15 hover:text-on-night"
          aria-label="Clear selection"
          onClick={onCancel}
        >
          <X />
        </Button>
      </Tip>
    </>
  );
}

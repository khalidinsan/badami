import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { CalendarPlus, GripVertical } from "lucide-react";
import { TaskContextMenu, TaskMenuButton, type TaskMenuOptions } from "@/components/tasks/TaskMenu";
import { Badge } from "@/components/ui/badge";
import { Tip } from "@/components/ui/tooltip";
import { formatDuration } from "@/lib/duration";
import { requestStep } from "@/lib/taskChanges";
import { cn } from "@/lib/utils";
import type { TaskRow } from "@/types/db";
import { RowsSkeleton } from "./RowsSkeleton";
import { SETTLE } from "./TaskDone";

interface TaskPoolProps {
  tasks: TaskRow[] | null;
  /** The page says why, and has the button to try again */
  failed: boolean;
  projectNames: Map<string, string>;
  onAddTask: (taskId: string) => void;
  onOpen: (taskId: string) => void;
  className?: string;
}

/** The picture under the pointer is the row itself, lifted off the list */
function lift(e: React.DragEvent<HTMLElement>) {
  const row = e.currentTarget;
  const box = row.getBoundingClientRect();
  const picture = row.cloneNode(true) as HTMLElement;
  picture.className =
    "elev-pop fixed -top-96 left-0 flex min-h-10 items-center gap-2 rounded-xl bg-card px-2.5 py-2 ring-1 ring-primary";
  picture.style.width = `${box.width}px`;
  document.body.append(picture);
  e.dataTransfer.setDragImage(picture, e.clientX - box.left, e.clientY - box.top);
  requestAnimationFrame(() => picture.remove());
}

// Moving more rows than this at once gets slow
const MAX_ANIMATED = 100;

export function TaskPool({ tasks, failed, projectNames, onAddTask, onOpen, className }: TaskPoolProps) {
  const [draggingId, setDraggingId] = useState<string | null>(null);

  const row = (task: TaskRow) => {
    const project = task.project_id && projectNames.get(task.project_id);
    const menu: TaskMenuOptions = {
      task,
      keys: "none",
      onOpen: () => onOpen(task.id),
      onAddStep: () => {
        requestStep(task.id);
        onOpen(task.id);
      },
      extra: { label: "Add to this day", icon: CalendarPlus, onSelect: () => onAddTask(task.id) },
    };
    return (
      <TaskContextMenu {...menu}>
        <div
          role="button"
          tabIndex={0}
          aria-description="Adds it to this day. It can be dragged there too."
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData("text/plain", task.id);
            e.dataTransfer.effectAllowed = "copy";
            lift(e);
            // After the browser took the picture that follows the pointer
            requestAnimationFrame(() => setDraggingId(task.id));
          }}
          onDragEnd={() => setDraggingId(null)}
          onClick={(e) => {
            // Not from its menu, which is outside the row
            if (e.currentTarget.contains(e.target as Node)) onAddTask(task.id);
          }}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            onAddTask(task.id);
          }}
          className={cn(
            "group flex min-h-10 cursor-grab items-center gap-2 rounded-xl bg-well px-2.5 py-2 outline-none transition-[background-color,opacity,transform] duration-150 hover:bg-track focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.99] active:cursor-grabbing",
            draggingId === task.id && "opacity-50",
          )}
        >
          <GripVertical
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground/60 group-hover:text-muted-foreground"
          />
          <span className="min-w-0 flex-1 truncate text-sm">{task.title || "Untitled"}</span>
          {project && (
            <Badge variant="secondary" className="max-w-28 shrink">
              <span className="truncate">{project}</span>
            </Badge>
          )}
          {!!task.estimated_min && (
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {formatDuration(task.estimated_min)}
            </span>
          )}
          <span className="flex shrink-0 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 has-aria-expanded:opacity-100">
            <Tip label="Add to this day">
              <CalendarPlus aria-hidden className="mx-1 size-3.5 self-center text-ink-2" />
            </Tip>
            <TaskMenuButton {...menu} />
          </span>
        </div>
      </TaskContextMenu>
    );
  };

  return (
    <section aria-label="Not planned yet" className={cn("surface-card p-4", className)}>
      <div className="flex items-baseline justify-between gap-3 pb-3">
        <h2 className="font-display text-[17px] font-semibold">Not planned yet</h2>
        {!!tasks?.length && <span className="text-xs text-muted-foreground">Click, or drag into the day</span>}
      </div>
      {!tasks ? (
        failed ? (
          <p className="rounded-xl bg-well px-3 py-5 text-center text-[13px] text-muted-foreground">
            These tasks are not loaded.
          </p>
        ) : (
          <RowsSkeleton rows={3} label="Loading unplanned tasks" />
        )
      ) : tasks.length === 0 ? (
        <p className="rounded-xl bg-well px-3 py-5 text-center text-[13px] text-muted-foreground">
          Every open task has a day.
        </p>
      ) : (
        <div className="max-h-[22rem] space-y-1.5 overflow-y-auto">
          {tasks.length > MAX_ANIMATED ? (
            tasks.map((task) => <div key={task.id}>{row(task)}</div>)
          ) : (
            <AnimatePresence initial={false}>
              {tasks.map((task) => (
                <motion.div
                  key={task.id}
                  layout="position"
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, x: -12, transition: { duration: 0.12 } }}
                  transition={SETTLE}
                >
                  {row(task)}
                </motion.div>
              ))}
            </AnimatePresence>
          )}
        </div>
      )}
    </section>
  );
}

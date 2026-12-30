import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Plus } from "lucide-react";
import { TaskContextMenu, TaskMenuButton } from "@/components/tasks/TaskMenu";
import { TaskCheckbox } from "@/components/tasks/TaskCheckbox";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FailedLine } from "@/components/projects/FailedLine";
import { Collapse } from "@/components/ui/motion";
import { Skeleton } from "@/components/ui/skeleton";
import { openTarget } from "@/lib/openTarget";
import { cn } from "@/lib/utils";
import { usePlanningStore } from "@/stores/planningStore";
import type { TaskStatus } from "@/types/task";
import { dueText } from "./dueText";
import { homeMenu, isOpenTask, openTask, type HomeTasks } from "./useHomeTasks";

const SHOWN = 6;

export function TodayCard({ tasks }: { tasks: HomeTasks }) {
  const { loaded, error, reload, open, closed, projects, today, setDone } = tasks;
  const all = [...open, ...closed];
  const more = all.length - SHOWN;

  return (
    <section aria-labelledby="home-today" className="surface-card flex flex-col rounded-3xl p-5">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 id="home-today" className="font-display text-[17px] font-semibold">
          Today
        </h2>
        <button
          type="button"
          onClick={() => openTarget("/planning")}
          className="rounded-md text-[13px] font-semibold text-blue-ink outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          Open planning
        </button>
      </div>

      <Collapse open={error !== null}>
        <FailedLine
          text="Couldn't load today's tasks"
          onRetry={() => void reload()}
          className="mb-1.5 rounded-xl bg-well"
        />
      </Collapse>
      {!loaded && error === null && (
        <div aria-hidden className="view-state-delayed space-y-3.5 px-2 py-2">
          <Skeleton className="h-5 w-4/5" />
          <Skeleton className="h-5 w-3/5" />
          <Skeleton className="h-5 w-2/3" />
        </div>
      )}
      {loaded && all.length === 0 && (
        <p className="my-auto rounded-xl bg-well px-3 py-6 text-center text-[13px] text-muted-foreground">
          Tasks that are due today show up here.
        </p>
      )}
      <ul>
        <AnimatePresence initial={false}>
          {all.slice(0, SHOWN).map((task) => {
            const isOpen = isOpenTask(task);
            const project = task.project_id ? projects.get(task.project_id) : undefined;
            const isLate = isOpen && !!task.due_date && task.due_date < today;
            return (
              <motion.li
                key={task.id}
                layout="position"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={{ type: "spring", stiffness: 420, damping: 34 }}
              >
                <TaskContextMenu {...homeMenu(task)}>
                  <div className="group flex h-11 items-center gap-3 rounded-xl px-2 transition-colors hover:bg-well">
                    <TaskCheckbox
                      status={task.status as TaskStatus}
                      label={task.title || "Untitled"}
                      onChange={() => void setDone(task, isOpen)}
                      className="size-5"
                    />
                    <button
                      type="button"
                      onClick={() => openTask(task.id)}
                      className={cn(
                        "h-full min-w-0 flex-1 truncate text-left text-sm outline-none focus-visible:underline",
                        !isOpen && "text-muted-foreground line-through",
                      )}
                    >
                      {task.title || "Untitled"}
                    </button>
                    {project && (
                      <Badge variant="secondary" className="hidden @md:inline-flex">
                        <span className="max-w-32 truncate">{project}</span>
                      </Badge>
                    )}
                    <span
                      className={cn(
                        "shrink-0 empty:hidden text-right text-[13px] text-muted-foreground tabular-nums",
                        isLate && "font-medium text-danger-ink",
                      )}
                    >
                      {isLate
                        ? `Overdue, ${dueText(task, today).replace("Yesterday", "yesterday")}`
                        : dueText(task, today)}
                    </span>
                    <TaskMenuButton
                      {...homeMenu(task)}
                      className="-mr-1 -ml-2 opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
                    />
                  </div>
                </TaskContextMenu>
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ul>
      {more > 0 && (
        <button
          type="button"
          onClick={() => openTarget("/planning")}
          className="self-start px-2 py-1.5 text-[13px] font-semibold text-blue-ink hover:underline"
        >
          {more} more in Planning
        </button>
      )}
      <QuickAdd today={today} />
    </section>
  );
}

function QuickAdd({ today }: { today: string }) {
  const [title, setTitle] = useState("");
  const [adding, setAdding] = useState(false);

  const add = async () => {
    const text = title.trim();
    if (!text || adding) return;
    setAdding(true);
    // Tells the user when it fails, and then the text stays
    if (await usePlanningStore.getState().createNote(today, text)) setTitle("");
    setAdding(false);
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
      className="flex h-11 items-center gap-3 rounded-xl px-2 text-muted-foreground transition-colors focus-within:bg-well hover:bg-well"
    >
      <Plus className="mx-0.5 size-4 shrink-0" />
      <input
        value={title}
        readOnly={adding}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Add a task"
        aria-label="Add a task for today"
        className="h-full min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
      />
      {title.trim() && (
        <Button type="submit" size="xs" variant="secondary" loading={adding}>
          {adding ? "Adding" : "Add"}
        </Button>
      )}
    </form>
  );
}

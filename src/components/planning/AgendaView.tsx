import { useEffect, useMemo } from "react";
import dayjs from "dayjs";
import { CalendarDays, ChevronRight } from "lucide-react";
import { TaskCheckbox } from "@/components/tasks/TaskCheckbox";
import { TaskContextMenu, TaskMenuButton, type TaskMenuOptions } from "@/components/tasks/TaskMenu";
import { shownPriority } from "@/components/tasks/taskDisplay";
import { ErrorState } from "@/components/ui/view-state";
import { useToday } from "@/hooks/useToday";
import { cn } from "@/lib/utils";
import { formatDate } from "@/lib/dateUtils";
import { requestStep } from "@/lib/taskChanges";
import { AGENDA_DAYS, usePlanningStore } from "@/stores/planningStore";
import type { TaskRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";
import { RowsSkeleton } from "./RowsSkeleton";
import { isDoneStatus, TaskTick, TaskTitle } from "./TaskDone";

interface AgendaViewProps {
  onSelectDate: (date: string) => void;
  onSelectTask: (taskId: string) => void;
}

export function AgendaView({ onSelectDate, onSelectTask }: AgendaViewProps) {
  const agenda = usePlanningStore((s) => s.agenda);
  const error = usePlanningStore((s) => s.errors.agenda);
  const load = usePlanningStore((s) => s.load);
  const setStatus = usePlanningStore((s) => s.setStatus);
  const today = useToday();

  useEffect(() => {
    void load("agenda");
  }, [load]);

  const groups = useMemo(() => {
    const byDate = new Map<string, TaskRow[]>();
    for (let i = 0; i < AGENDA_DAYS; i++) {
      byDate.set(dayjs(today).add(i, "day").format("YYYY-MM-DD"), []);
    }
    for (const task of agenda ?? []) byDate.get(task.due_date!)?.push(task);
    return [...byDate].map(([date, tasks]) => ({ date, tasks }));
  }, [agenda, today]);

  if (!agenda) {
    return error ? (
      <ErrorState
        className="surface-card"
        title="Couldn't load the agenda"
        error={error}
        onRetry={() => void load("agenda")}
      />
    ) : (
      <RowsSkeleton rows={8} label="Loading agenda" />
    );
  }

  return (
    <div className="space-y-2.5">
      {groups.map((group) => (
        <section key={group.date} className="surface-card p-2">
          {/* Date header */}
          <button
            type="button"
            aria-description="Show this day"
            className="group flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left outline-none transition-colors hover:bg-well focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => onSelectDate(group.date)}
          >
            <span
              className={cn(
                "font-display text-[15px] font-semibold",
                group.date === today && "text-blue-ink",
              )}
            >
              {group.date === today ? "Today" : dayjs(group.date).format("dddd")}
            </span>
            <span className="text-xs text-muted-foreground">{formatDate(group.date)}</span>
            <span className="ml-auto text-xs text-muted-foreground">
              {group.tasks.length === 0
                ? "No tasks"
                : `${group.tasks.length} ${group.tasks.length === 1 ? "task" : "tasks"}`}
            </span>
            <ChevronRight className="size-3.5 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
          </button>

          {/* Tasks */}
          {group.tasks.map((task) => {
            const isDone = isDoneStatus(task.status);
            const priority = shownPriority(task);
            const menu: TaskMenuOptions = {
              task,
              keys: "row",
              onOpen: () => onSelectTask(task.id),
              onAddStep: () => {
                requestStep(task.id);
                onSelectTask(task.id);
              },
              extra: {
                label: "Show this day",
                icon: CalendarDays,
                onSelect: () => onSelectDate(group.date),
              },
            };

            return (
              <TaskContextMenu key={task.id} {...menu}>
                <div className="group flex min-h-10 items-center gap-2.5 rounded-xl px-2.5 py-1 transition-colors hover:bg-well">
                  <TaskTick done={isDone}>
                    <TaskCheckbox
                      status={task.status as TaskStatus}
                      onChange={(status) => void setStatus(task.id, status)}
                      label={task.title}
                    />
                  </TaskTick>
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => onSelectTask(task.id)}
                  >
                    <span className="min-w-0 flex-1">
                      <TaskTitle done={isDone}>{task.title || "Untitled"}</TaskTitle>
                    </span>
                    {priority && (
                      <priority.icon
                        aria-label={`Priority: ${priority.label}`}
                        className={cn("size-3.5 shrink-0", priority.color)}
                      />
                    )}
                    {task.due_time && (
                      <span className="shrink-0 text-xs text-ink-2 tabular-nums">
                        {task.due_time}
                      </span>
                    )}
                  </button>
                  <TaskMenuButton
                    {...menu}
                    className="-ml-1 opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
                  />
                </div>
              </TaskContextMenu>
            );
          })}
        </section>
      ))}
    </div>
  );
}

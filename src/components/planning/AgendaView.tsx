import { useEffect, useMemo } from "react";
import dayjs from "dayjs";
import { Calendar, Flame, ArrowUp, AlertTriangle, AlertCircle, Minus } from "lucide-react";
import { TaskCheckbox } from "@/components/tasks/TaskCheckbox";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import { useToday } from "@/hooks/useToday";
import { cn } from "@/lib/utils";
import { formatDate } from "@/lib/dateUtils";
import { AGENDA_DAYS, usePlanningStore } from "@/stores/planningStore";
import type { TaskRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";

interface AgendaViewProps {
  onSelectDate: (date: string) => void;
  onSelectTask: (taskId: string) => void;
}

const PRIORITY_CONFIG: Record<string, { icon: typeof Flame; color: string }> = {
  urgent: { icon: Flame, color: "text-red-500" },
  high: { icon: ArrowUp, color: "text-orange-500" },
  medium: { icon: AlertTriangle, color: "text-yellow-500" },
  low: { icon: AlertCircle, color: "text-blue-500" },
};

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
        className="h-full"
        title="Couldn't load the agenda"
        error={error}
        onRetry={() => void load("agenda")}
      />
    ) : (
      <LoadingState className="h-full" label="Loading agenda..." />
    );
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="space-y-1 p-4">
        {groups.map((group) => (
          <div key={group.date} className="mb-4">
            {/* Date header */}
            <button
              className={cn(
                "mb-1 flex items-center gap-2 rounded-md px-2 py-1 text-sm font-semibold transition-colors hover:bg-muted/60",
                group.date === today && "text-primary",
              )}
              onClick={() => onSelectDate(group.date)}
            >
              <Calendar className="h-3.5 w-3.5" />
              {group.date === today ? "Today" : formatDate(group.date)}
              {dayjs(group.date).format(" (ddd)")}
            </button>

            {/* Tasks */}
            {group.tasks.length === 0 ? (
              <p className="ml-8 text-xs text-muted-foreground/40 italic">No tasks</p>
            ) : (
              <div className="space-y-0.5">
                {group.tasks.map((task) => {
                  const isDone = task.status === "done" || task.status === "cancelled";
                  const priorityCfg = PRIORITY_CONFIG[task.priority];
                  const PriorityIcon = priorityCfg?.icon ?? Minus;

                  return (
                    <div
                      key={task.id}
                      className="group flex items-center gap-2 rounded-md px-2 py-1 transition-colors hover:bg-muted/40"
                    >
                      <TaskCheckbox
                        status={task.status as TaskStatus}
                        onChange={(status) => void setStatus(task.id, status)}
                        label={task.title}
                        className={isDone ? "opacity-50" : undefined}
                      />
                      <button
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        onClick={() => onSelectTask(task.id)}
                      >
                        {task.priority !== "none" && (
                          <PriorityIcon className={cn("h-3 w-3 shrink-0", priorityCfg?.color)} />
                        )}
                        <span
                          className={cn(
                            "truncate text-sm",
                            isDone && "text-muted-foreground line-through",
                          )}
                        >
                          {task.title || "Untitled"}
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

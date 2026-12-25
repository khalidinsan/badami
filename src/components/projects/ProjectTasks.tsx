import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowUp,
  Calendar,
  CalendarDays,
  CheckSquare2,
  Flame,
  LayoutGrid,
  List,
  Minus,
  Plus,
} from "lucide-react";
import { CalendarView } from "@/components/planning/CalendarView";
import { TaskBoard } from "@/components/tasks/TaskBoard";
import { TaskCheckbox } from "@/components/tasks/TaskCheckbox";
import { TaskDetailDrawer } from "@/components/tasks/TaskDetailDrawer";
import { TaskTree } from "@/components/tasks/TaskTree";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import * as taskQueries from "@/db/queries/tasks";
import type { CalendarEventData } from "@/db/queries/planning";
import { useDataChanged } from "@/lib/dataEvents";
import { formatDate } from "@/lib/dateUtils";
import { toastError } from "@/lib/errors";
import { setTaskStatus } from "@/lib/taskActions";
import { cn } from "@/lib/utils";
import { useProjectView } from "@/stores/projectViewStore";
import { useTaskStore } from "@/stores/taskStore";
import type { TaskRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";

const PRIORITY_CONFIG: Record<
  string,
  { icon: React.ComponentType<{ className?: string }>; color: string }
> = {
  urgent: { icon: Flame, color: "text-red-500" },
  high:   { icon: ArrowUp, color: "text-orange-500" },
  medium: { icon: AlertTriangle, color: "text-yellow-500" },
  low:    { icon: AlertCircle, color: "text-blue-400" },
  none:   { icon: Minus, color: "text-muted-foreground/30" },
};

const VIEWS = [
  { value: "list", label: "List", icon: List },
  { value: "board", label: "Board", icon: LayoutGrid },
  { value: "calendar", label: "Calendar", icon: CalendarDays },
] as const;

/** The project's root tasks. `tasks` is null until the first load succeeds. */
export function useProjectTasks(projectId: string) {
  const [tasks, setTasks] = useState<TaskRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const run = useRef(0);

  const reload = useCallback(async () => {
    const current = ++run.current;
    setError(null);
    try {
      const rows = await taskQueries.getTasks({ project_id: projectId, parent_id: null });
      if (current === run.current) setTasks(rows);
    } catch (err) {
      console.error("Failed to load project tasks", err);
      if (current === run.current) setError(err);
    }
  }, [projectId]);

  useEffect(() => {
    void reload();
    return () => {
      run.current++;
    };
  }, [reload]);
  useDataChanged(["tasks"], reload);

  /** Shows the new status at once, and goes back if it can't be saved. */
  const changeStatus = useCallback(async (id: string, status: TaskStatus) => {
    let previous: string | undefined;
    setTasks((rows) =>
      rows?.map((t) => {
        if (t.id !== id) return t;
        previous = t.status;
        return { ...t, status };
      }) ?? rows,
    );
    try {
      await setTaskStatus(id, status);
    } catch (err) {
      setTasks((rows) =>
        rows?.map((t) =>
          t.id === id && t.status === status && previous ? { ...t, status: previous } : t,
        ) ?? rows,
      );
      toastError("Couldn't change the task", err);
    }
  }, []);

  return { tasks, error, reload, changeStatus };
}

export function ProjectTasks({
  projectId,
  tasks,
  error,
  reload,
  changeStatus,
}: { projectId: string } & ReturnType<typeof useProjectTasks>) {
  const [{ taskView, calendarDate, newTaskTitle }, updateView] = useProjectView(projectId);
  const createTask = useTaskStore((s) => s.createTask);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const taskInputRef = useRef<HTMLInputElement>(null);

  const handleAddTask = async () => {
    const title = newTaskTitle.trim();
    if (!title || adding) return;
    setAdding(true);
    try {
      await createTask({
        title,
        project_id: projectId,
        due_date: taskView === "calendar" ? calendarDate : null,
      });
      updateView({ newTaskTitle: "" });
    } catch {
      // The store told the user. The title stays, so they can try again.
    } finally {
      setAdding(false);
      taskInputRef.current?.focus();
    }
  };

  const calendarEvents = useMemo<CalendarEventData[]>(
    () =>
      (tasks ?? []).filter((t) => t.due_date).map((t) => ({
        id: t.id,
        date: t.due_date!,
        title: t.title,
        isDone: t.status === "done" || t.status === "cancelled",
      })),
    [tasks],
  );

  const calendarDateTasks = useMemo(
    () => (calendarDate ? (tasks ?? []).filter((t) => t.due_date === calendarDate) : []),
    [tasks, calendarDate],
  );

  return (
    <>
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-3 border-b border-border/40 px-6 py-3">
        <div className="flex flex-1 items-center gap-2 rounded-lg border border-dashed border-border/60 bg-muted/20 px-3 py-1.5 focus-within:border-primary/40 focus-within:bg-background">
          <Plus className="h-3.5 w-3.5 shrink-0 text-muted-foreground/40" />
          <input
            ref={taskInputRef}
            value={newTaskTitle}
            onChange={(e) => updateView({ newTaskTitle: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) void handleAddTask();
            }}
            readOnly={adding}
            aria-label="New task"
            placeholder={
              taskView === "calendar" && calendarDate
                ? `Add task for ${formatDate(calendarDate)}...`
                : "Add a task... press Enter"
            }
            className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground/40"
          />
        </div>
        <div className="flex items-center gap-0.5 rounded-lg border border-border/60 bg-muted/30 p-0.5">
          {VIEWS.map(({ value, label, icon: Icon }) => (
            <button
              key={value}
              type="button"
              aria-label={`${label} view`}
              aria-pressed={taskView === value}
              title={label}
              onClick={() => updateView({ taskView: value })}
              className={cn(
                "flex h-7 w-7 items-center justify-center rounded-md transition-colors",
                taskView === value
                  ? "bg-background shadow-sm text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="h-3.5 w-3.5" />
            </button>
          ))}
        </div>
      </div>

      {!tasks ? (
        error ? (
          <ErrorState title="Couldn't load tasks" error={error} onRetry={reload} />
        ) : (
          <LoadingState label="Loading tasks..." />
        )
      ) : taskView === "list" ? (
        <div className="flex-1 overflow-auto p-6">
          {tasks.length === 0 ? (
            <EmptyState
              icon={CheckSquare2}
              title="No tasks yet"
              description="Add the first one in the field above."
            />
          ) : (
            <TaskTree
              tasks={tasks}
              selectedTaskId={selectedTaskId}
              onSelectTask={setSelectedTaskId}
            />
          )}
        </div>
      ) : taskView === "board" ? (
        <div className="flex-1 overflow-auto p-6">
          <TaskBoard
            tasks={tasks}
            selectedTaskId={selectedTaskId}
            onSelectTask={setSelectedTaskId}
            onMoveTask={(id, status) => changeStatus(id, status as TaskStatus)}
          />
        </div>
      ) : (
        <div className="flex flex-1 overflow-hidden">
          <div className="flex-1 overflow-hidden p-6">
            <CalendarView
              selectedDate={calendarDate}
              calendarEvents={calendarEvents}
              onDateClick={(date) => updateView({ calendarDate: date })}
            />
          </div>
          {calendarDate && (
            <div className="flex w-64 shrink-0 flex-col border-l border-border/50">
              <div className="flex items-center gap-2 border-b border-border/40 px-4 py-3">
                <Calendar className="h-3.5 w-3.5 text-muted-foreground" />
                <span className="text-xs font-semibold">{formatDate(calendarDate)}</span>
              </div>
              <div className="flex-1 overflow-auto p-3">
                {calendarDateTasks.length === 0 ? (
                  <p className="py-6 text-center text-xs text-muted-foreground">
                    No tasks due this day
                  </p>
                ) : (
                  <div className="space-y-0.5">
                    {calendarDateTasks.map((task) => (
                      <CalendarTaskRow
                        key={task.id}
                        task={task}
                        onStatusChange={(status) => changeStatus(task.id, status)}
                        onSelect={() => setSelectedTaskId(task.id)}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {selectedTaskId && (
        <TaskDetailDrawer taskId={selectedTaskId} onClose={() => setSelectedTaskId(null)} />
      )}
    </>
  );
}

function CalendarTaskRow({
  task,
  onStatusChange,
  onSelect,
}: {
  task: TaskRow;
  onStatusChange: (status: TaskStatus) => void;
  onSelect: () => void;
}) {
  const isDone = task.status === "done" || task.status === "cancelled";
  const { icon: PriorityIcon, color } = PRIORITY_CONFIG[task.priority] ?? PRIORITY_CONFIG.none;

  return (
    <div className="flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-muted/50">
      <TaskCheckbox status={task.status as TaskStatus} onChange={onStatusChange} />
      <PriorityIcon className={cn("h-3 w-3 shrink-0", color)} />
      <button
        type="button"
        onClick={onSelect}
        className={cn(
          "min-w-0 flex-1 truncate text-left text-sm",
          isDone && "text-muted-foreground/60 line-through",
        )}
      >
        {task.title}
      </button>
      {task.status === "in_progress" && (
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-blue-500" />
      )}
    </div>
  );
}

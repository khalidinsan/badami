import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowUp,
  Calendar,
  CalendarDays,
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import * as taskQueries from "@/db/queries/tasks";
import type { CalendarEventData } from "@/db/queries/planning";
import { useDataChanged } from "@/lib/dataEvents";
import { formatDate } from "@/lib/dateUtils";
import { toastError } from "@/lib/errors";
import { setTaskStatus } from "@/lib/taskActions";
import { cn } from "@/lib/utils";
import { useProjectView, type ProjectTaskView } from "@/stores/projectViewStore";
import { useTaskStore } from "@/stores/taskStore";
import type { ProjectRow, TaskRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";

const PRIORITY_CONFIG: Record<
  string,
  { icon: ComponentType<{ className?: string }>; color: string; label: string }
> = {
  urgent: { icon: Flame, color: "text-danger", label: "Urgent" },
  high: { icon: ArrowUp, color: "text-almond", label: "High priority" },
  medium: { icon: AlertTriangle, color: "text-warning", label: "Medium priority" },
  low: { icon: AlertCircle, color: "text-primary", label: "Low priority" },
  none: { icon: Minus, color: "text-muted-foreground", label: "No priority" },
};

const view = (value: ProjectTaskView, label: string, Icon: ComponentType<{ className?: string }>) => ({
  value,
  label: (
    <>
      <Icon className="size-3.5" />
      {label}
    </>
  ),
});
const VIEWS = [
  view("list", "List", List),
  view("board", "Board", LayoutGrid),
  view("calendar", "Calendar", CalendarDays),
];

/** The board names the project on each card, which says nothing inside one. */
const NO_PROJECTS: ProjectRow[] = [];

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
      <div className="flex shrink-0 flex-wrap items-center gap-3 px-4 pt-4 pb-2">
        <div className="flex h-9 min-w-48 flex-1 items-center gap-2 rounded-full bg-well pr-1 pl-3.5 focus-within:ring-2 focus-within:ring-ring">
          <Plus className="size-4 shrink-0 text-ink-2" />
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
                ? `Add a task for ${formatDate(calendarDate)}`
                : "Add a task"
            }
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          {newTaskTitle.trim() && (
            <Button size="sm" className="h-7" onClick={() => void handleAddTask()} loading={adding}>
              {adding ? "Adding" : "Add"}
            </Button>
          )}
        </div>
        <Segmented
          value={taskView}
          onChange={(value) => updateView({ taskView: value })}
          options={VIEWS}
          label="Task view"
          className="bg-well shadow-none!"
        />
      </div>

      {!tasks ? (
        error ? (
          <ErrorState title="Couldn't load tasks" error={error} onRetry={reload} />
        ) : (
          <div role="status" className="view-state-delayed space-y-5 px-6 py-5">
            <span className="sr-only">Loading tasks</span>
            {["w-2/3", "w-1/2", "w-3/5", "w-2/5"].map((width) => (
              <div key={width} className="flex items-center gap-2">
                <Skeleton className="size-5 rounded-full" />
                <Skeleton className={cn("h-4", width)} />
              </div>
            ))}
          </div>
        )
      ) : taskView === "list" ? (
        <div className="min-h-0 flex-1 overflow-auto px-4 pt-2 pb-24">
          {tasks.length === 0 ? (
            <EmptyState
              art="focus"
              title="No tasks yet"
              description="Write down the first thing to do for this project."
              action={
                <Button onClick={() => taskInputRef.current?.focus()}>
                  <Plus />
                  Add a task
                </Button>
              }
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
        <div className="mx-4 mt-2 mb-4 min-h-0 flex-1 overflow-auto rounded-2xl bg-well px-4 pt-2 pb-24">
          <TaskBoard
            tasks={tasks}
            projects={NO_PROJECTS}
            selectedTaskId={selectedTaskId}
            onSelectTask={setSelectedTaskId}
            onMoveTask={(id, status) => void changeStatus(id, status)}
            onAddTask={() => taskInputRef.current?.focus()}
          />
        </div>
      ) : (
        <div className="flex flex-1 overflow-hidden">
          <div className="min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-4 pt-2 pb-4">
            <CalendarView
              selectedDate={calendarDate}
              calendarEvents={calendarEvents}
              onDateClick={(date) => updateView({ calendarDate: date })}
            />
          </div>
          {calendarDate && (
            <div className="mr-4 mb-4 flex w-64 shrink-0 flex-col rounded-2xl bg-well">
              <div className="flex items-center gap-2 px-4 pt-3.5 pb-1.5">
                <Calendar className="size-4 text-ink-2" />
                <span className="font-display text-[15px] font-semibold">{formatDate(calendarDate)}</span>
              </div>
              <div className="flex-1 overflow-auto p-2 pb-24">
                {calendarDateTasks.length === 0 ? (
                  <p className="py-6 text-center text-xs text-muted-foreground">
                    No tasks due this day. Add one in the field above.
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
  const { icon: PriorityIcon, color, label } = PRIORITY_CONFIG[task.priority] ?? PRIORITY_CONFIG.none;

  return (
    <div className="flex items-center gap-2.5 rounded-xl px-2 py-1.5 transition-colors hover:bg-card">
      <TaskCheckbox status={task.status as TaskStatus} onChange={onStatusChange} />
      <span title={label} role="img" aria-label={label}>
        <PriorityIcon className={cn("size-3.5 shrink-0", color)} />
      </span>
      <button
        type="button"
        onClick={onSelect}
        className={cn(
          "min-w-0 flex-1 truncate text-left text-sm",
          isDone && "text-muted-foreground line-through",
        )}
      >
        {task.title}
      </button>
      {task.status === "in_progress" && (
        <Badge>Doing</Badge>
      )}
    </div>
  );
}

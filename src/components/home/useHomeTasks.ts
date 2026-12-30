import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useTabActive } from "@/components/layout/TabActive";
import { getTasksForDateWithOverdue } from "@/db/queries/planning";
import { getProjects } from "@/db/queries/projects";
import { bulkDeleteTasks, replaceTaskFields } from "@/db/queries/tasks";
import { useToday } from "@/hooks/useToday";
import { emitDataChanged, useDataChanged } from "@/lib/dataEvents";
import { today as todayNow } from "@/lib/dateUtils";
import { toastError } from "@/lib/errors";
import { setTasksStatus, type StatusResult } from "@/lib/taskActions";
import { usePomodoroStore } from "@/stores/pomodoroStore";
import type { TaskRow } from "@/types/db";

export const isOpenTask = (task: Pick<TaskRow, "status">) =>
  task.status === "todo" || task.status === "in_progress";

export interface HomeTasks {
  loaded: boolean;
  /** Why the last load failed. What was loaded before stays. */
  error: unknown;
  reload: () => Promise<void>;
  /** YYYY-MM-DD */
  today: string;
  /** Names by id */
  projects: Map<string, string>;
  /** The most urgent first */
  open: TaskRow[];
  closed: TaskRow[];
  /** The one in focus, then one that was started, then the most urgent */
  next: TaskRow | undefined;
  setDone: (task: TaskRow, done: boolean) => Promise<void>;
}

async function undoStatus({ changed, nextIds }: StatusResult) {
  try {
    let skipped = 0;
    for (const { before, after } of changed) {
      const isBack = await replaceTaskFields(
        before.id,
        { status: before.status, completed_at: before.completed_at },
        { status: after.status, completed_at: after.completed_at },
      );
      if (!isBack) skipped++;
    }
    await bulkDeleteTasks(nextIds);
    if (skipped > 0) toast.info("Some tasks were changed in the meantime, so they stay as they are.");
  } catch (err) {
    toastError("Couldn't undo", err, () => void undoStatus({ changed, nextIds }));
  } finally {
    emitDataChanged("tasks");
  }
}

/** First what is late, then by the time it is due */
function byUrgency(a: TaskRow, b: TaskRow) {
  return (
    (a.due_date ?? "").localeCompare(b.due_date ?? "") ||
    (a.due_time ?? "99").localeCompare(b.due_time ?? "99") ||
    a.sort_order - b.sort_order
  );
}

/** Today's tasks and the overdue ones, kept up to date while Home is on screen. */
export function useHomeTasks(): HomeTasks {
  const { isActive } = useTabActive();
  const today = useToday();
  const focusedId = usePomodoroStore((s) => s.linkedTaskId);
  const [tasks, setTasks] = useState<TaskRow[] | null>(null);
  const [projects, setProjects] = useState<Map<string, string>>(new Map());
  const [error, setError] = useState<unknown>(null);
  const request = useRef(0);

  const load = useCallback(async () => {
    const id = ++request.current;
    try {
      const [{ overdue, today: due }, rows] = await Promise.all([
        getTasksForDateWithOverdue(todayNow()),
        getProjects(),
      ]);
      if (id !== request.current) return;
      setTasks([...overdue, ...due]);
      setProjects(new Map(rows.map((p) => [p.id, p.name])));
      setError(null);
    } catch (err) {
      if (id !== request.current) return;
      console.error("Couldn't load today's tasks", err);
      setError(err);
    }
  }, []);

  useEffect(() => {
    if (isActive) void load();
  }, [isActive, today, load]);
  useDataChanged(["tasks", "projects"], () => {
    if (isActive) void load();
  });

  const setDone = async (task: TaskRow, done: boolean) => {
    const status = done ? "done" : "todo";
    // A load that is running would bring back the old status
    request.current++;
    setTasks((all) => all?.map((t) => (t.id === task.id ? { ...t, status } : t)) ?? null);
    try {
      const result = await setTasksStatus([task.id], status);
      if (done && result.changed.length > 0) {
        toast.success(`"${task.title || "Untitled"}" is done`, {
          duration: 10_000,
          action: { label: "Undo", onClick: () => void undoStatus(result) },
        });
      }
    } catch (err) {
      toastError("Couldn't update the task", err);
    }
    void load();
  };

  const { open, closed } = useMemo(() => {
    const all = tasks ?? [];
    return { open: all.filter(isOpenTask).sort(byUrgency), closed: all.filter((t) => !isOpenTask(t)) };
  }, [tasks]);

  return {
    loaded: tasks !== null,
    error,
    reload: load,
    today,
    projects,
    open,
    closed,
    next:
      open.find((t) => t.id === focusedId) ?? open.find((t) => t.status === "in_progress") ?? open[0],
    setDone,
  };
}

import { useEffect, useMemo, useState } from "react";
import type { TaskFilters } from "@/stores/taskStore";
import type { TaskRow } from "@/types/db";
import { isClosed } from "./taskDisplay";

/** How long a finished task stays, so its tick and strike-through can be seen */
const LEAVE_MS = 750;
const JUST_NOW_MS = 5000;

interface Held {
  task: TaskRow;
  index: number;
}

const NONE: Held[] = [];

const closedJustNow = (task: TaskRow) =>
  isClosed(task) && !!task.completed_at && Date.now() - Date.parse(task.completed_at) < JUST_NOW_MS;

/**
 * The tasks to show. A task that leaves the list because it was just finished
 * stays in its place for a moment. Changing the filters removes it at once.
 */
export function useSettledTasks(tasks: TaskRow[], filters: TaskFilters) {
  const [seen, setSeen] = useState({ tasks, filters });
  const [held, setHeld] = useState<Held[]>(NONE);

  // Compared while rendering, so the task never disappears in between.
  if (seen.tasks !== tasks) {
    setSeen({ tasks, filters });
    const ids = new Set(tasks.map((t) => t.id));
    const next =
      seen.filters === filters
        ? [
            ...held.filter((h) => !ids.has(h.task.id)),
            ...seen.tasks.flatMap((task, index) =>
              !ids.has(task.id) && closedJustNow(task) ? [{ task, index }] : [],
            ),
          ]
        : [];
    if (next.length > 0 || held.length > 0) setHeld(next.length > 0 ? next : NONE);
  }

  useEffect(() => {
    if (held.length === 0) return;
    const timer = setTimeout(() => setHeld(NONE), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [held]);

  return useMemo(() => {
    if (held.length === 0) return { shown: tasks, leavingIds: undefined };
    const shown = [...tasks];
    for (const { task, index } of [...held].sort((a, b) => a.index - b.index)) {
      shown.splice(index, 0, task);
    }
    return { shown, leavingIds: new Set(held.map((h) => h.task.id)) };
  }, [tasks, held]);
}

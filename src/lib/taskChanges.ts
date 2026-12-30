import { createElement } from "react";
import { CalendarClock, CheckSquare, Flag, Folder, Trash2, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { create } from "zustand";
import { dayLabel, PRIORITIES, STATUSES } from "@/components/tasks/taskDisplay";
import * as taskQueries from "@/db/queries/tasks";
import { confirmAction } from "@/lib/confirm";
import { emitDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import {
  discardTaskEdits,
  flushTaskEdits,
  setTasksStatus,
  statusChanges,
  undoChanges,
  type FieldChange,
  type StatusResult,
} from "@/lib/taskActions";
import { openTodayWindow } from "@/lib/todayWindow";
import { usePomodoroStore } from "@/stores/pomodoroStore";
import type { TaskRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";

// Changes the user makes from a menu, a key, or the selection bar. They work on any task, listed
// or not: every screen refreshes by itself. They tell the user what happened, with a way back.

export const countTasks = (count: number) => (count === 1 ? "1 task" : `${count} tasks`);

/** The "Undo" of a toast */
export function undoAction(changes: FieldChange[], nextIds: string[] = []) {
  const undo = async () => {
    try {
      const skipped = await undoChanges(changes, nextIds);
      if (skipped > 0) {
        toast.info("Not everything is back", {
          description: `${countTasks(skipped)} changed again in the meantime.`,
        });
      }
    } catch (err) {
      toastError("Couldn't undo", err, () => void undo());
    }
  };
  return { label: "Undo", onClick: () => void undo() };
}

/** Say that tasks have a new status. `count` is how many the user chose, without their steps. */
export function answerStatus(result: StatusResult, status: TaskStatus, count = 1) {
  const [first] = result.changed;
  if (!first) return;
  const label = STATUSES.find((s) => s.value === status)!.label;
  const title =
    status === "done" ? (count === 1 ? "Task done" : `${countTasks(count)} done`) : `Status set to ${label}`;
  toast.success(title, {
    description: count === 1 ? first.before.title || "Untitled" : status === "done" ? undefined : countTasks(count),
    action: undoAction(statusChanges(result), result.nextIds),
  });
}

/**
 * For a tick in a list. Rejects on failure. Only a finished task gets an answer: the other
 * steps of the box are one click away, and so are the steps of a task.
 */
export async function tickTask(id: string, status: TaskStatus): Promise<void> {
  const result = await setTasksStatus([id], status);
  const task = result.changed.find((c) => c.before.id === id)?.before;
  if (status === "done" && task && (!task.parent_id || result.nextIds.length > 0)) {
    answerStatus(result, status);
  }
}

export async function changeStatus(ids: string[], status: TaskStatus): Promise<boolean> {
  try {
    answerStatus(await setTasksStatus(ids, status), status, ids.length);
    return true;
  } catch (err) {
    toastError("Couldn't change the status", err, () => void changeStatus(ids, status));
    return false;
  }
}

type Fields = Parameters<typeof taskQueries.bulkUpdateTasks>[1];

async function changeFields(
  ids: string[],
  data: Fields,
  failed: string,
  answer: { title: string; description?: string; icon: LucideIcon },
): Promise<boolean> {
  try {
    const keys = Object.keys(data) as (keyof Fields)[];
    const before = (await taskQueries.getTaskTree(ids)).filter(
      (t) => ids.includes(t.id) && keys.some((key) => t[key] !== data[key]),
    );
    if (before.length === 0) return true;
    await taskQueries.bulkUpdateTasks(
      before.map((t) => t.id),
      data,
    );
    emitDataChanged("tasks", ids.length === 1 ? ids[0] : undefined);
    toast.success(answer.title, {
      description: answer.description ?? (ids.length === 1 ? before[0].title || "Untitled" : countTasks(ids.length)),
      icon: createElement(answer.icon),
      action: undoAction(
        before.map((t) => ({ id: t.id, from: Object.fromEntries(keys.map((key) => [key, t[key]])), to: data })),
      ),
    });
    return true;
  } catch (err) {
    toastError(failed, err, () => void changeFields(ids, data, failed, answer));
    return false;
  }
}

export const changePriority = (ids: string[], priority: string) =>
  changeFields(ids, { priority }, "Couldn't change the priority", {
    title: `Priority set to ${PRIORITIES.find((p) => p.value === priority)?.label ?? priority}`,
    icon: Flag,
  });

export const changeDue = (ids: string[], data: Pick<Fields, "due_date" | "due_time">) =>
  changeFields(ids, data, "Couldn't change the due date", {
    title:
      data.due_date === null
        ? "Due date removed"
        : data.due_time === null
          ? "Due time removed"
          : `Due ${[data.due_date && dayLabel(data.due_date).replace(/^T/, "t"), data.due_time && `at ${data.due_time}`].filter(Boolean).join(" ")}`,
    icon: CalendarClock,
  });

export const moveToProject = (ids: string[], project: { id: string; name: string } | null) =>
  changeFields(
    ids,
    { project_id: project?.id ?? null },
    ids.length === 1 ? "Couldn't move the task" : "Couldn't move the tasks",
    ids.length === 1
      ? { title: project ? `Moved to ${project.name}` : "Moved out of its project", icon: Folder }
      : {
          title: `${countTasks(ids.length)} moved`,
          description: project ? `Now in ${project.name}` : "Now without a project",
          icon: Folder,
        },
  );

/** Ask, naming what goes, and delete. True when the tasks are gone. */
export async function askDeleteTasks(tasks: Pick<TaskRow, "id" | "title">[]): Promise<boolean> {
  if (tasks.length === 0) return false;
  const ids = tasks.map((t) => t.id);
  const single = tasks.length === 1;
  let steps = 0;
  if (single) {
    try {
      steps = await taskQueries.countDescendants(ids[0]);
    } catch (err) {
      toastError("Couldn't delete the task", err, () => void askDeleteTasks(tasks));
      return false;
    }
  }
  const also = steps === 0 ? "" : steps === 1 ? " and its step" : ` and its ${steps} steps`;
  const more = tasks.length - 2;
  return confirmAction({
    title: single ? "Delete this task?" : `Delete ${tasks.length} tasks?`,
    description: single
      ? `“${tasks[0].title || "Untitled"}”${also} ${steps ? "are" : "is"} gone for good.`
      : "The tasks and all their steps are gone for good.",
    ...(!single && {
      facts: [
        ...tasks.slice(0, 2).map((t) => ({ icon: CheckSquare, text: t.title || "Untitled" })),
        ...(more > 0 ? [{ text: `and ${more} more` }] : []),
      ],
      cancelLabel: "Keep them",
    }),
    confirmLabel: single ? "Delete task" : `Delete ${tasks.length} tasks`,
    destructive: true,
    runningLabel: "Deleting",
    failedTitle: single ? "Couldn't delete the task" : "Couldn't delete the tasks",
    run: async () => {
      // Notes still being typed come back with the task when the delete fails
      await Promise.all(ids.map(flushTaskEdits));
      await taskQueries.bulkDeleteTasks(ids);
      ids.forEach(discardTaskEdits);
      const { linkedTaskId, finishedTaskId, focusTask, dismissFinished } = usePomodoroStore.getState();
      if (linkedTaskId && ids.includes(linkedTaskId)) void focusTask(null);
      if (finishedTaskId && ids.includes(finishedTaskId)) dismissFinished();
      emitDataChanged("tasks", single ? ids[0] : undefined);
      if (!single) toast.success(`${tasks.length} tasks deleted`, { icon: createElement(Trash2) });
    },
  });
}

/** Whether this task is in focus. For `usePomodoroStore`. */
export const isInFocus =
  (taskId: string) =>
  (s: Pick<ReturnType<typeof usePomodoroStore.getState>, "linkedTaskId" | "pausedFrom" | "status">) =>
    s.linkedTaskId === taskId && (s.pausedFrom ?? s.status) === "working";

/** Focus on a task, or stop focusing on it. The timer is in the Today window, so that opens too. */
export async function toggleFocus(taskId: string, { showTimer }: { showTimer: boolean }) {
  const timer = usePomodoroStore.getState();
  timer.tick();
  if (isInFocus(taskId)(usePomodoroStore.getState())) return timer.focusTask(null);
  await timer.focusTask(taskId);
  if (showTimer && usePomodoroStore.getState().linkedTaskId === taskId) await openTodayWindow();
}

/** The task whose field for a new step should open, as soon as its details are there */
export const useStepRequest = create<{ taskId: string | null }>(() => ({ taskId: null }));
export const requestStep = (taskId: string) => useStepRequest.setState({ taskId });

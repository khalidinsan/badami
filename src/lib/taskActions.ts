import type { TaskStatus } from "@/types/task";
import * as taskQueries from "@/db/queries/tasks";
import { cancelAutosave, flushAutosave, hasPendingAutosave } from "@/lib/autosave";
import { confirmAction } from "@/lib/confirm";
import { emitDataChanged } from "@/lib/dataEvents";
import { today } from "@/lib/dateUtils";
import { getNextInstance } from "@/lib/recurrence";

const TEXT_FIELDS = ["title", "content", "estimate"] as const;
export type TaskTextField = (typeof TEXT_FIELDS)[number];
export const taskAutosaveKey = (taskId: string, field: TaskTextField) => `task:${taskId}:${field}`;

/** Save what is still being typed in a task. */
export async function flushTaskEdits(taskId: string) {
  await Promise.all(TEXT_FIELDS.map((field) => flushAutosave(taskAutosaveKey(taskId, field))));
}

export function hasTaskEdits(taskId: string): boolean {
  return TEXT_FIELDS.some((field) => hasPendingAutosave(taskAutosaveKey(taskId, field)));
}

export function discardTaskEdits(taskId: string) {
  for (const field of TEXT_FIELDS) cancelAutosave(taskAutosaveKey(taskId, field));
}

/**
 * The notes each open editor started from. Kept outside the task drawer, so
 * notes that could not be saved can still be saved after it was closed.
 */
export const savedNotes = new Map<string, string | null>();

export class NotesConflictError extends Error {
  constructor() {
    super("The notes were changed in another window.");
  }
}

export async function saveNotes(taskId: string, content: string) {
  if (!(await taskQueries.saveTaskContent(taskId, content, savedNotes.get(taskId) ?? null))) {
    if (await taskQueries.getTaskById(taskId)) throw new NotesConflictError();
    throw new Error("This task no longer exists.");
  }
  savedNotes.set(taskId, content);
  emitDataChanged("tasks", taskId);
}

/** Save the user's notes over a version from another window. */
export async function keepMyNotes(taskId: string) {
  const task = await taskQueries.getTaskById(taskId);
  if (!task) throw new Error("This task no longer exists.");
  savedNotes.set(taskId, task.content);
  await flushAutosave(taskAutosaveKey(taskId, "content"));
}

async function applyStatus(id: string, status: TaskStatus) {
  await flushTaskEdits(id);
  const task = await taskQueries.getTaskById(id);
  if (!task) throw new Error("This task no longer exists.");
  if (task.status === status) return;

  if (status !== "done") {
    await taskQueries.updateTask(id, { status });
    return;
  }

  // The next instance comes first. If completing then fails, the task is still
  // open, and trying again does not create a second instance.
  if (task.recurrence_rule) {
    const next = getNextInstance(task.recurrence_rule, task.due_date ?? today());
    if (next) await taskQueries.createNextInstance(task, next.dueDate, next.rule);
  }
  await taskQueries.completeTaskCascade(id);
}

/**
 * Change the status of a task. Completing also completes its open subtasks and
 * plans the next instance of a repeating task. Rejects when it was not changed.
 */
export async function setTaskStatus(id: string, status: TaskStatus): Promise<void> {
  await applyStatus(id, status);
  emitDataChanged("tasks", id);
}

/** Complete several tasks. Rejects at the first failure; earlier ones stay done. */
export async function completeTasks(ids: string[]): Promise<void> {
  try {
    for (const id of ids) await applyStatus(id, "done");
  } finally {
    emitDataChanged("tasks");
  }
}

/** Ask before deleting a task, naming how many subtasks go with it. */
export async function confirmDeleteTask(id: string, title: string): Promise<boolean> {
  const subtasks = await taskQueries.countDescendants(id);
  const also = subtasks === 0 ? "" : subtasks === 1 ? " and its subtask" : ` and its ${subtasks} subtasks`;
  return confirmAction({
    title: "Delete this task?",
    description: `"${title}"${also} will be permanently deleted.`,
    confirmLabel: "Delete task",
    destructive: true,
  });
}

import dayjs from "dayjs";
import type { TaskRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";
import * as taskQueries from "@/db/queries/tasks";
import { cancelAutosave, flushAutosave, hasPendingAutosave } from "@/lib/autosave";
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

/**
 * Move a task, with its subtasks, under another task or to the top level (null).
 * It goes to the end there unless `sortOrder` is given.
 */
export async function moveTask(id: string, parentId: string | null, sortOrder?: number) {
  const tree = await taskQueries.getTaskTree([id]);
  const task = tree.find((t) => t.id === id);
  if (!task) throw new Error("This task no longer exists.");
  if (task.parent_id === parentId) return;

  let depth = 0;
  if (parentId) {
    if (tree.some((t) => t.id === parentId)) {
      throw new Error(`"${task.title}" can't be moved under itself or one of its own subtasks.`);
    }
    const parent = await taskQueries.getTaskById(parentId);
    if (!parent) throw new Error("The parent task no longer exists.");
    depth = parent.depth + 1;
  }
  const levelsBelow = Math.max(...tree.map((t) => t.depth)) - task.depth;
  if (depth + levelsBelow > taskQueries.MAX_TASK_DEPTH) {
    throw new Error(
      `"${task.title}" can't be moved there: subtasks can only go ${taskQueries.MAX_TASK_DEPTH} levels deep.`,
    );
  }
  await taskQueries.setTaskParent(id, parentId, depth - task.depth, sortOrder);
}

export interface StatusResult {
  /** Every task that has a new status, subtasks included */
  changed: { before: TaskRow; after: TaskRow }[];
  /** The next instances of repeating tasks that were planned */
  nextIds: string[];
}

/**
 * Change the status of tasks, all or none. Completing also completes their open
 * subtasks and plans the next instance of every repeating task in `ids`.
 */
export async function setTasksStatus(ids: string[], status: TaskStatus): Promise<StatusResult> {
  await Promise.all(ids.map(flushTaskEdits));
  const before = await taskQueries.getTaskTree(ids);
  const chosen = before.filter((t) => ids.includes(t.id));
  if (chosen.length < new Set(ids).size) throw new Error("This task no longer exists.");
  const targets = chosen.filter((t) => t.status !== status);
  if (targets.length === 0) return { changed: [], nextIds: [] };

  const nextIds: string[] = [];
  try {
    if (status === "done") {
      for (const task of targets) {
        if (!task.recurrence_rule) continue;
        const due = task.due_date ?? today();
        const next = getNextInstance(task.recurrence_rule, due);
        const nextId = next && (await taskQueries.createNextInstance(task, next.dueDate, next.rule));
        if (!nextId) continue;
        nextIds.push(nextId);
        await taskQueries.copyReminders(task.id, nextId, dayjs(next.dueDate).diff(due, "day"));
      }
    }
    // The next instance of a subtask is below the same parent, and has to stay open.
    await taskQueries.setStatus(
      targets.map((t) => t.id),
      status,
      nextIds,
    );
  } catch (err) {
    await taskQueries.bulkDeleteTasks(nextIds).catch(console.error);
    throw err;
  }
  emitDataChanged("tasks", ids.length === 1 ? ids[0] : undefined);

  const now = new Map((await taskQueries.getTaskTree(ids)).map((t) => [t.id, t]));
  const changed = before.flatMap((old) => {
    const after = now.get(old.id);
    return after && old.status !== status && after.status === status ? [{ before: old, after }] : [];
  });
  return { changed, nextIds };
}

/** Fields that were changed, with what they were before */
export interface FieldChange {
  id: string;
  from: Partial<TaskRow>;
  to: Partial<TaskRow>;
}

const statusOf = ({ status, completed_at }: TaskRow) => ({ status, completed_at });

/** Everything needed to take a new status back */
export const statusChanges = ({ changed }: StatusResult): FieldChange[] =>
  changed.map(({ before, after }) => ({ id: before.id, from: statusOf(before), to: statusOf(after) }));

/**
 * Put back what was there before, and delete the instances that were planned.
 * Resolves to how many tasks were changed again in the meantime: those stay as they are.
 */
export async function undoChanges(changes: FieldChange[], nextIds: string[] = []): Promise<number> {
  let skipped = 0;
  try {
    for (const { id, from, to } of changes) {
      if (!(await taskQueries.replaceTaskFields(id, from, to))) skipped++;
    }
    await taskQueries.bulkDeleteTasks(nextIds);
  } finally {
    emitDataChanged("tasks");
  }
  return skipped;
}

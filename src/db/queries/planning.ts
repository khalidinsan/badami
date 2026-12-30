import { db } from "@/db/client";
import { v4 as uuidv4 } from "uuid";
import { now } from "@/lib/dateUtils";
import type { TaskRow } from "@/types/db";

const OPEN_STATUSES = ["todo", "in_progress"];

export async function getTasksForDate(date: string): Promise<TaskRow[]> {
  return await db
    .selectFrom("tasks")
    .selectAll()
    .where("due_date", "=", date)
    .orderBy("sort_order", "asc")
    .orderBy("created_at", "asc")
    .orderBy("id", "asc")
    .execute();
}

/** Open tasks that were due before `date` */
export async function getOverdueTasks(date: string): Promise<TaskRow[]> {
  return await db
    .selectFrom("tasks")
    .selectAll()
    .where("due_date", "<", date)
    .where("status", "in", OPEN_STATUSES)
    .orderBy("due_date", "asc")
    .orderBy("sort_order", "asc")
    .execute();
}

export async function getTasksForDateWithOverdue(date: string): Promise<{
  overdue: TaskRow[];
  today: TaskRow[];
}> {
  const [overdue, today] = await Promise.all([getOverdueTasks(date), getTasksForDate(date)]);
  return { overdue, today };
}

/** Open root tasks without a due date */
export async function getUnscheduledTasks(): Promise<TaskRow[]> {
  return await db
    .selectFrom("tasks")
    .selectAll()
    .where("parent_id", "is", null)
    .where("due_date", "is", null)
    .where("status", "in", OPEN_STATUSES)
    .orderBy("sort_order", "asc")
    .orderBy("created_at", "desc")
    .execute();
}

export interface CalendarEventData {
  id: string;
  date: string;
  title: string;
  isDone: boolean;
  task: TaskRow;
}

export const calendarEvent = (task: TaskRow): CalendarEventData => ({
  id: task.id,
  date: task.due_date!,
  title: task.title || "Untitled",
  isDone: task.status === "done" || task.status === "cancelled",
  task,
});

export async function getTasksForCalendar(
  startDate: string,
  endDate: string,
): Promise<CalendarEventData[]> {
  const tasks = await db
    .selectFrom("tasks")
    .selectAll()
    .where("due_date", "is not", null)
    .where("due_date", ">=", startDate)
    .where("due_date", "<=", endDate)
    .orderBy("sort_order", "asc")
    .execute();

  return tasks.map(calendarEvent);
}

/** Set the due date of one or more tasks. Null takes them off the plan. */
export async function setDueDate(taskIds: string[], date: string | null): Promise<void> {
  await db
    .updateTable("tasks")
    .set({ due_date: date, updated_at: now() })
    .where("id", "in", taskIds)
    .execute();
}

export async function createScheduledNote(
  date: string,
  note: string,
  projectId?: string | null,
): Promise<void> {
  const timestamp = now();

  const maxOrder = await db
    .selectFrom("tasks")
    .select(db.fn.max("sort_order").as("max_order"))
    .where("due_date", "=", date)
    .executeTakeFirst();

  const sortOrder = ((maxOrder?.max_order as number) ?? -1) + 1;

  await db
    .insertInto("tasks")
    .values({
      id: uuidv4(),
      parent_id: null,
      project_id: projectId ?? null,
      title: note,
      content: null,
      status: "todo",
      priority: "none",
      due_date: date,
      estimated_min: null,
      sort_order: sortOrder,
      depth: 0,
      is_starred: 0,
      created_at: timestamp,
      updated_at: timestamp,
      completed_at: null,
    })
    .execute();
}

export type ScheduledTask = Pick<TaskRow, "id" | "due_date">;

/** Open root tasks of a project that are not on `date` yet */
export async function getImportableTasks(
  projectId: string,
  date: string,
): Promise<ScheduledTask[]> {
  return await db
    .selectFrom("tasks")
    .select(["id", "due_date"])
    .where("project_id", "=", projectId)
    .where("status", "in", OPEN_STATUSES)
    .where("parent_id", "is", null)
    .where((eb) => eb.or([eb("due_date", "is", null), eb("due_date", "!=", date)]))
    .execute();
}

/** Undo an import. Tasks that were moved again since then stay where they are. */
export async function restoreDueDates(tasks: ScheduledTask[], importedTo: string): Promise<void> {
  const idsByDate = new Map<string | null, string[]>();
  for (const task of tasks) {
    const ids = idsByDate.get(task.due_date) ?? [];
    ids.push(task.id);
    idsByDate.set(task.due_date, ids);
  }
  for (const [date, ids] of idsByDate) {
    await db
      .updateTable("tasks")
      .set({ due_date: date, updated_at: now() })
      .where("id", "in", ids)
      .where("due_date", "=", importedTo)
      .execute();
  }
}

export async function getTasksForRange(
  startDate: string,
  endDate: string,
): Promise<TaskRow[]> {
  return await db
    .selectFrom("tasks")
    .selectAll()
    .where("due_date", ">=", startDate)
    .where("due_date", "<=", endDate)
    .orderBy("due_date", "asc")
    .orderBy("sort_order", "asc")
    .execute();
}

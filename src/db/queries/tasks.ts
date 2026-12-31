import { db } from "@/db/client";
import { sql } from "kysely";
import { v4 as uuidv4 } from "uuid";
import { now, today } from "@/lib/dateUtils";
import type { TaskRow } from "@/types/db";
import type { SmartListCounts, SmartListType, TaskSortBy, TaskStatus } from "@/types/task";
import dayjs from "dayjs";

/** Levels of subtasks below a task */
export const MAX_TASK_DEPTH = 2;

export interface TaskQueryFilters {
  status?: string;
  priority?: string;
  project_id?: string | null;
  parent_id?: string | null;
  label_id?: string;
  search?: string;
  is_starred?: boolean;
  smart_list?: SmartListType;
  hide_completed?: boolean;
  date_from?: string;
  date_to?: string;
  /** Only tasks without a due date */
  unscheduled?: boolean;
  sort_by?: TaskSortBy;
}

function filteredTasks(filters?: TaskQueryFilters) {
  let query = db
    .selectFrom("tasks")
    .selectAll("tasks");

  // Label filter — JOIN to task_labels
  if (filters?.label_id) {
    query = query
      .innerJoin("task_labels", "task_labels.task_id", "tasks.id")
      .where("task_labels.label_id", "=", filters.label_id) as any;
  }

  // Search filter
  if (filters?.search) {
    const term = `%${filters.search}%`;
    query = query.where("tasks.title", "like", term);
  }

  // Starred filter
  if (filters?.is_starred) {
    query = query.where("tasks.is_starred", "=", 1);
  }

  // Smart list filters
  if (filters?.smart_list) {
    const todayStr = today();
    const tomorrowStr = dayjs().add(1, "day").format("YYYY-MM-DD");
    const next7Str = dayjs().add(7, "day").format("YYYY-MM-DD");

    switch (filters.smart_list) {
      case "inbox":
        query = query
          .where("tasks.due_date", "is", null)
          .where("tasks.project_id", "is", null);
        break;
      case "starred":
        query = query
          .where("tasks.is_starred", "=", 1);
        break;
      case "today":
        query = query
          .where("tasks.due_date", "=", todayStr);
        break;
      case "tomorrow":
        query = query
          .where("tasks.due_date", "=", tomorrowStr);
        break;
      case "next7days":
        query = query
          .where("tasks.due_date", ">", todayStr)
          .where("tasks.due_date", "<=", next7Str);
        break;
      case "overdue":
        query = query
          .where("tasks.due_date", "<", todayStr)
          .where("tasks.status", "not in", ["done", "cancelled"]);
        break;
    }
  }

  // Hide completed tasks
  if (filters?.hide_completed) {
    query = query.where("tasks.status", "not in", ["done", "cancelled"]);
  }

  // Date range filter (on due_date)
  if (filters?.date_from) {
    query = query.where("tasks.due_date", ">=", filters.date_from);
  }
  if (filters?.date_to) {
    query = query.where("tasks.due_date", "<=", filters.date_to);
  }

  if (filters?.unscheduled) {
    query = query.where("tasks.due_date", "is", null);
  }

  if (filters?.status) {
    query = query.where("tasks.status", "=", filters.status);
  }
  if (filters?.priority) {
    query = query.where("tasks.priority", "=", filters.priority);
  }
  if (filters?.project_id !== undefined) {
    if (filters.project_id === null) {
      query = query.where("tasks.project_id", "is", null);
    } else {
      query = query.where("tasks.project_id", "=", filters.project_id);
    }
  }
  if (filters?.parent_id !== undefined) {
    if (filters.parent_id === null) {
      query = query.where("tasks.parent_id", "is", null);
    } else {
      query = query.where("tasks.parent_id", "=", filters.parent_id);
    }
  }

  return query;
}

function sortedTasks(filters?: TaskQueryFilters) {
  let query = filteredTasks(filters);
  const sortBy = filters?.sort_by ?? "manual";
  switch (sortBy) {
    case "due_date":
      query = query.orderBy("tasks.due_date", "asc").orderBy("tasks.sort_order", "asc");
      break;
    case "priority":
      query = query.orderBy(
        sql`CASE WHEN tasks.priority = 'urgent' THEN 0 WHEN tasks.priority = 'high' THEN 1 WHEN tasks.priority = 'medium' THEN 2 WHEN tasks.priority = 'low' THEN 3 ELSE 4 END`
      ).orderBy("tasks.sort_order", "asc") as any;
      break;
    case "title":
      query = query.orderBy("tasks.title", "asc");
      break;
    case "created_at":
      query = query.orderBy("tasks.created_at", "desc");
      break;
    default:
      query = query.orderBy("tasks.sort_order", "asc").orderBy("tasks.created_at", "desc");
      break;
  }

  return query;
}

export async function getTasks(filters?: TaskQueryFilters): Promise<TaskRow[]> {
  return await sortedTasks(filters).execute();
}

/** Part of a list of tasks, and how many there are in all. */
export async function getTasksPage(
  filters: TaskQueryFilters,
  limit: number,
  offset: number,
): Promise<{ total: number; tasks: TaskRow[] }> {
  const [count, tasks] = await Promise.all([
    filteredTasks(filters)
      .clearSelect()
      .select(db.fn.countAll<number>().as("total"))
      .executeTakeFirst(),
    // The id makes the order the same for every part
    sortedTasks(filters).orderBy("tasks.id").limit(limit).offset(offset).execute(),
  ]);
  return { total: Number(count?.total ?? 0), tasks };
}

export async function getRootTasks(filters?: {
  status?: string;
  priority?: string;
  project_id?: string;
  label_id?: string;
  search?: string;
  is_starred?: boolean;
  smart_list?: SmartListType;
  hide_completed?: boolean;
  date_from?: string;
  date_to?: string;
  sort_by?: TaskSortBy;
}): Promise<TaskRow[]> {
  return getTasks({ ...filters, parent_id: null });
}

export async function getSubtasks(parentId: string): Promise<TaskRow[]> {
  return getTasks({ parent_id: parentId });
}

export async function getTaskById(
  id: string,
): Promise<TaskRow | undefined> {
  return await db
    .selectFrom("tasks")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
}

/**
 * Mark a task as changed. Labels and reminders have no time of their own, so
 * turning on sync looks at the task to see which side has the newer ones.
 */
export async function touchTask(id: string): Promise<void> {
  await db.updateTable("tasks").set({ updated_at: now() }).where("id", "=", id).execute();
}

export async function createTask(data: {
  /** Set by callers that already show the task */
  id?: string;
  title: string;
  parent_id?: string | null;
  project_id?: string | null;
  content?: string | null;
  status?: string;
  priority?: string;
  due_date?: string | null;
  due_time?: string | null;
  estimated_min?: number | null;
  is_starred?: number;
  depth?: number;
  recurrence_rule?: string | null;
  recurrence_parent_id?: string | null;
}): Promise<TaskRow> {
  const id = data.id ?? uuidv4();
  const timestamp = now();

  const maxOrder = await db
    .selectFrom("tasks")
    .select(db.fn.max("sort_order").as("max_order"))
    .where(
      "parent_id",
      data.parent_id ? "=" : "is",
      data.parent_id ?? null,
    )
    .executeTakeFirst();

  const sortOrder = ((maxOrder?.max_order as number) ?? -1) + 1;

  await db
    .insertInto("tasks")
    .values({
      id,
      parent_id: data.parent_id ?? null,
      project_id: data.project_id ?? null,
      title: data.title,
      content: data.content ?? null,
      status: data.status ?? "todo",
      priority: data.priority ?? "none",
      due_date: data.due_date ?? null,
      due_time: data.due_time ?? null,
      estimated_min: data.estimated_min ?? null,
      sort_order: sortOrder,
      depth: data.depth ?? 0,
      is_starred: data.is_starred ?? 0,
      recurrence_rule: data.recurrence_rule ?? null,
      recurrence_parent_id: data.recurrence_parent_id ?? null,
      created_at: timestamp,
      updated_at: timestamp,
      completed_at: null,
    })
    .execute();

  return (await getTaskById(id))!;
}

export async function updateTask(
  id: string,
  data: {
    title?: string;
    content?: string | null;
    status?: string;
    priority?: string;
    due_date?: string | null;
    due_time?: string | null;
    estimated_min?: number | null;
    project_id?: string | null;
    parent_id?: string | null;
    sort_order?: number;
    is_starred?: number;
    recurrence_rule?: string | null;
    recurrence_parent_id?: string | null;
  },
): Promise<TaskRow | undefined> {
  const updates: Record<string, unknown> = {
    ...data,
    updated_at: now(),
  };

  // Auto-set completed_at
  if (data.status === "done" || data.status === "cancelled") {
    updates.completed_at = now();
  } else if (data.status === "todo" || data.status === "in_progress") {
    updates.completed_at = null;
  }

  await db
    .updateTable("tasks")
    .set(updates)
    .where("id", "=", id)
    .execute();

  return await getTaskById(id);
}

/**
 * Save the notes of a task, but only over the version the user was editing.
 * False when the task is gone or its notes were changed somewhere else.
 */
export async function saveTaskContent(
  id: string,
  content: string,
  previous: string | null,
): Promise<boolean> {
  const result = await db
    .updateTable("tasks")
    .set({ content, updated_at: now() })
    .where("id", "=", id)
    .where("content", "is", previous)
    .executeTakeFirst();
  return result.numUpdatedRows > 0n;
}

/** Ids of a set of tasks and everything below them, for use after `IN`. */
const treeIds = (ids: string[]) => sql<string>`(
  WITH RECURSIVE tree(id) AS (
    SELECT id FROM tasks WHERE id IN (${sql.join(ids)})
    UNION SELECT tasks.id FROM tasks JOIN tree ON tasks.parent_id = tree.id
  ) SELECT id FROM tree
)`;

/** These tasks and everything below them, parents first. */
export async function getTaskTree(ids: string[]): Promise<TaskRow[]> {
  if (ids.length === 0) return [];
  return await db
    .selectFrom("tasks")
    .selectAll()
    .where("id", "in", treeIds(ids))
    .orderBy("depth", "asc")
    .orderBy("sort_order", "asc")
    .execute();
}

/** Move a task under another parent. Everything below it keeps its place under the task. */
export async function setTaskParent(
  id: string,
  parentId: string | null,
  depthChange: number,
  sortOrder?: number,
): Promise<void> {
  const order =
    sortOrder ??
    sql`(SELECT COALESCE(MAX(s.sort_order), -1) + 1 FROM tasks s WHERE s.parent_id IS ${parentId})`;
  await sql`
    UPDATE tasks SET
      parent_id = CASE WHEN id = ${id} THEN ${parentId} ELSE parent_id END,
      sort_order = CASE WHEN id = ${id} THEN ${order} ELSE sort_order END,
      depth = depth + ${depthChange},
      updated_at = ${now()}
    WHERE id IN ${treeIds([id])}
  `.execute(db);
}

/** Change a task, but only while it has the `expected` values. False when it does not. */
export async function replaceTaskFields(
  id: string,
  values: Partial<TaskRow>,
  expected: Partial<TaskRow>,
): Promise<boolean> {
  let query = db
    .updateTable("tasks")
    .set({ ...values, updated_at: now() })
    .where("id", "=", id);
  for (const [field, value] of Object.entries(expected)) {
    query = query.where(field as keyof TaskRow, "is", value);
  }
  return (await query.executeTakeFirst()).numUpdatedRows > 0n;
}

/**
 * Set the status of tasks, in one statement so it can't stop halfway. Completing
 * also completes the open subtasks, except the ones in `keepOpen`.
 */
export async function setStatus(
  ids: string[],
  status: TaskStatus,
  keepOpen: string[] = [],
): Promise<void> {
  const ts = now();
  const closedAt = status === "done" || status === "cancelled" ? ts : null;
  const subtasks =
    status === "done"
      ? sql`OR (
          id IN ${treeIds(ids)} AND status NOT IN ('done', 'cancelled')
          AND id NOT IN (${sql.join(keepOpen)})
        )`
      : sql``;
  await sql`
    UPDATE tasks SET status = ${status}, completed_at = ${closedAt}, updated_at = ${ts}
    WHERE id IN (${sql.join(ids)}) ${subtasks}
  `.execute(db);
}

/**
 * Add the next instance of a repeating task, unless the series already has a
 * later open one. That happens when a task is reopened and completed again.
 * Resolves to the id of the new task, or null when none was added.
 */
export async function createNextInstance(
  task: TaskRow,
  dueDate: string,
  rule: string,
): Promise<string | null> {
  const id = uuidv4();
  const seriesId = task.recurrence_parent_id ?? task.id;
  const ts = now();
  const result = await sql`
    INSERT INTO tasks (
      id, parent_id, project_id, title, content, status, priority, due_date, due_time,
      estimated_min, sort_order, depth, is_starred, recurrence_rule, recurrence_parent_id,
      created_at, updated_at
    )
    SELECT
      ${id}, parent_id, project_id, title, content, 'todo', priority, ${dueDate}, due_time,
      estimated_min,
      (SELECT COALESCE(MAX(s.sort_order), -1) + 1 FROM tasks s WHERE s.parent_id IS tasks.parent_id),
      depth, 0, ${rule}, ${seriesId}, ${ts}, ${ts}
    FROM tasks
    WHERE id = ${task.id} AND NOT EXISTS (
      SELECT 1 FROM tasks other
      WHERE (other.recurrence_parent_id = ${seriesId} OR other.id = ${seriesId})
        AND other.id <> ${task.id}
        AND other.status IN ('todo', 'in_progress')
        AND other.due_date > ${task.due_date ?? ""}
    )
  `.execute(db);
  return result.numAffectedRows ? id : null;
}

/** Give the next instance the same reminders, as many days later. One that is over would ring at once. */
export async function copyReminders(fromId: string, toId: string, days: number): Promise<void> {
  const reminders = await db.selectFrom("reminders").select("remind_at").where("task_id", "=", fromId).execute();
  const next = reminders.map((r) => dayjs(r.remind_at).add(days, "day")).filter((at) => at.isAfter(dayjs()));
  if (next.length === 0) return;
  await db
    .insertInto("reminders")
    .values(next.map((at) => ({ id: uuidv4(), task_id: toId, remind_at: at.toISOString(), is_sent: 0, created_at: now() })))
    .execute();
}

export async function deleteTask(id: string): Promise<void> {
  await bulkDeleteTasks([id]);
}

/** Number of tasks at any level below this one. */
export async function countDescendants(id: string): Promise<number> {
  const { rows } = await sql<{ count: number }>`
    SELECT COUNT(*) - 1 AS count FROM tasks WHERE id IN ${treeIds([id])}
  `.execute(db);
  return Math.max(0, Number(rows[0]?.count ?? 0));
}

export async function getTaskWithSubtasks(
  taskId: string,
): Promise<{ task: TaskRow; subtasks: TaskRow[] } | undefined> {
  const task = await getTaskById(taskId);
  if (!task) return undefined;
  const subtasks = await getSubtasks(taskId);
  return { task, subtasks };
}

export async function getTaskCountsByStatus(): Promise<
  Record<string, number>
> {
  const rows = await db
    .selectFrom("tasks")
    .select(["status", db.fn.count("id").as("count")])
    .groupBy("status")
    .execute();

  const counts: Record<string, number> = {};
  for (const row of rows) {
    counts[row.status] = Number(row.count);
  }
  return counts;
}

// ─── Smart List Counts ──────────────────────────────────────────────

export async function getSmartListCounts(): Promise<SmartListCounts> {
  const todayStr = today();
  const tomorrowStr = dayjs().add(1, "day").format("YYYY-MM-DD");
  const next7Str = dayjs().add(7, "day").format("YYYY-MM-DD");

  const result = await sql<{
    inbox: number;
    starred: number;
    today: number;
    tomorrow: number;
    next7days: number;
    overdue: number;
  }>`
    SELECT
      SUM(CASE WHEN due_date IS NULL AND project_id IS NULL AND parent_id IS NULL AND status IN ('todo','in_progress') THEN 1 ELSE 0 END) as inbox,
      SUM(CASE WHEN is_starred = 1 AND parent_id IS NULL AND status IN ('todo','in_progress') THEN 1 ELSE 0 END) as starred,
      SUM(CASE WHEN due_date = ${todayStr} AND parent_id IS NULL AND status IN ('todo','in_progress') THEN 1 ELSE 0 END) as today,
      SUM(CASE WHEN due_date = ${tomorrowStr} AND parent_id IS NULL AND status IN ('todo','in_progress') THEN 1 ELSE 0 END) as tomorrow,
      SUM(CASE WHEN due_date > ${todayStr} AND due_date <= ${next7Str} AND parent_id IS NULL AND status IN ('todo','in_progress') THEN 1 ELSE 0 END) as next7days,
      SUM(CASE WHEN due_date < ${todayStr} AND parent_id IS NULL AND status IN ('todo','in_progress') THEN 1 ELSE 0 END) as overdue
    FROM tasks
  `.execute(db);

  const row = result.rows[0];
  return {
    inbox: Number(row?.inbox ?? 0),
    starred: Number(row?.starred ?? 0),
    today: Number(row?.today ?? 0),
    tomorrow: Number(row?.tomorrow ?? 0),
    next7days: Number(row?.next7days ?? 0),
    overdue: Number(row?.overdue ?? 0),
  };
}

// ─── Subtask Progress Batch ─────────────────────────────────────────

export async function getSubtaskProgressBatch(
  parentIds: string[],
): Promise<Map<string, { done: number; total: number }>> {
  const result = new Map<string, { done: number; total: number }>();
  if (parentIds.length === 0) return result;

  const rows = await db
    .selectFrom("tasks")
    .select([
      "parent_id",
      db.fn.count<number>("id").as("total"),
      db.fn.sum<number>(
        sql`CASE WHEN status IN ('done','cancelled') THEN 1 ELSE 0 END` as any
      ).as("done"),
    ])
    .where("parent_id", "in", parentIds)
    .groupBy("parent_id")
    .execute();

  for (const row of rows) {
    if (row.parent_id) {
      result.set(row.parent_id, {
        done: Number(row.done ?? 0),
        total: Number(row.total ?? 0),
      });
    }
  }
  return result;
}

// ─── Reorder Tasks ──────────────────────────────────────────────────

export async function reorderTasks(
  updates: Array<{ id: string; sort_order: number }>,
): Promise<void> {
  if (updates.length === 0) return;
  // One statement, so a failure can't leave half of the new order behind
  const cases = sql.join(
    updates.map((u) => sql`WHEN ${u.id} THEN ${u.sort_order}`),
    sql` `,
  );
  await sql`
    UPDATE tasks SET sort_order = CASE id ${cases} END, updated_at = ${now()}
    WHERE id IN (${sql.join(updates.map((u) => u.id))})
  `.execute(db);
}

// ─── Bulk Operations ────────────────────────────────────────────────

export async function bulkUpdateTasks(
  ids: string[],
  data: Partial<Pick<TaskRow, "priority" | "project_id" | "due_date" | "due_time">>,
): Promise<void> {
  if (ids.length === 0) return;
  await db
    .updateTable("tasks")
    .set({ ...data, updated_at: now() })
    .where("id", "in", ids)
    .execute();
}

export async function bulkDeleteTasks(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  // Later instances of a repeating task point at the first one without a
  // cascade rule, which would block deleting it.
  await sql`
    UPDATE tasks SET recurrence_parent_id = NULL WHERE recurrence_parent_id IN ${treeIds(ids)}
  `.execute(db);
  await db.deleteFrom("tasks").where("id", "in", ids).execute();
}

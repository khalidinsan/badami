import { db } from "@/db/client";
import { v4 as uuidv4 } from "uuid";
import { now } from "@/lib/dateUtils";
import { touchTask } from "./tasks";
import type { ReminderRow } from "@/types/db";

export async function getRemindersForTask(taskId: string): Promise<ReminderRow[]> {
  return await db
    .selectFrom("reminders")
    .selectAll()
    .where("task_id", "=", taskId)
    .orderBy("remind_at", "asc")
    .execute();
}

export async function createReminder(data: {
  task_id: string;
  remind_at: string;
}): Promise<ReminderRow> {
  const id = uuidv4();
  await touchTask(data.task_id);
  await db
    .insertInto("reminders")
    .values({
      id,
      task_id: data.task_id,
      remind_at: data.remind_at,
      is_sent: 0,
      created_at: now(),
    })
    .execute();
  return (await db
    .selectFrom("reminders")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst())!;
}

export async function deleteReminder(id: string): Promise<void> {
  const reminder = await db
    .selectFrom("reminders")
    .select("task_id")
    .where("id", "=", id)
    .executeTakeFirst();
  if (!reminder) return;
  await touchTask(reminder.task_id);
  await db.deleteFrom("reminders").where("id", "=", id).execute();
}

/** Put back a deleted reminder exactly as it was. */
export async function restoreReminder(reminder: ReminderRow): Promise<void> {
  await touchTask(reminder.task_id);
  await db.insertInto("reminders").values(reminder).execute();
}

export interface DueReminder {
  id: string;
  task_id: string;
  title: string;
  status: string;
  due_date: string | null;
  due_time: string | null;
}

export async function getDueReminders(): Promise<DueReminder[]> {
  return await db
    .selectFrom("reminders")
    .innerJoin("tasks", "tasks.id", "reminders.task_id")
    .select(["reminders.id", "reminders.task_id", "tasks.title", "tasks.status", "tasks.due_date", "tasks.due_time"])
    .where("reminders.remind_at", "<=", now())
    .where("reminders.is_sent", "=", 0)
    .orderBy("reminders.remind_at", "asc")
    .execute();
}

/** Mark a reminder as sent. False when it was sent or deleted in the meantime. */
export async function claimReminder(id: string): Promise<boolean> {
  const result = await db
    .updateTable("reminders")
    .set({ is_sent: 1 })
    .where("id", "=", id)
    .where("is_sent", "=", 0)
    .executeTakeFirst();
  return result.numUpdatedRows > 0n;
}

/** Undo `claimReminder` when the reminder could not be delivered. */
export async function releaseReminder(id: string): Promise<void> {
  await db.updateTable("reminders").set({ is_sent: 0 }).where("id", "=", id).execute();
}

import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import dayjs from "dayjs";
import { beforeEach, expect, it, vi } from "vitest";

let sqlite: DatabaseSync;
let failOn: RegExp | null = null;

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, { sql, params }: { sql: string; params: any[] }) => {
    if (failOn?.test(sql)) throw "Execute error: disk is full";
    const statement = sqlite.prepare(sql);
    if (command === "db_query") return statement.all(...params).map((row) => ({ ...row }));
    return { rows_affected: Number(statement.run(...params).changes), last_insert_id: null };
  },
}));
vi.mock("@/lib/dataEvents", () => ({ emitDataChanged: vi.fn() }));
vi.mock("@/db/client", async () => {
  const { Kysely } = await import("kysely");
  const { LibsqlDialect } = await import("@/db/libsql-dialect");
  return { db: new Kysely({ dialect: LibsqlDialect }) };
});

const { setTasksStatus, statusChanges, undoChanges, saveNotes, savedNotes, keepMyNotes, taskAutosaveKey, NotesConflictError } =
  await import("../taskActions");
const { scheduleAutosave, flushAutosave, hasPendingAutosave } = await import("../autosave");
const queries = await import("@/db/queries/tasks");
const { createReminder, getRemindersForTask } = await import("@/db/queries/reminders");
const { today } = await import("../dateUtils");

const migration = (name: string) =>
  readFileSync(new URL(`../../db/migrations/${name}.sql`, import.meta.url), "utf8");

beforeEach(() => {
  failOn = null;
  sqlite = new DatabaseSync(":memory:");
  for (const name of ["001_initial", "011_starred_tasks", "012_due_time", "013_recurring_tasks", "014_reminders"]) {
    sqlite.exec(migration(name));
  }
  sqlite.exec("PRAGMA foreign_keys = ON");
});

const open = async () => (await queries.getTasks()).filter((t) => t.status !== "done");
const daily = () =>
  queries.createTask({ title: "Daily", due_date: today(), recurrence_rule: "RRULE:FREQ=DAILY" });

it("completes open subtasks at every level and leaves cancelled ones", async () => {
  const root = await queries.createTask({ title: "root" });
  const child = await queries.createTask({ title: "child", parent_id: root.id });
  const leaf = await queries.createTask({ title: "leaf", parent_id: child.id });
  const cancelled = await queries.createTask({
    title: "cancelled",
    parent_id: root.id,
    status: "cancelled",
  });
  const other = await queries.createTask({ title: "other" });
  expect(await queries.countDescendants(root.id)).toBe(3);

  await setTasksStatus([root.id], "done");

  const status = async (id: string) => (await queries.getTaskById(id))!.status;
  expect(await status(child.id)).toBe("done");
  expect(await status(leaf.id)).toBe("done");
  expect(await status(cancelled.id)).toBe("cancelled");
  expect(await status(other.id)).toBe("todo");
});

it("does not plan a second instance after reopening and completing again", async () => {
  const task = await daily();
  await setTasksStatus([task.id], "done");
  const [next] = await open();
  expect(next.recurrence_parent_id).toBe(task.id);
  expect(next.due_date! > today()).toBe(true);

  await setTasksStatus([task.id], "todo");
  await setTasksStatus([task.id], "done");
  expect((await open()).map((t) => t.id)).toEqual([next.id]);
});

it("gives the next instance the same reminders, a day later, and never one that is over", async () => {
  const task = await daily();
  const tonight = dayjs().endOf("day").millisecond(0);
  await createReminder({ task_id: task.id, remind_at: tonight.toISOString() });
  await createReminder({ task_id: task.id, remind_at: tonight.subtract(3, "day").toISOString() });
  sqlite.exec("UPDATE reminders SET is_sent = 1");

  const { nextIds } = await setTasksStatus([task.id], "done");
  const next = await getRemindersForTask(nextIds[0]);
  expect(next.map((r) => [r.remind_at, r.is_sent])).toEqual([[tonight.add(1, "day").toISOString(), 0]]);

  await undoChanges([], nextIds);
  expect(await getRemindersForTask(nextIds[0])).toEqual([]);
  expect(await getRemindersForTask(task.id)).toHaveLength(2);
});

it("keeps the task open when completing fails, and retrying is safe", async () => {
  const task = await daily();
  failOn = /UPDATE tasks SET status/;
  await expect(setTasksStatus([task.id], "done")).rejects.toBeTruthy();
  expect((await queries.getTaskById(task.id))!.status).toBe("todo");

  failOn = null;
  await setTasksStatus([task.id], "done");
  expect(await open()).toHaveLength(1);
});

it("deletes the first task of a series without its later instances", async () => {
  const task = await daily();
  await setTasksStatus([task.id], "done");
  await queries.deleteTask(task.id);
  expect(await queries.getTasks()).toHaveLength(1);
});

it("saves a new order", async () => {
  const [a, b, c] = [
    await queries.createTask({ title: "a" }),
    await queries.createTask({ title: "b" }),
    await queries.createTask({ title: "c" }),
  ];
  await queries.reorderTasks([c, a, b].map((t, i) => ({ id: t.id, sort_order: i })));
  expect((await queries.getTasks()).map((t) => t.title)).toEqual(["c", "a", "b"]);
});

const typeNotes = (id: string, text: string) =>
  scheduleAutosave(taskAutosaveKey(id, "content"), () => text, (value) => saveNotes(id, value));
const notes = async (id: string) => (await queries.getTaskById(id))!.content;

it("saves notes only to the task they were typed in", async () => {
  const a = await queries.createTask({ title: "a", content: "old a" });
  const b = await queries.createTask({ title: "b", content: "old b" });
  savedNotes.set(a.id, "old a");
  typeNotes(a.id, "new a");
  // The user moves on to the other task before the save
  savedNotes.set(b.id, "old b");
  await flushAutosave(taskAutosaveKey(a.id, "content"));
  expect(await notes(a.id)).toBe("new a");
  expect(await notes(b.id)).toBe("old b");
});

it("does not overwrite notes changed in another window until the user says so", async () => {
  const task = await queries.createTask({ title: "a", content: "old" });
  savedNotes.set(task.id, "old");
  await queries.updateTask(task.id, { content: "from Today" });

  await expect(saveNotes(task.id, "mine")).rejects.toBeInstanceOf(NotesConflictError);
  typeNotes(task.id, "mine");
  await flushAutosave(taskAutosaveKey(task.id, "content"));
  expect(await notes(task.id)).toBe("from Today");
  expect(hasPendingAutosave(taskAutosaveKey(task.id, "content"))).toBe(true);

  await keepMyNotes(task.id);
  expect(await notes(task.id)).toBe("mine");
});

it("copies notes that are still being typed into the next instance", async () => {
  const task = await daily();
  savedNotes.set(task.id, null);
  typeNotes(task.id, "just typed");
  await setTasksStatus([task.id], "done");
  expect((await open())[0].content).toBe("just typed");
});

it("undoes a completed repeating task and removes the next one", async () => {
  const task = await daily();
  const other = await queries.createTask({ title: "other" });
  const result = await setTasksStatus([task.id, other.id], "done");
  expect(await open()).toHaveLength(1);
  // Changed again since: that one is left alone
  await queries.updateTask(other.id, { status: "cancelled" });

  expect(await undoChanges(statusChanges(result), result.nextIds)).toBe(1);

  expect((await open()).map((t) => [t.id, t.status])).toEqual([
    [task.id, "todo"],
    [other.id, "cancelled"],
  ]);
});

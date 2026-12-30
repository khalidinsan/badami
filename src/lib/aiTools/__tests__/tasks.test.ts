import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import dayjs from "dayjs";
import { beforeEach, expect, it, vi } from "vitest";
import type { ToolArgs } from "../types";

let sqlite: DatabaseSync;
let failOn: RegExp | null = null;

vi.hoisted(() =>
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }),
);
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, { sql, params }: { sql: string; params: any[] }) => {
    if (failOn?.test(sql)) throw "Execute error: disk is full";
    const statement = sqlite.prepare(sql);
    if (command === "db_query") return statement.all(...params).map((row) => ({ ...row }));
    return { rows_affected: Number(statement.run(...params).changes), last_insert_id: null };
  },
}));
vi.mock("@tauri-apps/plugin-notification", () => ({ sendNotification: vi.fn() }));
vi.mock("@/lib/dataEvents", () => ({ emitDataChanged: vi.fn(), onDataChanged: vi.fn() }));
vi.mock("@/lib/todayWindow", () => ({ openTodayWindow: vi.fn() }));
vi.mock("@/db/client", async () => {
  const { Kysely } = await import("kysely");
  const { LibsqlDialect } = await import("@/db/libsql-dialect");
  return { db: new Kysely({ dialect: LibsqlDialect }) };
});
vi.mock("../documents", () => ({
  documentToMarkdown: async (content: string | null) => content ?? "",
  markdownToDocument: async (text: string) => text,
  appendMarkdown: async (content: string | null, text: string) => `${content ?? ""}${text}`,
}));

const { tasksTools } = await import("../tasks");
const { saveNotes, savedNotes, taskAutosaveKey } = await import("@/lib/taskActions");
const { cancelAutosave, scheduleAutosave } = await import("@/lib/autosave");
const queries = await import("@/db/queries/tasks");
const labels = await import("@/db/queries/labels");
const { today } = await import("@/lib/dateUtils");
const { openTodayWindow } = await import("@/lib/todayWindow");
const { usePomodoroStore } = await import("@/stores/pomodoroStore");

const spec = (name: string) => tasksTools.tools.find((t) => t.name === name)!;
const newCtx = () => ({ signal: new AbortController().signal, inputs: {} });
const ctx = newCtx();
/** Runs a tool as the chat does. The user agrees, after `meanwhile`. */
const run = async (name: string, args: ToolArgs, meanwhile?: () => unknown) => {
  const context = newCtx();
  await spec(name).approval?.(args, context);
  await meanwhile?.();
  const { data, change } = await spec(name).run(args, context);
  return { data: data as any, change };
};
const get = async (id: string) => (await queries.getTaskById(id))!;
/** Everything but the time of the last change, which syncing needs to go forward */
const rows = async () =>
  (await queries.getTasks()).map(({ updated_at: _, ...row }) => row).sort((a, b) => a.id.localeCompare(b.id));

beforeEach(() => {
  failOn = null;
  sqlite = new DatabaseSync(":memory:");
  for (const name of [
    "001_initial",
    "011_starred_tasks",
    "012_due_time",
    "013_recurring_tasks",
    "014_reminders",
  ]) {
    sqlite.exec(
      readFileSync(new URL(`../../../db/migrations/${name}.sql`, import.meta.url), "utf8"),
    );
  }
  sqlite.exec("PRAGMA foreign_keys = ON");
});

it("clears only the fields that were passed as null, and undo brings them back", async () => {
  const task = await queries.createTask({
    title: "Pay",
    due_date: "2030-01-05",
    due_time: "09:00",
    priority: "high",
    estimated_min: 30,
  });
  const before = await rows();
  const { change } = await run("update_tasks", {
    task_ids: [task.id],
    due_date: null,
    estimated_min: null,
  });
  expect(await get(task.id)).toMatchObject({
    due_date: null,
    due_time: "09:00",
    priority: "high",
    estimated_min: null,
  });
  await change!.undo!();
  expect(await rows()).toEqual(before);
});

it("refuses an undo that would overwrite a later change", async () => {
  const task = await queries.createTask({ title: "a", due_date: "2030-01-05" });
  const { change } = await run("update_tasks", { task_ids: [task.id], due_date: "2030-01-06" });
  await queries.updateTask(task.id, { due_date: "2030-01-07" });
  await expect(change!.undo!()).rejects.toThrow(/changed since/);
  expect((await get(task.id)).due_date).toBe("2030-01-07");
});

it("reports when nothing changed, and rejects dates that do not exist", async () => {
  const task = await queries.createTask({ title: "a", priority: "high" });
  const update = (args: ToolArgs) => run("update_tasks", { task_ids: [task.id], ...args });
  await expect(update({ priority: "high" })).rejects.toThrow(/Nothing was changed/);
  await expect(update({ due_date: "2030-02-30" })).rejects.toThrow(/YYYY-MM-DD/);
  await expect(run("update_tasks", { task_ids: ["x"], priority: "low" })).rejects.toThrow(/list_tasks/);
});

it("moves a task with its subtasks, keeps depth right, and refuses cycles", async () => {
  const { data } = await run("create_tasks", {
    tasks: [{ title: "root", subtasks: [{ title: "child" }] }, { title: "other" }],
  });
  const id = (title: string) => data.tasks.find((t: any) => t.title === title).id;
  const before = await rows();

  const move = (task: string, parent: string | null) =>
    run("update_tasks", { task_ids: [id(task)], parent_id: parent && id(parent) });
  await expect(move("root", "child")).rejects.toThrow(/under itself/);
  await expect(move("root", "root")).rejects.toThrow(/under itself/);
  expect(await rows()).toEqual(before);

  const { change } = await move("root", "other");
  expect((await get(id("root"))).depth).toBe(1);
  expect((await get(id("child"))).depth).toBe(2);
  await change!.undo!();
  expect(await rows()).toEqual(before);
});

it("undoes a move of a task together with its own subtask", async () => {
  const { data } = await run("create_tasks", {
    tasks: [
      { title: "a", subtasks: [{ title: "b" }] },
      { title: "p", subtasks: [{ title: "q" }] },
    ],
  });
  const id = (title: string) => data.tasks.find((t: any) => t.title === title).id;
  const before = await rows();
  const { change } = await run("update_tasks", {
    task_ids: [id("b"), id("a")],
    parent_id: id("q"),
  });
  await change!.undo!();
  expect(await rows()).toEqual(before);
});

it("does not go deeper than the app allows", async () => {
  const deep = { title: "1", subtasks: [{ title: "2", subtasks: [{ title: "3", subtasks: [{ title: "4" }] }] }] };
  await expect(run("create_tasks", { tasks: [deep] })).rejects.toThrow(/levels deep/);
  expect(await rows()).toEqual([]);
});

it("undoing a completed repeating task reopens its subtasks and removes the next one", async () => {
  const { data } = await run("create_tasks", {
    tasks: [{ title: "Daily", due_date: today(), repeat: "daily", subtasks: [{ title: "step" }] }],
  });
  const before = await rows();
  const complete = () => run("update_tasks", { task_ids: [data.tasks[0].id], status: "done" });

  const first = await complete();
  expect(first.data).toMatchObject({ subtasks_also_completed: 1, next_repeats: [{ title: "Daily" }] });
  expect(await rows()).toHaveLength(3);
  await first.change!.undo!();
  expect(await rows()).toEqual(before);

  // The user already worked on the next one
  const second = await complete();
  await queries.updateTask(second.data.next_repeats[0].id, { title: "Mine" });
  const changed = await rows();
  await expect(second.change!.undo!()).rejects.toThrow(/changed since/);
  expect(await rows()).toEqual(changed);
});

it("takes everything back when a later step fails", async () => {
  const task = await queries.createTask({ title: "a", due_date: today(), recurrence_rule: "RRULE:FREQ=DAILY" });
  const before = await rows();
  failOn = /UPDATE tasks SET status =/;
  await expect(
    run("update_tasks", { task_ids: [task.id], priority: "high", status: "done" }),
  ).rejects.toBeTruthy();
  expect(await rows()).toEqual(before);
});

it("always asks before deleting, and names what goes with it", async () => {
  const { data } = await run("create_tasks", {
    tasks: [{ title: "root", subtasks: [{ title: "a", subtasks: [{ title: "b" }] }] }, { title: "lone" }],
  });
  const [root, lone] = data.tasks.filter((t: any) => !t.parent_id);
  const ask = (task_ids: string[]) => spec("delete_tasks").approval!({ task_ids }, ctx);

  const one = (await ask([root.id]))!;
  expect(one.destructive).toBe(true);
  expect(one.remember).toBeUndefined();
  expect(one.title).toContain("root");
  expect(one.description).toContain("2 subtasks");
  expect(await ask([lone.id])).toMatchObject({ destructive: true });
  expect((await ask([root.id, lone.id]))!.code).toBe("root\nlone");
  await expect(ask(["nope"])).rejects.toThrow(/Unknown task/);

  const label = await labels.createLabel({ name: "Home" });
  await labels.addLabelToTask(lone.id, label.id);
  expect(await spec("delete_label").approval!({ label: "home" }, ctx)).toMatchObject({
    destructive: true,
    description: expect.stringContaining("1 task."),
  });

  await run("delete_tasks", { task_ids: [root.id] });
  expect((await rows()).map((t) => t.title)).toEqual(["lone"]);
});

it("gives the total and the next offset when a list is cut", async () => {
  for (let i = 0; i < 5; i++) await queries.createTask({ title: `t${i}`, due_date: "2020-01-01" });
  await queries.createTask({ title: "later" });
  const first = (await run("list_tasks", { overdue: true, limit: 3 })).data;
  expect(first).toMatchObject({ total: 5, next_offset: 3 });
  const rest = (await run("list_tasks", { overdue: true, limit: 3, offset: 3 })).data;
  expect(rest).toMatchObject({ total: 5 });
  expect(rest.next_offset).toBeUndefined();
  expect(new Set([...first.tasks, ...rest.tasks].map((t: any) => t.id)).size).toBe(5);

  const unscheduled = (await run("list_tasks", { unscheduled: true })).data;
  expect(unscheduled.tasks.map((t: any) => t.title)).toEqual(["later"]);
  expect((await run("get_day", {})).data).toMatchObject({ overdue_count: 5, unscheduled_count: 1 });
});

it("filters and counts by label", async () => {
  await labels.createLabel({ name: "Home" });
  await run("create_tasks", { tasks: [{ title: "a", labels: ["home"] }, { title: "b" }] });
  expect((await run("list_tasks", { label: "Home" })).data).toMatchObject({
    total: 1,
    tasks: [{ title: "a", labels: ["Home"] }],
  });
});

it("saves what the user is typing before it adds to the notes", async () => {
  const task = await queries.createTask({ title: "a", content: "old" });
  const type = (text: string) =>
    scheduleAutosave(taskAutosaveKey(task.id, "content"), () => text, (v) => saveNotes(task.id, v));
  savedNotes.set(task.id, "old");
  type("typed");
  const { change } = await run("update_tasks", { task_ids: [task.id], append_notes: "+ai" });
  expect((await get(task.id)).content).toBe("typed+ai");
  await change!.undo!();
  expect((await get(task.id)).content).toBe("typed");

  // Notes that conflict with another window can't be saved, so they block a change
  await queries.updateTask(task.id, { content: "from Today" });
  type("mine");
  await expect(run("update_tasks", { task_ids: [task.id], notes: "ai" })).rejects.toThrow(/could not be saved/);
  expect((await get(task.id)).content).toBe("from Today");
  cancelAutosave(taskAutosaveKey(task.id, "content"));
});

it("stores reminders as the app does, and undo restores removed ones", async () => {
  const task = await queries.createTask({ title: "a" });
  const at = dayjs().add(2, "day").format("YYYY-MM-DDT09:30");
  const added = await run("update_reminders", { task_id: task.id, add: [at] });
  const stored = () => sqlite.prepare("SELECT * FROM reminders").all().map((r) => ({ ...r }));
  const before = stored();
  expect(before[0].remind_at).toBe(dayjs(at).toISOString());
  const { change } = await run("update_reminders", {
    task_id: task.id,
    remove: [added.data.reminders[0].id],
  });
  expect(stored()).toEqual([]);
  await change!.undo!();
  expect(stored()).toEqual(before);
  await expect(
    run("update_reminders", { task_id: task.id, add: ["2020-01-01T09:00"] }),
  ).rejects.toThrow(/future/);
});

it("asks before a running focus session is thrown away", async () => {
  const task = await queries.createTask({ title: "Write" });
  const ask = (action: string) => spec("control_pomodoro").approval!({ action }, ctx);
  expect(await ask("stop")).toBeNull();
  await run("control_pomodoro", { action: "start", task_id: task.id });
  expect(usePomodoroStore.getState()).toMatchObject({ status: "working", linkedTaskId: task.id });
  await expect(run("control_pomodoro", { action: "start" })).rejects.toThrow(/already running/);
  await run("control_pomodoro", { action: "pause" });
  expect(await ask("stop")).toMatchObject({ destructive: true });
  await run("control_pomodoro", { action: "stop" });
  expect((await run("get_pomodoro", {})).data).toMatchObject({
    timer: { phase: "idle" },
    completed_today: 0,
    total: 1,
  });
});

it("keeps a newer change when a later step fails", async () => {
  const task = await queries.createTask({ title: "a", content: "old", priority: "low" });
  // Saved by another window right after the tool has read the task
  const read = vi.spyOn(labels, "getLabelsForTasks").mockImplementationOnce(async (ids) => {
    await queries.updateTask(task.id, { content: "newer", due_date: "2030-01-01" });
    return new Map(ids.map((id) => [id, []]));
  });
  await expect(
    run("update_tasks", { task_ids: [task.id], append_notes: "+ai", priority: "high" }),
  ).rejects.toThrow(/changed at the same time/);
  read.mockRestore();
  expect(await get(task.id)).toMatchObject({
    content: "newer",
    due_date: "2030-01-01",
    priority: "low",
  });
});

it("asks before notes are replaced or cleared, but not to fill or extend them", async () => {
  const task = await queries.createTask({ title: "Plan", content: "old" });
  const empty = await queries.createTask({ title: "Empty" });
  const ask = (args: ToolArgs) => spec("update_tasks").approval!({ task_ids: [task.id], ...args }, ctx);

  const replace = (await ask({ notes: "new" }))!;
  expect(replace).toMatchObject({ destructive: true, title: 'Replace the notes of "Plan"?' });
  expect(replace.code).toContain("old");
  expect(replace.code).toContain("new");
  expect(replace.remember).toBeUndefined();
  expect(await ask({ notes: null })).toMatchObject({ destructive: true });
  expect(await ask({ append_notes: "more" })).toBeNull();
  expect(await ask({ task_ids: [empty.id], notes: "new" })).toBeNull();

  await expect(
    run("update_tasks", { task_ids: [task.id], notes: null }, () =>
      queries.updateTask(task.id, { content: "typed meanwhile" }),
    ),
  ).rejects.toThrow(/after the user was asked/);
  expect((await get(task.id)).content).toBe("typed meanwhile");
  await run("update_tasks", { task_ids: [task.id], notes: null });
  expect((await get(task.id)).content).toBeNull();
});

it("does not delete a task that was added below after the user was asked", async () => {
  const root = await queries.createTask({ title: "root" });
  await expect(
    run("delete_tasks", { task_ids: [root.id] }, () =>
      queries.createTask({ title: "new", parent_id: root.id, depth: 1 }),
    ),
  ).rejects.toThrow(/"new" was added/);
  expect(await rows()).toHaveLength(2);
});

it.each([
  ["parent first", ["Parent", "Child"]],
  ["child first", ["Child", "Parent"]],
])("plans the next of a repeating subtask completed with its parent, %s", async (_, titles) => {
  const { data } = await run("create_tasks", {
    tasks: [{ title: "Parent", subtasks: [{ title: "Child", due_date: today(), repeat: "daily" }] }],
  });
  const before = await rows();
  const { change } = await run("update_tasks", {
    task_ids: titles.map((title) => data.tasks.find((t: any) => t.title === title).id),
    status: "done",
  });
  const open = (await rows()).filter((t) => t.status === "todo");
  expect(open).toHaveLength(1);
  expect(open[0].title).toBe("Child");
  expect(open[0].due_date! > today()).toBe(true);
  await change!.undo!();
  expect(await rows()).toEqual(before);
});

it("checks every old parent before an undo moves anything", async () => {
  const { data } = await run("create_tasks", {
    tasks: [
      { title: "p1", subtasks: [{ title: "a" }] },
      { title: "p2", subtasks: [{ title: "b" }] },
    ],
  });
  const id = (title: string) => data.tasks.find((t: any) => t.title === title).id;
  for (const ids of [[id("a"), id("b")], [id("b"), id("a")]]) {
    const { change } = await run("update_tasks", { task_ids: ids, parent_id: null });
    if (ids[0] === id("a")) {
      await change!.undo!();
      expect((await get(id("a"))).parent_id).toBe(id("p1"));
      continue;
    }
    await queries.deleteTask(id("p2"));
    await expect(change!.undo!()).rejects.toThrow(/was under was deleted/);
    expect((await get(id("a"))).parent_id).toBeNull();
  }
});

it("goes on with an undo that failed halfway", async () => {
  const task = await queries.createTask({ title: "a", priority: "low" });
  const label = await labels.createLabel({ name: "Home" });
  const before = await rows();
  const { change } = await run("update_tasks", {
    task_ids: [task.id],
    priority: "high",
    add_labels: ["Home"],
  });
  failOn = /update "tasks" set "priority"/i;
  await expect(change!.undo!()).rejects.toBeTruthy();
  failOn = null;
  await change!.undo!();
  expect(await rows()).toEqual(before);
  expect(await labels.countTasksWithLabel(label.id)).toBe(0);
});

it("refuses repeats with a time of day", async () => {
  const task = await queries.createTask({ title: "a" });
  await expect(
    run("update_tasks", { task_ids: [task.id], repeat: "FREQ=DAILY;BYHOUR=9" }),
  ).rejects.toThrow(/not supported/);
});

it("pages through a day without gaps or doubles", async () => {
  for (let i = 0; i < 105; i++) await queries.createTask({ title: `t${i}`, due_date: today() });
  sqlite.exec("UPDATE tasks SET sort_order = 0");
  const first = (await run("get_day", {})).data;
  expect(first).toMatchObject({ total: 105, next_offset: 100 });
  const rest = (await run("get_day", { offset: 100 })).data;
  expect(rest.next_offset).toBeUndefined();
  expect(new Set([...first.tasks, ...rest.tasks].map((t: any) => t.id)).size).toBe(105);
});

it("does not stop another focus session than the one the user was asked about", async () => {
  await run("control_pomodoro", { action: "start" });
  await expect(
    run("control_pomodoro", { action: "stop" }, () =>
      usePomodoroStore.setState({ sessionId: "other" }),
    ),
  ).rejects.toThrow(/after the user was asked/);
  expect(usePomodoroStore.getState()).toMatchObject({ status: "working", sessionId: "other" });
});

it("opens the window that runs the timer when it goes on", async () => {
  usePomodoroStore.setState({ status: "paused", pausedFrom: "working", endsAt: null, secondsLeft: 60 });
  vi.mocked(openTodayWindow).mockClear();
  await run("control_pomodoro", { action: "resume" });
  expect(openTodayWindow).toHaveBeenCalledOnce();
});

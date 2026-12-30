import dayjs from "dayjs";
import { RRule } from "rrule";
import * as labelQueries from "@/db/queries/labels";
import * as planningQueries from "@/db/queries/planning";
import * as pomodoroQueries from "@/db/queries/pomodoro";
import * as projectQueries from "@/db/queries/projects";
import * as reminderQueries from "@/db/queries/reminders";
import * as taskQueries from "@/db/queries/tasks";
import { emitDataChanged } from "@/lib/dataEvents";
import { today } from "@/lib/dateUtils";
import { errorText } from "@/lib/errors";
import { getNextInstance } from "@/lib/recurrence";
import {
  discardTaskEdits,
  flushTaskEdits,
  hasTaskEdits,
  moveTask,
  setTasksStatus,
} from "@/lib/taskActions";
import { openTodayWindow } from "@/lib/todayWindow";
import { usePomodoroStore } from "@/stores/pomodoroStore";
import { useTaskStore } from "@/stores/taskStore";
import type { LabelRow, ReminderRow, TaskRow } from "@/types/db";
import type { TaskPriority, TaskSortBy, TaskStatus } from "@/types/task";
import { appendMarkdown, documentToMarkdown, markdownToDocument } from "./documents";
import { itemUrl } from "./items";
import type { ItemRef, ToolArgs, ToolContext, ToolModule, ToolSpec } from "./types";

const STATUSES: TaskStatus[] = ["todo", "in_progress", "done", "cancelled"];
const PRIORITIES: TaskPriority[] = ["none", "low", "medium", "high", "urgent"];
const SORTS: TaskSortBy[] = ["manual", "due_date", "priority", "title", "created_at"];
const MAX_BATCH = 100;
const NOTES_CHUNK = 15_000;
const REPEATS: Record<string, string> = {
  daily: "RRULE:FREQ=DAILY",
  weekly: "RRULE:FREQ=WEEKLY",
  weekdays: "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
  monthly: "RRULE:FREQ=MONTHLY",
};

const quote = (text: string) => `"${text || "Untitled"}"`;
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const nameTasks = (tasks: TaskRow[]) =>
  tasks.length === 1 ? quote(tasks[0].title) : count(tasks.length, "task");
const itemOf = (task: TaskRow): ItemRef => ({
  kind: "task",
  id: task.id,
  title: task.title || "Untitled",
});
const isOpen = (task: TaskRow) => task.status === "todo" || task.status === "in_progress";

// ─── Checking arguments ─────────────────────────────────────────────

function checkDate(name: string, value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    dayjs(value).format("YYYY-MM-DD") !== value
  ) {
    throw new Error(`${name} must be an existing date written as YYYY-MM-DD.`);
  }
  return value;
}

function checkRepeat(value: unknown): string {
  const text = String(value).trim();
  const preset = REPEATS[text.toLowerCase()];
  if (preset) return preset;
  const rule = `RRULE:${text.toUpperCase().replace(/^RRULE:/, "")}`;
  try {
    const { freq, count: times } = RRule.parseString(rule);
    if (
      freq !== undefined &&
      freq <= RRule.DAILY &&
      times == null &&
      !/DTSTART|BYHOUR|BYMINUTE|BYSECOND|\n/.test(rule) &&
      getNextInstance(rule, today())
    ) {
      return rule;
    }
  } catch {
    // Reported below
  }
  throw new Error(
    `repeat must be one of ${Object.keys(REPEATS).join(", ")}, or an iCalendar rule such as "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO". COUNT, times, and repeating more than once a day are not supported.`,
  );
}

type TaskFields = Partial<
  Pick<
    TaskRow,
    | "title"
    | "priority"
    | "due_date"
    | "due_time"
    | "estimated_min"
    | "is_starred"
    | "recurrence_rule"
    | "project_id"
  >
>;

/** The columns for the arguments that were passed. */
function fieldsOf(args: ToolArgs): TaskFields {
  const fields: TaskFields = {};
  const { title, priority, due_date, due_time, estimated_min, starred, repeat } = args;
  if (title !== undefined) {
    if (typeof title !== "string" || !title.trim()) throw new Error("title can't be empty.");
    fields.title = title.trim();
  }
  if (priority !== undefined) {
    if (priority !== null && !PRIORITIES.includes(priority)) {
      throw new Error(`priority must be one of: ${PRIORITIES.join(", ")}`);
    }
    fields.priority = priority ?? "none";
  }
  if (due_date !== undefined) {
    fields.due_date = due_date === null ? null : checkDate("due_date", due_date);
  }
  if (due_time !== undefined) {
    if (due_time !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(due_time)) {
      throw new Error("due_time must be a 24-hour time written as HH:MM.");
    }
    fields.due_time = due_time;
  }
  if (estimated_min !== undefined) {
    if (estimated_min !== null && !(Number.isInteger(estimated_min) && estimated_min > 0)) {
      throw new Error("estimated_min must be a whole number of minutes above 0.");
    }
    fields.estimated_min = estimated_min;
  }
  if (starred !== undefined) {
    if (starred !== null && typeof starred !== "boolean") {
      throw new Error("starred must be true or false.");
    }
    fields.is_starred = starred ? 1 : 0;
  }
  if (repeat !== undefined) fields.recurrence_rule = repeat === null ? null : checkRepeat(repeat);
  return fields;
}

async function checkProject(id: string) {
  if (!(await projectQueries.getProjectById(id))) {
    throw new Error(`Unknown project: ${id}. Use list_projects to find the id.`);
  }
}

const unknownTask = (id: string) =>
  new Error(`Unknown task: ${id}. Use list_tasks to find the id.`);

async function findTask(id: string): Promise<TaskRow> {
  const task = await taskQueries.getTaskById(id);
  if (!task) throw unknownTask(id);
  return task;
}

async function findLabels(names: unknown): Promise<LabelRow[]> {
  if (names === undefined || names === null) return [];
  if (!Array.isArray(names)) throw new Error("Labels must be a list of names or ids.");
  if (names.length === 0) return [];
  const labels = await labelQueries.getLabels();
  const found = names.map((name) => {
    const label =
      labels.find((l) => l.id === name || l.name === name) ??
      labels.find((l) => l.name.toLowerCase() === String(name).trim().toLowerCase());
    if (!label) {
      throw new Error(`Unknown label: ${name}. Use list_labels, or create_label to add it.`);
    }
    return label;
  });
  return [...new Set(found)];
}

function checkIds(value: unknown[]): string[] {
  const ids = [...new Set(value)];
  if (ids.length === 0) throw new Error("task_ids is empty.");
  if (ids.length > MAX_BATCH) throw new Error(`Pass at most ${MAX_BATCH} tasks at a time.`);
  if (!ids.every((id) => typeof id === "string")) throw new Error("task_ids must be strings.");
  return ids as string[];
}

/** The chosen tasks, in the order of `ids`, and all tasks including those below them. */
async function loadTree(ids: string[]) {
  const tree = await taskQueries.getTaskTree(ids);
  const chosen = ids.map((id) => {
    const task = tree.find((t) => t.id === id);
    if (!task) throw unknownTask(id);
    return task;
  });
  return { chosen, tree };
}

// ─── What the model gets to see ─────────────────────────────────────

async function describeTasks(tasks: TaskRow[]) {
  const ids = tasks.map((t) => t.id);
  const [labels, progress, projects] = await Promise.all([
    labelQueries.getLabelsForTasks(ids),
    taskQueries.getSubtaskProgressBatch(ids),
    tasks.some((t) => t.project_id) ? projectQueries.getProjects() : [],
  ]);
  return tasks.map((t) => {
    const names = labels.get(t.id)?.map((l) => l.name) ?? [];
    return {
      id: t.id,
      link: itemUrl({ kind: "task", id: t.id }),
      title: t.title,
      status: t.status,
      priority: t.priority,
      due_date: t.due_date ?? undefined,
      due_time: t.due_time ?? undefined,
      estimated_min: t.estimated_min ?? undefined,
      starred: t.is_starred ? true : undefined,
      repeat: t.recurrence_rule ?? undefined,
      project_id: t.project_id ?? undefined,
      project: projects.find((p) => p.id === t.project_id)?.name,
      parent_id: t.parent_id ?? undefined,
      labels: names.length > 0 ? names : undefined,
      subtasks: progress.get(t.id),
    };
  });
}

const localTime = (time: string) => dayjs(time).format("YYYY-MM-DDTHH:mm");
const describeReminder = (r: ReminderRow) => ({
  id: r.id,
  at: localTime(r.remind_at),
  sent: r.is_sent === 1,
});

// ─── Creating and deleting ──────────────────────────────────────────

/** Delete tasks with everything below them, and let go of them in the rest of the app. */
async function removeTasks(ids: string[]) {
  const removed = new Set((await taskQueries.getTaskTree(ids)).map((t) => t.id));
  // When deleting fails, nothing that was being typed is lost.
  await Promise.all([...removed].map(flushTaskEdits));
  await taskQueries.bulkDeleteTasks(ids);
  for (const id of removed) discardTaskEdits(id);
  const { selectedTaskId, setSelectedTaskId } = useTaskStore.getState();
  if (selectedTaskId && removed.has(selectedTaskId)) setSelectedTaskId(null);
  const pomodoro = usePomodoroStore.getState();
  if (pomodoro.linkedTaskId && removed.has(pomodoro.linkedTaskId)) void pomodoro.focusTask(null);
  if (pomodoro.finishedTaskId && removed.has(pomodoro.finishedTaskId)) pomodoro.dismissFinished();
  emitDataChanged("tasks");
}

/** `updated_at` is left out: syncing needs it to go forward, also when a change is undone. */
const changedKeys = (old: TaskRow, current: TaskRow) =>
  (Object.keys(old) as (keyof TaskRow)[]).filter(
    (key) => key !== "updated_at" && old[key] !== current[key],
  );

/** Reject when tasks that an undo would delete were changed or got new subtasks. */
async function checkUntouched(before: TaskRow[]) {
  const ids = before.map((t) => t.id);
  await Promise.all(ids.map(flushTaskEdits));
  const now = await taskQueries.getTaskTree(ids);
  for (const task of before) {
    const current = now.find((t) => t.id === task.id);
    if (!current) throw new Error(`Can't undo: ${quote(task.title)} was already deleted.`);
    // Labels and reminders only show in `updated_at`.
    if (
      current.updated_at !== task.updated_at ||
      changedKeys(task, current).length > 0 ||
      hasTaskEdits(task.id)
    ) {
      throw new Error(`Can't undo: ${quote(task.title)} was changed since. Delete it instead.`);
    }
  }
  if (now.length > before.length) throw new Error("Can't undo: subtasks were added since.");
}

interface Draft {
  fields: TaskFields;
  status: string;
  parentId: string | null;
  content: string | null;
  labels: LabelRow[];
  subtasks: Draft[];
}

async function draftOf(input: unknown, depth: number): Promise<Draft> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Every task must be an object with a title.");
  }
  const args = input as ToolArgs;
  const allowed = depth === 0 ? rootProperties : subtaskProperties;
  const unknown = Object.keys(args).find((key) => !(key in allowed));
  if (unknown) throw new Error(`Unknown field of a ${depth === 0 ? "task" : "subtask"}: ${unknown}`);
  if (args.title === undefined) throw new Error("Every task needs a title.");
  const fields = fieldsOf(args);

  const status = args.status ?? "todo";
  if (status !== "todo" && status !== "in_progress") {
    throw new Error("A new task must be todo or in_progress. Complete it with update_tasks.");
  }
  let level = depth;
  if (args.parent_id) {
    const parent = await findTask(args.parent_id);
    level = parent.depth + 1;
    fields.project_id = parent.project_id;
  }
  if (args.project_id) {
    await checkProject(args.project_id);
    fields.project_id = args.project_id;
  } else if (args.project_id === null) {
    fields.project_id = null;
  }
  if (level > taskQueries.MAX_TASK_DEPTH) {
    throw new Error(`Subtasks can only go ${taskQueries.MAX_TASK_DEPTH} levels deep.`);
  }
  const notes = args.notes ?? "";
  if (typeof notes !== "string") throw new Error("notes must be text.");
  const subtasks = args.subtasks ?? [];
  if (!Array.isArray(subtasks)) throw new Error("subtasks must be a list.");

  const draft: Draft = {
    fields,
    status,
    parentId: args.parent_id ?? null,
    content: notes.trim() ? await markdownToDocument(notes) : null,
    labels: await findLabels(args.labels),
    subtasks: [],
  };
  for (const subtask of subtasks) draft.subtasks.push(await draftOf(subtask, level + 1));
  return draft;
}

const countDrafts = (drafts: Draft[]): number =>
  drafts.reduce((sum, d) => sum + 1 + countDrafts(d.subtasks), 0);

async function saveDraft(
  draft: Draft,
  parent: Pick<TaskRow, "id" | "project_id" | "depth"> | null,
  created: string[],
) {
  const task = await taskQueries.createTask({
    ...draft.fields,
    title: draft.fields.title!,
    // Subtasks go in the project of their parent, as in the app
    project_id: draft.parentId || !parent ? draft.fields.project_id : parent.project_id,
    status: draft.status,
    content: draft.content,
    parent_id: parent?.id,
    depth: parent ? parent.depth + 1 : 0,
  });
  created.push(task.id);
  for (const label of draft.labels) await labelQueries.addLabelToTask(task.id, label.id);
  for (const subtask of draft.subtasks) await saveDraft(subtask, task, created);
  return task.id;
}

// ─── Changing, with undo ────────────────────────────────────────────

/** One thing that was saved, with what it takes to put it back. */
type Step =
  | { kind: "fields"; task: TaskRow; before: Partial<TaskRow>; after: Partial<TaskRow> }
  | { kind: "move"; task: TaskRow; parentId: string | null }
  | { kind: "label"; task: TaskRow; label: LabelRow; added: boolean }
  | { kind: "next"; tasks: TaskRow[] };

const TEXT_KEYS = ["title", "content", "estimated_min"];

/** Reject when putting these back would overwrite something newer, or is not possible. */
async function checkSteps(steps: Step[]) {
  const ids = [...new Set(steps.flatMap((s) => (s.kind === "next" ? [] : s.task.id)))];
  await Promise.all(ids.map(flushTaskEdits));
  const [tree, labels] = await Promise.all([
    taskQueries.getTaskTree(ids),
    labelQueries.getLabels(),
  ]);
  for (const step of steps) {
    if (step.kind === "next") {
      await checkUntouched(step.tasks);
      continue;
    }
    const { id, title, parent_id, depth } = step.task;
    const current = tree.find((t) => t.id === id);
    if (!current) throw new Error(`Can't undo: ${quote(title)} was deleted.`);
    const changed = new Error(`Can't undo: ${quote(title)} was changed since.`);
    if (step.kind === "fields") {
      const { after } = step;
      const keys = Object.keys(after) as (keyof TaskRow)[];
      if (keys.some((key) => current[key] !== after[key])) throw changed;
      if (hasTaskEdits(id) && keys.some((key) => TEXT_KEYS.includes(key))) throw changed;
    } else if (step.kind === "label") {
      if (!step.added && !labels.some((l) => l.id === step.label.id)) {
        throw new Error(`Can't undo: the label ${quote(step.label.name)} was deleted.`);
      }
    } else {
      if (current.parent_id !== step.parentId) throw changed;
      const below = await taskQueries.getTaskTree([id]);
      if (parent_id && !(await taskQueries.getTaskById(parent_id))) {
        throw new Error(`Can't undo: the task that ${quote(title)} was under was deleted.`);
      }
      const levels = Math.max(...below.map((t) => t.depth)) - current.depth;
      if (below.some((t) => t.id === parent_id) || depth + levels > taskQueries.MAX_TASK_DEPTH) {
        throw new Error(`Can't undo: ${quote(title)} no longer fits where it was.`);
      }
    }
  }
}

async function takeBackStep(step: Step) {
  if (step.kind === "next") {
    await removeTasks(step.tasks.map((t) => t.id));
  } else if (step.kind === "move") {
    await moveTask(step.task.id, step.task.parent_id, step.task.sort_order);
  } else if (step.kind === "label") {
    const put = step.added ? labelQueries.removeLabelFromTask : labelQueries.addLabelToTask;
    await put(step.task.id, step.label.id);
  } else if (!(await taskQueries.replaceTaskFields(step.task.id, step.before, step.after))) {
    throw new Error(`${quote(step.task.title)} was changed in the meantime.`);
  }
}

/** Put everything back, last step first. What is done leaves `steps`, so a retry goes on from there. */
async function takeBack(steps: Step[]) {
  try {
    while (steps.length > 0) {
      await takeBackStep(steps[steps.length - 1]);
      steps.pop();
    }
  } finally {
    emitDataChanged("tasks");
  }
}

interface TaskDiff {
  before: Partial<TaskRow>;
  after: Partial<TaskRow>;
  addedLabels: LabelRow[];
  removedLabels: LabelRow[];
}

/** What the steps changed, by task id. */
function diffsOf(steps: Step[]): Map<string, TaskDiff> {
  const diffs = new Map<string, TaskDiff>();
  for (const step of steps) {
    if (step.kind === "next") continue;
    const { task } = step;
    const diff = diffs.get(task.id) ?? { before: {}, after: {}, addedLabels: [], removedLabels: [] };
    diffs.set(task.id, diff);
    if (step.kind === "label") (step.added ? diff.addedLabels : diff.removedLabels).push(step.label);
    else if (step.kind === "move") {
      diff.before.parent_id = task.parent_id;
      diff.after.parent_id = step.parentId;
    } else {
      Object.assign(diff.before, step.before);
      Object.assign(diff.after, step.after);
    }
  }
  return diffs;
}

/** What changed in one task, such as "due 2030-01-05, priority high". */
function describeDiff({ before, after, addedLabels, removedLabels }: TaskDiff, project?: string) {
  const parts: string[] = [];
  const add = (key: keyof TaskRow, text: string) => key in after && parts.push(text);
  add("title", `renamed from ${quote(before.title ?? "")}`);
  add("status", `status ${after.status?.replace("_", " ")}`);
  add("priority", after.priority === "none" ? "no priority" : `priority ${after.priority}`);
  add("due_date", after.due_date ? `due ${after.due_date}` : "no due date");
  add("due_time", after.due_time ? `at ${after.due_time}` : "no due time");
  add("estimated_min", after.estimated_min ? `estimate ${after.estimated_min} min` : "no estimate");
  add("is_starred", after.is_starred ? "starred" : "star removed");
  add("recurrence_rule", after.recurrence_rule ? "new repeat" : "no repeat");
  add("project_id", project ? `moved to ${quote(project)}` : "no project");
  add("parent_id", after.parent_id ? "moved under another task" : "moved to the top level");
  add("content", "notes");
  if (addedLabels.length > 0) parts.push(`added ${addedLabels.map((l) => quote(l.name)).join(", ")}`);
  if (removedLabels.length > 0) {
    parts.push(`removed ${removedLabels.map((l) => quote(l.name)).join(", ")}`);
  }
  return parts.join(", ");
}

async function summarize(chosen: TaskRow[], diffs: Map<string, TaskDiff>) {
  const own = chosen.flatMap((t) => diffs.get(t.id) ?? []);
  const changed = chosen.filter((t) => diffs.has(t.id));
  // The same arguments were used for all, so the one with the most changes tells the most.
  const [main] = own
    .map((d) => ({ d, size: Object.keys(d.after).length + d.addedLabels.length + d.removedLabels.length }))
    .sort((a, b) => b.size - a.size);
  if (!main) return `Updated ${nameTasks(chosen)}`;
  const { before, after, addedLabels, removedLabels } = main.d;
  const onlyStatus =
    Object.keys(after).every((key) => key === "status" || key === "completed_at") &&
    addedLabels.length + removedLabels.length === 0;
  if (onlyStatus) {
    if (after.status === "done") return `Completed ${nameTasks(changed)}`;
    if (after.status === "cancelled") return `Cancelled ${nameTasks(changed)}`;
    if (before.status === "done" || before.status === "cancelled") return `Reopened ${nameTasks(changed)}`;
  }
  const project = after.project_id
    ? (await projectQueries.getProjectById(after.project_id))?.name
    : undefined;
  return `Changed ${nameTasks(changed)}: ${describeDiff(main.d, project)}`;
}

// ─── Tools ──────────────────────────────────────────────────────────

const taskIds = (use: string) => ({
  type: "array",
  items: { type: "string" },
  description: `Ids of the tasks to ${use}, at most ${MAX_BATCH}`,
});
const labelList = (description: string) => ({
  type: "array",
  items: { type: "string" },
  description: `${description} Label names or ids; they have to exist.`,
});

const editable = {
  priority: { type: "string", enum: PRIORITIES },
  due_date: { type: "string", description: "YYYY-MM-DD. Null for no due date." },
  due_time: { type: "string", description: "HH:MM, 24-hour, local time. Null for no time." },
  estimated_min: { type: "integer", description: "Estimated minutes. Null for no estimate." },
  starred: { type: "boolean" },
  repeat: {
    type: "string",
    description: `${Object.keys(REPEATS).join(", ")}, or an iCalendar rule such as "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO". Completing the task creates the next one. Null for no repeat.`,
  },
};

const newTaskProperties = {
  title: { type: "string" },
  status: { type: "string", enum: ["todo", "in_progress"], description: "Default todo" },
  ...editable,
  notes: { type: "string", description: "Markdown" },
  labels: labelList("Labels to assign."),
};
const subtaskProperties: Record<string, object> = {
  ...newTaskProperties,
  subtasks: {
    type: "array",
    items: { type: "object" },
    description: "One more level of subtasks, with the same fields",
  },
};
const rootProperties: Record<string, object> = {
  ...newTaskProperties,
  project_id: { type: "string", description: "Subtasks get the project of their parent" },
  parent_id: { type: "string", description: "Add it as a subtask of this existing task" },
  subtasks: {
    type: "array",
    items: { type: "object", properties: subtaskProperties, required: ["title"] },
  },
};

const listTasks: ToolSpec = {
  name: "list_tasks",
  description:
    "Find tasks. Combines all filters. Includes subtasks and completed tasks unless filtered out. `total` counts all matches.",
  busy: "Searching tasks",
  properties: {
    search: { type: "string", description: "Text in the title" },
    status: {
      type: "string",
      enum: [...STATUSES, "open"],
      description: "open means todo or in_progress",
    },
    priority: { type: "string", enum: PRIORITIES },
    project_id: { type: "string", description: "Null for tasks without a project" },
    label: { type: "string", description: "Label name or id" },
    parent_id: {
      type: "string",
      description: "Direct subtasks of this task. Null for top-level tasks only.",
    },
    starred: { type: "boolean", description: "true: only starred tasks" },
    overdue: { type: "boolean", description: "true: only open tasks that were due before today" },
    unscheduled: {
      type: "boolean",
      description: "true: only open top-level tasks without a due date, as in Planning",
    },
    date_from: { type: "string", description: "Due on or after this date, YYYY-MM-DD" },
    date_to: { type: "string", description: "Due on or before this date, YYYY-MM-DD" },
    sort_by: { type: "string", enum: SORTS, description: "Default created_at, newest first" },
    limit: { type: "integer", description: "Default 50, at most 100" },
    offset: { type: "integer", description: "How many to skip, to get the next part" },
  },
  run: async (args) => {
    const { search, status, priority, project_id, parent_id, unscheduled } = args;
    if (project_id) await checkProject(project_id);
    if (parent_id) await findTask(parent_id);
    const [label] = args.label ? await findLabels([args.label]) : [];
    const limit = Math.min(MAX_BATCH, Math.max(1, Math.trunc(args.limit ?? 50)));
    const offset = Math.max(0, Math.trunc(args.offset ?? 0));

    const { total, tasks } = await taskQueries.getTasksPage(
      {
        search: search?.trim() || undefined,
        status: status && status !== "open" ? status : undefined,
        hide_completed: status === "open" || (unscheduled && !status) || undefined,
        priority: priority ?? undefined,
        project_id,
        parent_id: unscheduled && parent_id === undefined ? null : parent_id,
        label_id: label?.id,
        is_starred: args.starred ?? undefined,
        smart_list: args.overdue ? "overdue" : undefined,
        unscheduled: unscheduled ?? undefined,
        date_from: args.date_from ? checkDate("date_from", args.date_from) : undefined,
        date_to: args.date_to ? checkDate("date_to", args.date_to) : undefined,
        sort_by: args.sort_by ?? "created_at",
      },
      limit,
      offset,
    );
    const next = offset + tasks.length;
    return {
      data: {
        total,
        tasks: await describeTasks(tasks),
        ...(next < total && tasks.length > 0 && { next_offset: next }),
      },
    };
  },
};

const getTask: ToolSpec = {
  name: "get_task",
  description: "Everything about one task: its notes as Markdown, subtasks, labels, and reminders.",
  busy: "Reading a task",
  properties: {
    task_id: { type: "string" },
    notes_offset: { type: "integer", description: "Continue long notes from this character" },
  },
  required: ["task_id"],
  run: async ({ task_id, notes_offset }) => {
    // Include what the user is typing in it
    await flushTaskEdits(task_id);
    const { chosen, tree } = await loadTree([task_id]);
    const [task] = chosen;
    const below = tree.filter((t) => t.id !== task_id);
    const [[details], subtasks, reminders, notes] = await Promise.all([
      describeTasks(chosen),
      describeTasks(below.slice(0, MAX_BATCH)),
      reminderQueries.getRemindersForTask(task_id),
      documentToMarkdown(task.content),
    ]);
    const start = Math.max(0, Math.trunc(notes_offset ?? 0));
    const end = start + NOTES_CHUNK;
    return {
      data: {
        ...details,
        created_at: localTime(task.created_at),
        updated_at: localTime(task.updated_at),
        completed_at: task.completed_at ? localTime(task.completed_at) : undefined,
        subtasks_total: below.length,
        subtasks,
        ...(below.length > subtasks.length && {
          more_subtasks: "Not all are shown. Use list_tasks with parent_id.",
        }),
        reminders: reminders.map(describeReminder),
        notes: notes.slice(start, end),
        notes_length: notes.length,
        ...(end < notes.length && { next_notes_offset: end }),
        ...(hasTaskEdits(task_id) && {
          warning: "The user has edits in this task that could not be saved yet.",
        }),
      },
    };
  },
};

const createTasks: ToolSpec = {
  name: "create_tasks",
  description: `Create one or more tasks, with their subtasks. At most ${MAX_BATCH} in one call, subtasks included. Subtasks can go ${taskQueries.MAX_TASK_DEPTH} levels deep.`,
  busy: "Creating tasks",
  properties: {
    tasks: {
      type: "array",
      items: { type: "object", properties: rootProperties, required: ["title"] },
    },
  },
  required: ["tasks"],
  run: async ({ tasks }, { signal }) => {
    // Everything is checked before the first task is saved.
    const drafts: Draft[] = [];
    for (const task of tasks) drafts.push(await draftOf(task, 0));
    const total = countDrafts(drafts);
    if (total === 0) throw new Error("tasks is empty.");
    if (total > MAX_BATCH) throw new Error(`Create at most ${MAX_BATCH} tasks at a time.`);
    signal.throwIfAborted();

    const created: string[] = [];
    const roots: string[] = [];
    try {
      for (const draft of drafts) {
        const parent = draft.parentId ? await findTask(draft.parentId) : null;
        roots.push(await saveDraft(draft, parent, created));
      }
    } catch (err) {
      if (created.length > 0) await removeTasks(created);
      throw err;
    }
    emitDataChanged("tasks", created.length === 1 ? created[0] : undefined);

    const { chosen, tree } = await loadTree(roots);
    const extra = tree.length - chosen.length;
    return {
      data: { created: tree.length, tasks: await describeTasks(tree) },
      change: {
        summary: `Created ${chosen.length === 1 ? "task " : ""}${nameTasks(chosen)}${extra > 0 ? ` with ${count(extra, "subtask")}` : ""}`,
        item: chosen.length === 1 ? itemOf(chosen[0]) : undefined,
        undo: async () => {
          await checkUntouched(tree);
          await removeTasks(roots);
        },
      },
    };
  },
};

const checkSaved = (ids: string[]) => {
  if (!ids.some(hasTaskEdits)) return;
  throw new Error(
    "The user has edits in this task that could not be saved. Ask them to open the task and save or discard those first.",
  );
};

/** What the user saw when they were asked, so nothing else is overwritten, deleted, or stopped. */
const askedNotes = new WeakMap<ToolContext, string | null>();
const askedTasks = new WeakMap<ToolContext, Set<string>>();
const askedTimer = new WeakMap<ToolContext, string>();

const updateTasks: ToolSpec = {
  name: "update_tasks",
  description:
    "Change one or more tasks. Only the passed fields change. Use status to complete or reopen: completing also completes the open subtasks, and creates the next task of a repeating one. title and notes work for one task at a time. Use append_notes to add to notes; replacing or clearing existing notes asks the user first.",
  busy: "Updating tasks",
  properties: {
    task_ids: taskIds("change"),
    title: { type: "string" },
    status: { type: "string", enum: STATUSES },
    ...editable,
    project_id: {
      type: "string",
      description: "Null for no project. Subtasks keep their own project.",
    },
    parent_id: {
      type: "string",
      description: "Move it, with its subtasks, under this task. Null moves it to the top level.",
    },
    notes: { type: "string", description: "Markdown that replaces the notes. Null clears them." },
    append_notes: { type: "string", description: "Markdown to add at the end of the notes" },
    add_labels: labelList("Labels to add."),
    remove_labels: labelList("Labels to take off."),
  },
  required: ["task_ids"],
  approval: async (args, ctx) => {
    if (args.notes === undefined) return null;
    const ids = checkIds(args.task_ids);
    if (ids.length > 1) return null;
    await flushTaskEdits(ids[0]);
    checkSaved(ids);
    const { title, content } = await findTask(ids[0]);
    const old = (await documentToMarkdown(content)).trim();
    const text = (args.notes ?? "").trim();
    if (!old || old === text) return null;
    askedNotes.set(ctx, content);
    return {
      title: `${text ? "Replace" : "Clear"} the notes of ${quote(title)}?`,
      description: text
        ? "The new notes take the place of all current notes."
        : "All current notes will be removed.",
      code: `Current notes:\n${old}${text ? `\n\nNew notes:\n${text}` : ""}`,
      confirmLabel: text ? "Replace notes" : "Clear notes",
      destructive: true,
    };
  },
  run: async (args, ctx) => {
    const ids = checkIds(args.task_ids);
    const { status, project_id, parent_id, notes, append_notes } = args;
    const changesNotes = notes !== undefined || !!append_notes;
    if (ids.length > 1 && (args.title !== undefined || changesNotes)) {
      throw new Error("title and notes can only be changed for one task at a time.");
    }
    if (notes !== undefined && append_notes) throw new Error("Pass notes or append_notes, not both.");
    if (status === null) throw new Error("status can't be empty.");
    const fields = fieldsOf(args);
    if (project_id) await checkProject(project_id);
    if (project_id !== undefined) fields.project_id = project_id;
    if (parent_id) await findTask(parent_id);
    const add = await findLabels(args.add_labels);
    const remove = await findLabels(args.remove_labels);

    await Promise.all(ids.map(flushTaskEdits));
    const [{ chosen: before }, labels] = await Promise.all([
      loadTree(ids),
      labelQueries.getLabelsForTasks(ids),
    ]);
    if (changesNotes || "title" in fields || "estimated_min" in fields) checkSaved(ids);
    const { content } = before[0];
    let newContent = content;
    if (append_notes) {
      newContent = await appendMarkdown(content, append_notes);
    } else if (notes !== undefined) {
      const old = (await documentToMarkdown(content)).trim();
      const text = (notes ?? "").trim();
      if (old && old !== text && askedNotes.get(ctx) !== content) {
        throw new Error("The notes were changed after the user was asked. Read the task again.");
      }
      if (old !== text) newContent = text ? await markdownToDocument(notes, content) : null;
    }
    const wanted: Partial<TaskRow> = changesNotes ? { ...fields, content: newContent } : fields;
    ctx.signal.throwIfAborted();

    const steps: Step[] = [];
    let nextIds: string[] = [];
    try {
      for (const task of before) {
        if (parent_id === undefined || parent_id === task.parent_id) continue;
        await moveTask(task.id, parent_id);
        steps.push({ kind: "move", task, parentId: parent_id });
      }
      for (const task of before) {
        const keys = (Object.keys(wanted) as (keyof TaskRow)[]).filter(
          (key) => wanted[key] !== task[key],
        );
        if (keys.length > 0) {
          const pick = (row: Partial<TaskRow>): Partial<TaskRow> =>
            Object.fromEntries(keys.map((key) => [key, row[key]]));
          const [old, after] = [pick(task), pick(wanted)];
          if (!(await taskQueries.replaceTaskFields(task.id, after, old))) {
            throw new Error(`${quote(task.title)} was changed at the same time. Read it again.`);
          }
          steps.push({ kind: "fields", task, before: old, after });
        }
        const has = (label: LabelRow) => labels.get(task.id)!.some((l) => l.id === label.id);
        for (const label of add.filter((l) => !has(l) && !remove.includes(l))) {
          await labelQueries.addLabelToTask(task.id, label.id);
          steps.push({ kind: "label", task, label, added: true });
        }
        for (const label of remove.filter(has)) {
          await labelQueries.removeLabelFromTask(task.id, label.id);
          steps.push({ kind: "label", task, label, added: false });
        }
      }
      // Last, because the next task of a series copies the other fields.
      if (status) {
        const result = await setTasksStatus(ids, status);
        nextIds = result.nextIds;
        for (const { before: old, after } of result.changed) {
          steps.push({
            kind: "fields",
            task: old,
            before: { status: old.status, completed_at: old.completed_at },
            after: { status: after.status, completed_at: after.completed_at },
          });
        }
      }
    } catch (err) {
      try {
        await takeBack(steps);
      } catch (undoError) {
        throw new Error(
          `${errorText(err)} Some of the changes were already made and could not be taken back: ${errorText(undoError)}`,
        );
      }
      throw err;
    }

    if (steps.length === 0) throw new Error("Nothing was changed: the tasks already are like this.");
    emitDataChanged("tasks", ids.length === 1 ? ids[0] : undefined);

    const next = await taskQueries.getTaskTree(nextIds);
    if (next.length > 0) steps.push({ kind: "next", tasks: next });
    const diffs = diffsOf(steps);
    const { chosen } = await loadTree(ids);
    const alsoClosed = [...diffs.keys()].filter((id) => !ids.includes(id)).length;
    const summary = await summarize(chosen, diffs);
    return {
      data: {
        tasks: await describeTasks(chosen),
        ...(alsoClosed > 0 && { subtasks_also_completed: alsoClosed }),
        ...(next.length > 0 && { next_repeats: await describeTasks(next) }),
      },
      change: {
        summary: alsoClosed > 0 ? `${summary} and ${count(alsoClosed, "subtask")}` : summary,
        item: chosen.length === 1 ? itemOf(chosen[0]) : undefined,
        undo: async () => {
          await checkSteps(steps);
          await takeBack(steps);
        },
      },
    };
  },
};

const deleteTasks: ToolSpec = {
  name: "delete_tasks",
  description: "Permanently delete tasks and all their subtasks. The user is asked first.",
  busy: "Deleting tasks",
  properties: { task_ids: taskIds("delete") },
  required: ["task_ids"],
  approval: async ({ task_ids }, ctx) => {
    const { chosen, tree } = await loadTree(checkIds(task_ids));
    askedTasks.set(ctx, new Set(tree.map((t) => t.id)));
    const extra = tree.length - chosen.length;
    const single = chosen.length === 1;
    const also =
      extra > 0 ? ` This also deletes ${single ? "its" : "their"} ${count(extra, "subtask")}.` : "";
    return {
      title: single ? `Delete the task ${quote(chosen[0].title)}?` : `Delete ${chosen.length} tasks?`,
      description: `${single ? "It" : "They"} will be permanently deleted, with notes and reminders.${also}`,
      code: single ? undefined : chosen.map((t) => t.title || "Untitled").join("\n"),
      confirmLabel: single ? "Delete task" : "Delete tasks",
      destructive: true,
    };
  },
  run: async ({ task_ids }, ctx) => {
    const ids = checkIds(task_ids);
    const { chosen, tree } = await loadTree(ids);
    const added = tree.find((t) => !askedTasks.get(ctx)?.has(t.id));
    if (added) {
      throw new Error(
        `${quote(added.title)} was added below these tasks after the user was asked. Nothing was deleted. Ask again.`,
      );
    }
    await removeTasks(ids);
    const extra = tree.length - chosen.length;
    return {
      data: { deleted: tree.length },
      change: {
        summary: `Deleted ${nameTasks(chosen)}${extra > 0 ? ` and ${count(extra, "subtask")}` : ""}`,
      },
    };
  },
};

const listLabels: ToolSpec = {
  name: "list_labels",
  description: "All task labels.",
  busy: "Reading labels",
  properties: {},
  run: async () => {
    const labels = await labelQueries.getLabels();
    return { data: { total: labels.length, labels } };
  },
};

const createLabel: ToolSpec = {
  name: "create_label",
  description: "Create a task label. Assign it with update_tasks.",
  busy: "Creating a label",
  properties: {
    name: { type: "string" },
    color: { type: "string", description: "Such as #ef4444. Default gray." },
  },
  required: ["name"],
  run: async (args) => {
    const name = args.name.trim();
    if (!name) throw new Error("name can't be empty.");
    if (args.color && !/^#[0-9a-f]{6}$/i.test(args.color)) {
      throw new Error("color must be written as #rrggbb.");
    }
    const labels = await labelQueries.getLabels();
    if (labels.some((l) => l.name.toLowerCase() === name.toLowerCase())) {
      throw new Error(`The label ${quote(name)} already exists.`);
    }
    const store = useTaskStore.getState();
    const label = await store.createLabel({ name, color: args.color ?? undefined });
    return {
      data: label,
      change: {
        summary: `Created label ${quote(name)}`,
        undo: async () => {
          if (!(await labelQueries.getLabelById(label.id))) {
            throw new Error("Can't undo: the label was already deleted.");
          }
          if ((await labelQueries.countTasksWithLabel(label.id)) > 0) {
            throw new Error("Can't undo: the label is used by tasks now. Delete it instead.");
          }
          if (!(await store.deleteLabel(label.id))) throw new Error("The label was not deleted.");
        },
      },
    };
  },
};

const deleteLabel: ToolSpec = {
  name: "delete_label",
  description: "Delete a task label. The tasks stay. The user is asked first.",
  busy: "Deleting a label",
  properties: { label: { type: "string", description: "Label name or id" } },
  required: ["label"],
  approval: async (args) => {
    const [label] = await findLabels([args.label]);
    const tasks = await labelQueries.countTasksWithLabel(label.id);
    return {
      title: `Delete the label ${quote(label.name)}?`,
      description:
        tasks === 0
          ? "No tasks use this label."
          : `It will be removed from ${count(tasks, "task")}. The tasks stay.`,
      confirmLabel: "Delete label",
      destructive: true,
    };
  },
  run: async (args) => {
    const [label] = await findLabels([args.label]);
    if (!(await useTaskStore.getState().deleteLabel(label.id))) {
      throw new Error("The label could not be deleted.");
    }
    return {
      data: { deleted: label.name },
      change: { summary: `Deleted label ${quote(label.name)}` },
    };
  },
};

const updateReminders: ToolSpec = {
  name: "update_reminders",
  description: "Add or remove reminders of a task. get_task shows the present ones.",
  busy: "Updating reminders",
  properties: {
    task_id: { type: "string" },
    add: {
      type: "array",
      items: { type: "string" },
      description: "Local times in the future, written as YYYY-MM-DDTHH:MM",
    },
    remove: { type: "array", items: { type: "string" }, description: "Ids of reminders" },
  },
  required: ["task_id"],
  run: async (args) => {
    const task = await findTask(args.task_id);
    const present = await reminderQueries.getRemindersForTask(task.id);
    const removed = [...new Set<string>(args.remove ?? [])].map((id) => {
      const reminder = present.find((r) => r.id === id);
      if (!reminder) throw new Error(`Unknown reminder of this task: ${id}. Use get_task.`);
      return reminder;
    });
    const times = [...new Set<string>(args.add ?? [])].map((text) => {
      const [date, time] = String(text).split("T");
      checkDate("The date of a reminder", date);
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time ?? "")) {
        throw new Error("Write a reminder as YYYY-MM-DDTHH:MM, in local time.");
      }
      const at = dayjs(`${date}T${time}`);
      if (!at.isAfter(dayjs())) throw new Error(`${text} is not in the future.`);
      const remindAt = at.toISOString();
      if (present.some((r) => r.remind_at === remindAt && !removed.includes(r))) {
        throw new Error(`There already is a reminder at ${text}.`);
      }
      return remindAt;
    });
    if (times.length + removed.length === 0) throw new Error("Pass add or remove.");

    const added: ReminderRow[] = [];
    const gone: ReminderRow[] = [];
    const undo = async () => {
      if (!(await taskQueries.getTaskById(task.id))) {
        throw new Error("Can't undo: the task was deleted.");
      }
      for (const reminder of added) await reminderQueries.deleteReminder(reminder.id);
      for (const reminder of gone) await reminderQueries.restoreReminder(reminder);
      emitDataChanged("tasks", task.id);
    };
    try {
      for (const remind_at of times) {
        added.push(await reminderQueries.createReminder({ task_id: task.id, remind_at }));
      }
      for (const reminder of removed) {
        await reminderQueries.deleteReminder(reminder.id);
        gone.push(reminder);
      }
    } catch (err) {
      await undo();
      throw err;
    }
    emitDataChanged("tasks", task.id);

    const parts = [
      added.length > 0 &&
        `added ${count(added.length, "reminder")} (${added.map((r) => dayjs(r.remind_at).format("YYYY-MM-DD HH:mm")).join(", ")})`,
      gone.length > 0 && `removed ${count(gone.length, "reminder")}`,
    ].filter(Boolean);
    const text = parts.join(" and ");
    const reminders = await reminderQueries.getRemindersForTask(task.id);
    return {
      data: { task_id: task.id, reminders: reminders.map(describeReminder) },
      change: {
        summary: `${text[0].toUpperCase()}${text.slice(1)} for ${quote(task.title)}`,
        item: itemOf(task),
        undo,
      },
    };
  },
};

const getDay: ToolSpec = {
  name: "get_day",
  description:
    "The plan of one day: its tasks, and how many tasks are overdue as of today or have no date yet. Plan tasks by setting due_date with update_tasks.",
  busy: "Reading the plan",
  properties: {
    date: { type: "string", description: "YYYY-MM-DD, default today" },
    offset: { type: "integer", description: "How many tasks to skip, to get the next part" },
  },
  run: async (args) => {
    const date = args.date ? checkDate("date", args.date) : today();
    const [tasks, overdue, unscheduled] = await Promise.all([
      planningQueries.getTasksForDate(date),
      planningQueries.getOverdueTasks(today()),
      planningQueries.getUnscheduledTasks(),
    ]);
    const open = tasks.filter(isOpen);
    const offset = Math.max(0, Math.trunc(args.offset ?? 0));
    const end = offset + MAX_BATCH;
    return {
      data: {
        date,
        total: tasks.length,
        open: open.length,
        estimated_min_open: open.reduce((sum, t) => sum + (t.estimated_min ?? 0), 0),
        tasks: await describeTasks(tasks.slice(offset, end)),
        ...(end < tasks.length && { next_offset: end }),
        overdue_count: overdue.length,
        unscheduled_count: unscheduled.length,
        details: "list_tasks with overdue or unscheduled shows those.",
      },
    };
  },
};

const pomodoroPhase = () => {
  const { status, pausedFrom } = usePomodoroStore.getState();
  return pausedFrom ?? status;
};

const timerKey = () => `${pomodoroPhase()}:${usePomodoroStore.getState().sessionId}`;

async function describePomodoro() {
  const { status, secondsLeft, linkedTaskId } = usePomodoroStore.getState();
  const task = linkedTaskId ? await taskQueries.getTaskById(linkedTaskId) : undefined;
  const phase = pomodoroPhase();
  return {
    phase: phase === "working" ? "focus" : phase,
    paused: status === "paused",
    minutes_left: phase === "idle" ? undefined : Math.ceil(secondsLeft / 60),
    task: task && { id: task.id, title: task.title },
  };
}

const getPomodoro: ToolSpec = {
  name: "get_pomodoro",
  description: "The Pomodoro timer, and today's focus sessions.",
  busy: "Reading the Pomodoro timer",
  properties: {},
  run: async () => {
    const store = usePomodoroStore.getState();
    store.tick();
    await store.saveEndedSessions();
    const sessions = await pomodoroQueries.getTodaySessions();
    const ids = [...new Set(sessions.flatMap((s) => s.task_id ?? []))];
    const tasks = await taskQueries.getTaskTree(ids);
    const completed = sessions.filter((s) => s.completed);
    return {
      data: {
        timer: await describePomodoro(),
        completed_today: completed.length,
        focus_minutes_today: completed.reduce((sum, s) => sum + s.duration_min, 0),
        total: sessions.length,
        sessions: sessions.slice(0, MAX_BATCH).map((s) => ({
          started_at: localTime(s.started_at),
          duration_min: s.duration_min,
          completed: s.completed === 1,
          running: !s.ended_at && s.id === usePomodoroStore.getState().sessionId,
          task: tasks.find((t) => t.id === s.task_id)?.title,
        })),
      },
    };
  },
};

const controlPomodoro: ToolSpec = {
  name: "control_pomodoro",
  description:
    "Control the Pomodoro timer. start begins a focus session, or changes the task of the one that runs. stop ends the timer, and skip goes from focus to the break or ends the break. A focus session that is stopped or skipped does not count, so the user is asked first.",
  busy: "Controlling the Pomodoro timer",
  properties: {
    action: { type: "string", enum: ["start", "pause", "resume", "stop", "skip"] },
    task_id: { type: "string", description: "For start: the task to focus on" },
  },
  required: ["action"],
  approval: ({ action }, ctx) => {
    if (action !== "stop" && action !== "skip") return null;
    usePomodoroStore.getState().tick();
    askedTimer.set(ctx, timerKey());
    if (pomodoroPhase() !== "working") return null;
    return {
      title: action === "stop" ? "Stop this focus session?" : "Skip to the break?",
      description: "The focus session that is running won't count as completed.",
      confirmLabel: action === "stop" ? "Stop session" : "Skip to break",
      destructive: true,
    };
  },
  run: async ({ action, task_id }, ctx) => {
    const store = usePomodoroStore.getState();
    const task = task_id ? await findTask(task_id) : null;
    if (task && action !== "start") throw new Error("task_id only works with start.");
    store.tick();
    const { status, linkedTaskId } = usePomodoroStore.getState();
    const phase = pomodoroPhase();
    let summary: string;

    if (action === "start") {
      const on = task ? ` on ${quote(task.title)}` : "";
      if (phase === "working") {
        if (!task || task.id === linkedTaskId) {
          throw new Error(
            status === "paused"
              ? "A focus session is paused. Use resume."
              : "A focus session is already running.",
          );
        }
        await store.focusTask(task.id);
        summary = `Focusing${on} now`;
      } else {
        await store.start(task?.id ?? null);
        summary = `Started a focus session${on}`;
      }
      const now = usePomodoroStore.getState();
      if (pomodoroPhase() !== "working" || (task && now.linkedTaskId !== task.id)) {
        throw new Error("The timer could not be started.");
      }
      // The timer runs, and tells when it is done, in that window.
      await openTodayWindow();
    } else if (phase === "idle") {
      throw new Error("The timer is not running.");
    } else if (action === "pause") {
      if (status === "paused") throw new Error("The timer is already paused.");
      store.pause();
      summary = "Paused the Pomodoro timer";
    } else if (action === "resume") {
      if (status !== "paused") throw new Error("The timer is not paused.");
      store.resume();
      await openTodayWindow();
      summary = "Resumed the Pomodoro timer";
    } else if (askedTimer.get(ctx) !== timerKey()) {
      throw new Error("The timer went on to something else after the user was asked. Check get_pomodoro.");
    } else if (action === "stop") {
      store.reset();
      summary = phase === "working" ? "Stopped the focus session" : "Ended the break";
    } else {
      store.skip();
      summary = phase === "working" ? "Skipped to the break" : "Ended the break";
    }
    return {
      data: await describePomodoro(),
      change: { summary, item: task ? itemOf(task) : undefined },
    };
  },
};

export const tasksTools: ToolModule = {
  name: "tasks",
  description: "Tasks, subtasks, labels, reminders, planning, and Pomodoro",
  tools: [
    listTasks,
    getTask,
    createTasks,
    updateTasks,
    deleteTasks,
    listLabels,
    createLabel,
    deleteLabel,
    updateReminders,
    getDay,
    getPomodoro,
    controlPomodoro,
  ],
};

// @vitest-environment jsdom
import type { DatabaseSync as Sqlite } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { StoredFile } from "@/lib/storedFiles";
import type { Draft, Meaning } from "../types";

// Vite does not know this module as one of Node in the environment of a browser
const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
const { readFileSync } = process.getBuiltinModule("node:fs");

let sqlite: Sqlite;
let failOn: RegExp | null = null;
let linkTitle: string | null = null;
const deletedFiles: string[] = [];

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {},
  invoke: async (command: string, args: { sql: string; params: string[]; id: string; ids: string[] }) => {
    if (command === "stored_file_path") return `/data/files/${args.id}/surat.pdf`;
    if (command === "stored_files_delete") return void deletedFiles.push(...args.ids);
    if (command === "link_title") return linkTitle;
    if (failOn?.test(args.sql)) throw "Execute error: disk is full";
    const statement = sqlite.prepare(args.sql);
    if (command === "db_query") return statement.all(...args.params).map((row) => ({ ...row }));
    return { rows_affected: Number(statement.run(...args.params).changes), last_insert_id: null };
  },
}));
vi.mock("@/lib/dataEvents", () => ({ emitDataChanged: vi.fn() }));
vi.mock("@/db/client", async () => {
  const { Kysely } = await import("kysely");
  const { LibsqlDialect } = await import("@/db/libsql-dialect");
  return { db: new Kysely({ dialect: LibsqlDialect }) };
});

const { removeFromShelf, saveDraft, shelfToPage, shelfToTask } = await import("../save");
const { forgetFiles } = await import("../forgetFiles");
const { DRAFT_KEY, newDraft } = await import("../draft");
const { emitDataChanged } = await import("@/lib/dataEvents");
const { cancelAutosave, hasPendingAutosave, scheduleAutosave } = await import("@/lib/autosave");
const { onContentReplaced, pageContentKey } = await import("@/lib/contentDrafts");
const { storedFileUrl } = await import("@/lib/storedFiles");
const pages = await import("@/db/queries/pages");
const projects = await import("@/db/queries/projects");
const reminders = await import("@/db/queries/reminders");
const shelf = await import("@/db/queries/shelf");
const tasks = await import("@/db/queries/tasks");

const MIGRATIONS = [
  "001_initial",
  "004_project_category",
  "011_starred_tasks",
  "012_due_time",
  "013_recurring_tasks",
  "014_reminders",
  "028_shelf",
];

const PICTURE: StoredFile = { id: "0b6ac5a4-1111-4222-8333-444455556666", name: "error.png", size: 9, type: "image/png" };
const PDF: StoredFile = { id: "7c1d2e3f-1111-4222-8333-444455556666", name: "surat.pdf", size: 9, type: "application/pdf" };

const line = (type: string, text: string, props = {}, children: object[] = []) => ({
  id: `id ${text}`,
  type,
  props,
  content: text ? [{ type: "text", text, styles: {} }] : [],
  children,
});
const doc = (...blocks: object[]) => JSON.stringify(blocks);
const NOTE = doc(
  line("paragraph", "Pak Dedi minta dua hal"),
  line("checkListItem", "Kirim notulen", { checked: true }),
  line("checkListItem", "Cek API", {}, [
    line("checkListItem", "Tanya harga"),
    line("paragraph", "Lewat surel saja"),
  ]),
  line("paragraph", ""),
);

const draft = (data: Partial<Draft>): Draft => ({ ...newDraft(), ...data });
const meaning = (data: Partial<Meaning>): Meaning => ({
  title: "",
  date: null,
  time: null,
  repeat: null,
  priority: null,
  projectId: null,
  destination: "shelf",
  ...data,
});

const events = () => vi.mocked(emitDataChanged).mock.calls.map(([kind]) => kind);
const count = (table: string) => sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n;
const textsOf = (content: string | null) =>
  JSON.parse(content ?? "[]").map((b: { content?: { text?: string }[] }) => b.content?.map((c) => c.text).join(""));

let projectId: string;

beforeEach(async () => {
  failOn = null;
  linkTitle = null;
  deletedFiles.length = 0;
  localStorage.clear();
  sqlite = new DatabaseSync(":memory:");
  for (const name of MIGRATIONS) sqlite.exec(readFileSync(`src/db/migrations/${name}.sql`, "utf8"));
  sqlite.exec("PRAGMA foreign_keys = ON");
  projectId = (await projects.createProject({ name: "E-Office" })).id;
  vi.mocked(emitDataChanged).mockClear();
});
afterEach(() => vi.useRealTimers());

const everything = () =>
  saveDraft(
    draft({ line: "cek server 1 jan 2099 jam 9 @E-Office", note: NOTE, files: [PICTURE, PDF] }),
    meaning({
      title: "cek server",
      date: "2099-01-01",
      time: "09:00",
      repeat: "RRULE:FREQ=DAILY",
      priority: "high",
      projectId,
      destination: "task",
    }),
  );

it("makes a task with its steps, reminder, and files, and undo takes all of it away", async () => {
  const saved = await everything();
  const [task] = await tasks.getRootTasks();
  expect(task).toMatchObject({
    title: "cek server",
    due_date: "2099-01-01",
    due_time: "09:00",
    recurrence_rule: "RRULE:FREQ=DAILY",
    priority: "high",
    project_id: projectId,
  });
  expect(saved).toMatchObject({ kind: "task", path: `/tasks?selected=${task.id}` });
  expect(saved.text).toBe("Added to Tasks for Jan 1, 2099 09:00");
  expect(saved.detail).toBe("“cek server” in E-Office with 3 steps");

  const steps = await tasks.getSubtasks(task.id);
  expect(steps.map((s) => [s.title, s.status, s.depth, s.project_id])).toEqual([
    ["Kirim notulen", "done", 1, projectId],
    ["Cek API", "todo", 1, projectId],
    ["Tanya harga", "todo", 1, projectId],
  ]);
  // What was below an item and is no item stays with it
  expect(textsOf(steps[1].content)).toEqual(["Lewat surel saja"]);

  expect(JSON.parse(task.content!)).toMatchObject([
    { type: "paragraph", content: [{ text: "Pak Dedi minta dua hal" }] },
    { type: "image", props: { name: "error.png", url: storedFileUrl(PICTURE) } },
    { content: [{ type: "fileMention", props: { name: "surat.pdf", path: `/data/files/${PDF.id}/surat.pdf` } }] },
  ]);
  const [reminder] = await reminders.getRemindersForTask(task.id);
  expect(new Date(reminder.remind_at)).toEqual(new Date("2099-01-01T09:00"));
  expect(events()).toEqual(["tasks"]);

  const other = await tasks.createTask({ title: "other" });
  await Promise.all([saved.undo(), saved.undo()]);
  expect((await tasks.getTasks()).map((t) => t.id)).toEqual([other.id]);
  expect(count("reminders")).toBe(0);
});

it.each([/insert into "reminders"/, /UPDATE tasks SET status/])("leaves nothing behind when %s fails", async (sql) => {
  failOn = sql;
  await expect(everything()).rejects.toBe("Execute error: disk is full");
  expect(count("tasks")).toBe(0);
  expect(events()).toEqual([]);
});

it("does not add a reminder for a time that is over, or a picture that the note shows", async () => {
  const note = doc({ type: "image", props: { url: storedFileUrl(PICTURE) } });
  await saveDraft(
    draft({ note, files: [PICTURE] }),
    meaning({ title: "old", date: "2020-01-01", time: "09:00", destination: "task" }),
  );
  const [task] = await tasks.getTasks();
  expect(JSON.parse(task.content!)).toMatchObject(JSON.parse(note));
  expect(JSON.parse(task.content!)).toHaveLength(1);
  expect(count("reminders")).toBe(0);
});

it("makes a page in a project, with the day in its title", async () => {
  const saved = await saveDraft(
    draft({ line: "Rapat besok @E-Office", note: NOTE }),
    meaning({ title: "Rapat", date: "2099-01-01", projectId, destination: "page" }),
  );
  const [item] = await pages.getPagesByProject(projectId);
  expect(item.title).toBe("Rapat besok");
  expect(textsOf((await pages.getPageById(item.id))!.content)).toEqual([
    "Pak Dedi minta dua hal",
    "Kirim notulen",
    "Cek API",
  ]);
  expect(saved).toMatchObject({ text: "Saved to E-Office", path: `/projects/${projectId}/pages/${item.id}` });
  expect(events()).toEqual(["pages"]);
  await saved.undo();
  expect(count("pages")).toBe(0);

  await expect(saveDraft(draft({ line: "x" }), meaning({ title: "x", destination: "page" }))).rejects.toThrow(
    "Choose a project",
  );
});

it("puts the whole line on the Shelf, and nothing when there is nothing", async () => {
  const saved = await saveDraft(
    draft({ line: " cek  server besok ", files: [PDF], source: "dropped" }),
    meaning({ title: "cek server", date: "2099-01-01" }),
  );
  expect(await shelf.getShelfItems()).toMatchObject([
    { title: "cek server besok", content: null, url: null, files: [PDF], source: "dropped" },
  ]);
  expect(events()).toEqual(["shelf"]);
  await saved.undo();
  expect(count("shelf_items")).toBe(0);

  await saveDraft(draft({ files: [PICTURE] }), meaning({}));
  expect((await shelf.getShelfItems())[0].title).toBe("error.png");
  await expect(saveDraft(draft({ note: doc(line("paragraph", "")) }), meaning({}))).rejects.toThrow("nothing to save");
});

it("gives a link the title of its page, unless it has another name by then", async () => {
  linkTitle = "Laravel 13 upgrade guide";
  const link = () => saveDraft(draft({ line: "https://laravel.com/docs" }), meaning({ title: "https://laravel.com/docs" }));
  await link();
  await vi.waitFor(async () =>
    expect(await shelf.getShelfItems()).toMatchObject([
      { title: "Laravel 13 upgrade guide", url: "https://laravel.com/docs" },
    ]),
  );
});

const shelfItem = (data = {}) =>
  shelf.createShelfItem({ title: "rapat e-office", content: NOTE, files: [PICTURE], ...data });

it("makes a task of a thing on the Shelf, and undo puts it back as it was", async () => {
  const item = await shelfItem();
  const saved = await shelfToTask(item, meaning({ title: "Rapat", destination: "task" }));
  expect(count("shelf_items")).toBe(0);
  expect((await tasks.getRootTasks())[0].title).toBe("Rapat");
  expect(events().sort()).toEqual(["shelf", "tasks"]);
  await expect(shelfToTask(item, meaning({}))).rejects.toThrow("no longer on the Shelf");

  await saved.undo();
  expect(await shelf.getShelfItems()).toEqual([item]);
  expect(count("tasks")).toBe(0);
});

it("changes nothing when it can't be taken off the Shelf", async () => {
  const item = await shelfItem();
  const page = await pages.createPage({ project_id: projectId, title: "Catatan", content: NOTE });
  failOn = /delete from "shelf_items"/;
  await expect(shelfToTask(item, meaning({}))).rejects.toBeTruthy();
  await expect(shelfToPage(item, { projectId, pageId: null })).rejects.toBeTruthy();
  await expect(shelfToPage(item, { projectId, pageId: page.id })).rejects.toBeTruthy();
  expect(count("tasks")).toBe(0);
  expect(count("pages")).toBe(1);
  expect((await pages.getPageById(page.id))!.content).toBe(NOTE);
  expect(await shelf.getShelfItems()).toEqual([item]);
  expect(events()).toEqual([]);
});

it("can go on with an undo that failed halfway", async () => {
  const saved = await shelfToTask(await shelfItem(), meaning({}));
  failOn = /delete from "tasks"/;
  await expect(saved.undo()).rejects.toBeTruthy();
  expect(count("shelf_items")).toBe(1);
  failOn = null;
  await saved.undo();
  expect(count("shelf_items")).toBe(1);
  expect(count("tasks")).toBe(0);
});

it("adds to the end of a page that is open, after what is being typed there", async () => {
  const page = await pages.createPage({ project_id: projectId, title: "Catatan", content: doc(line("paragraph", "old")) });
  const key = pageContentKey(page.id);
  const shown: (string | null)[] = [];
  const close = onContentReplaced(key, (content) => shown.push(content));
  const type = (text: string) =>
    scheduleAutosave(key, () => doc(line("paragraph", text)), (content) => pages.updatePage(page.id, { content }));
  type("typed");

  const saved = await shelfToPage(await shelfItem(), { projectId, pageId: page.id });
  const content = (await pages.getPageById(page.id))!.content!;
  expect(textsOf(content).slice(0, 3)).toEqual(["typed", "rapat e-office", "Pak Dedi minta dua hal"]);
  expect(content).toContain(PICTURE.id);
  expect(shown).toEqual([content]);
  expect(saved.detail).toBe("At the end of “Catatan”");
  expect(events().sort()).toEqual(["pages", "shelf"]);

  // Something written above it after that stays
  const edited = JSON.stringify([line("paragraph", "new"), ...JSON.parse(content)]);
  await pages.updatePage(page.id, { content: edited });
  await saved.undo();
  expect(textsOf((await pages.getPageById(page.id))!.content)).toEqual(["new", "typed"]);
  expect(count("shelf_items")).toBe(1);
  expect(hasPendingAutosave(key)).toBe(false);
  cancelAutosave(key);
  close();
});

// ── Files ───────────────────────────────────────────────────────────

it("deletes the files of a removed thing after 10 minutes, but not after undo", async () => {
  vi.useFakeTimers();
  const content = doc({ type: "image", props: { url: storedFileUrl(PICTURE) } });
  const item = await shelfItem({ content, files: [PDF] });
  const saved = await removeFromShelf(item);
  expect(saved).toMatchObject({ text: "Deleted rapat e-office", detail: "Its files go too", path: null });
  await vi.advanceTimersByTimeAsync(9 * 60_000);
  expect(deletedFiles).toEqual([]);
  await saved.undo();
  await vi.advanceTimersByTimeAsync(20 * 60_000);
  expect(deletedFiles).toEqual([]);
  expect(await shelf.getShelfItems()).toEqual([item]);

  await removeFromShelf(item);
  await vi.advanceTimersByTimeAsync(10 * 60_000 + 100);
  expect(deletedFiles.sort()).toEqual([PICTURE.id, PDF.id].sort());
});

it("keeps a file that a task, page, project, other thing, or the draft still points to", async () => {
  vi.useFakeTimers();
  const ids = ["1", "2", "3", "4", "5", "6"].map((n) => `${n}b6ac5a4-1111-4222-8333-444455556666`);
  const [task, page, project, item, kept, unused] = ids;
  const shows = (id: string) => doc({ type: "image", props: { url: storedFileUrl({ id, type: "image/png" }) } });
  await tasks.createTask({ title: "a", content: shows(task) });
  await pages.createPage({ project_id: projectId, title: "a", content: shows(page) });
  await projects.updateProject(projectId, { content: shows(project) });
  await shelfItem({ files: [{ ...PDF, id: item }] });
  localStorage.setItem(DRAFT_KEY, JSON.stringify(draft({ note: shows(kept) })));
  forgetFiles(ids);
  await vi.advanceTimersByTimeAsync(10 * 60_000 + 100);
  expect(deletedFiles).toEqual([unused]);
});

it("goes on with the files of last time when it starts again", async () => {
  vi.useFakeTimers();
  forgetFiles([PDF.id]);
  // The window is closed, so its timers are gone
  vi.clearAllTimers();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(deletedFiles).toEqual([]);

  vi.resetModules();
  await import("../forgetFiles");
  await vi.advanceTimersByTimeAsync(10 * 60_000 + 100);
  expect(deletedFiles).toEqual([PDF.id]);
});

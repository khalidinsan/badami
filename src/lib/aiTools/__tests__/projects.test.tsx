// @vitest-environment jsdom
import type { DatabaseSync as Sqlite } from "node:sqlite";
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ToolArgs } from "../types";

// Vite can't bundle an import of it for jsdom.
const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
let sqlite: Sqlite;
/** Runs just before the next statement that matches, such as someone typing */
let before: { sql: RegExp; run: () => void } | null = null;

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, { sql, params }: { sql: string; params: any[] }) => {
    if (before?.sql.test(sql)) {
      const { run } = before;
      before = null;
      run();
    }
    const statement = sqlite.prepare(sql);
    if (command === "db_query") return statement.all(...params).map((row) => ({ ...row }));
    return { rows_affected: Number(statement.run(...params).changes), last_insert_id: null };
  },
}));
vi.mock("@/lib/dataEvents", () => ({
  emitDataChanged: vi.fn(),
  onDataChanged: vi.fn(),
  useDataChanged: vi.fn(),
}));
vi.mock("@/db/client", async () => {
  const { Kysely } = await import("kysely");
  const { LibsqlDialect } = await import("@/db/libsql-dialect");
  return { db: new Kysely({ dialect: LibsqlDialect }) };
});

const { projectsTools } = await import("../projects");
const { useSavedContent } = await import("@/hooks/useSavedContent");
const { cancelAutosave, flushAutosave, hasPendingAutosave, scheduleAutosave } = await import("@/lib/autosave");
const { pageContentKey, pageTitleKey } = await import("@/lib/contentDrafts");
const { useProjectStore } = await import("@/stores/projectStore");
const { useAppTabStore } = await import("@/stores/appTabStore");
const projectQueries = await import("@/db/queries/projects");
const pageQueries = await import("@/db/queries/pages");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const spec = (name: string) => projectsTools.tools.find((t) => t.name === name)!;
const ctx = { signal: new AbortController().signal, inputs: {} };
/** As the user who agrees, after `meanwhile` */
const run = async (name: string, args: ToolArgs, meanwhile?: () => Promise<unknown>) => {
  const ctx = { signal: new AbortController().signal, inputs: {} };
  await spec(name).approval?.(args, ctx);
  await meanwhile?.();
  const { data, change } = await spec(name).run(args, ctx);
  return { data: data as any, change };
};
const doc = (...lines: string[]) =>
  JSON.stringify(
    lines.map((text, i) => ({
      id: `b${i}`,
      type: "paragraph",
      props: { textColor: "red" },
      content: [{ type: "text", text, styles: {} }],
      children: [],
    })),
  );
const contentOf = async (id: string) => (await pageQueries.getPageById(id))!.content;

let project: Awaited<ReturnType<typeof projectQueries.createProject>>;
let page: Awaited<ReturnType<typeof pageQueries.createPage>>;

beforeEach(async () => {
  before = null;
  sqlite = new DatabaseSync(":memory:");
  for (const name of [
    "001_initial",
    "004_project_category",
    "005_project_categories",
    "006_server_module",
    "007_server_optional_project",
    "008_credential_module",
    "023_vault_verifier",
    "027_vault_v2",
    "009_api_module",
    "016_server_enhancement",
    "017_db_client_module",
    "021_local_dev_module",
  ]) {
    sqlite.exec(readFileSync(`src/db/migrations/${name}.sql`, "utf8"));
  }
  sqlite.exec("PRAGMA foreign_keys = ON");
  project = await projectQueries.createProject({ name: "Alpha" });
  page = await pageQueries.createPage({
    project_id: project.id,
    title: "Plan",
    content: doc("first", "second"),
  });
  await useProjectStore.getState().loadProjects();
});

it("undoes an edit to the exact old text, but not after a later edit", async () => {
  const { change } = await run("edit_page", { page_id: page.id, action: "append", markdown: "- new" });
  expect((await contentOf(page.id))!.startsWith(page.content!.slice(0, -1))).toBe(true);
  await change!.undo!();
  expect(await contentOf(page.id)).toBe(page.content);

  const second = await run("edit_page", {
    page_id: page.id,
    action: "replace_passage",
    passage: "first",
    markdown: "1st",
  });
  await pageQueries.updatePage(page.id, { content: doc("mine") });
  await expect(second.change!.undo!()).rejects.toThrow("was changed since");
  expect(await contentOf(page.id)).toBe(doc("mine"));
});

it("edits the overview of a project, and an empty one goes back to empty", async () => {
  const { change } = await run("edit_page", {
    project_id: project.id,
    action: "replace_all",
    markdown: "# Goal",
  });
  expect((await run("get_project", { id: project.id })).data.overview.text).toBe("# Goal");
  await change!.undo!();
  expect((await projectQueries.getProjectById(project.id))!.content).toBeNull();
});

it("changes nothing when the passage is ambiguous or missing", async () => {
  await pageQueries.updatePage(page.id, { content: doc("same", "same") });
  for (const passage of ["same", "other"]) {
    await expect(
      run("edit_page", { page_id: page.id, action: "replace_passage", passage, markdown: "x" }),
    ).rejects.toThrow();
  }
  expect(await contentOf(page.id)).toBe(doc("same", "same"));
});

it("asks before replacing all text, and only replaces the text it asked about", async () => {
  const args = { page_id: page.id, action: "replace_all", markdown: "# New" };
  expect(await spec("edit_page").approval!(args, ctx)).toMatchObject({
    title: 'Replace all text of page "Plan"?',
    code: "# New",
    destructive: true,
  });
  expect(await spec("edit_page").approval!({ ...args, action: "append" }, ctx)).toBeNull();
  expect(await spec("edit_page").approval!({ project_id: project.id, action: "replace_all", markdown: "x" }, ctx)).toBeNull();

  const type = () => pageQueries.updatePage(page.id, { content: doc("typed since") });
  await expect(run("edit_page", args, type)).rejects.toThrow("changed after the user was asked");
  expect(await contentOf(page.id)).toBe(doc("typed since"));
  const typeOverview = () => projectQueries.updateProject(project.id, { content: doc("typed") });
  await expect(
    run("edit_page", { project_id: project.id, action: "replace_all", markdown: "x" }, typeOverview),
  ).rejects.toThrow("changed after the user was asked");

  await run("edit_page", { ...args, markdown: "" });
  expect((await run("read_page", { page_id: page.id })).data.text).toBe("");
});

it("deletes only what the user was told about", async () => {
  const addPage = () => pageQueries.createPage({ project_id: project.id, title: "Late" });
  await expect(run("delete_project", { id: project.id }, addPage)).rejects.toThrow("changed after");
  expect((await run("list_pages", { project_id: project.id })).data.total).toBe(2);

  await run("create_project_category", { name: "Work stuff" });
  const assign = () => run("save_project", { id: project.id, category: "Work stuff" });
  await expect(run("delete_project_category", { category: "Work stuff" }, assign)).rejects.toThrow("changed after");
});

it("does not undo a category that took the place of the one it created", async () => {
  const { change, data } = await run("create_project_category", { name: "C++" });
  await useProjectStore.getState().deleteCategory(data.id);
  await useProjectStore.getState().createCategory("C#");
  await expect(change!.undo!()).rejects.toThrow("Unknown category");
  expect(useProjectStore.getState().categories.map((c) => c.name)).toContain("C#");
});

it("asks before deleting, and says what goes with it", async () => {
  const { id } = project;
  sqlite.exec(`
    INSERT INTO tasks (id, project_id, title, created_at, updated_at) VALUES ('t', '${id}', 'T', '', '');
    INSERT INTO saved_commands (id, project_id, name, command, created_at, updated_at) VALUES ('c', '${id}', 'C', 'ls', '', '');
  `);
  const approval = await spec("delete_project").approval!({ id }, ctx);
  expect(approval).toMatchObject({ title: 'Delete project "Alpha"?', destructive: true });
  expect(approval!.description).toContain("notes, 1 page and 1 saved command will be permanently");
  expect(approval!.description).toContain("You keep its 1 task");
  expect(approval!.remember).toBeUndefined();
  expect(await spec("delete_page").approval!({ id: page.id }, ctx)).toMatchObject({ destructive: true });

  useAppTabStore.getState().openPath(`/projects/${id}/pages/${page.id}`);
  await run("delete_page", { id: page.id });
  expect(useAppTabStore.getState().tabs.find((t) => t.contextId === id)?.route).toBe(`/projects/${id}`);

  await run("delete_project", { id });
  expect(await projectQueries.getProjectById(id)).toBeUndefined();
  expect(sqlite.prepare("SELECT project_id FROM tasks").get()).toEqual({ project_id: null });
  await expect(run("delete_project", { id })).rejects.toThrow("Use list_projects");
});

it("creates and deletes a category that a project uses", async () => {
  const created = await run("create_project_category", { name: "Side work" });
  await run("save_project", { id: project.id, category: "side work" });
  await expect(created.change!.undo!()).rejects.toThrow("projects use this category");
  expect(await spec("delete_project_category").approval!({ category: created.data.id }, ctx)).toMatchObject({
    description: "1 project will have no category. This can't be undone.",
    destructive: true,
  });
  await run("delete_project_category", { category: "Side work" });
  expect((await projectQueries.getProjectById(project.id))!.category).toBeNull();
});

it("changes only the passed fields, and undoes only its own change", async () => {
  await run("save_project", { id: project.id, description: "About" });
  const { change } = await run("save_project", { id: project.id, status: "archived" });
  expect(change!.summary).toBe('Archived project "Alpha"');
  await run("save_project", { id: project.id, name: "Beta" });
  await change!.undo!();
  expect(await projectQueries.getProjectById(project.id)).toMatchObject({
    name: "Beta",
    description: "About",
    status: "active",
  });
  await expect(run("save_project", { id: project.id, name: "Beta" })).rejects.toThrow("Nothing was changed");
  const cleared = await run("save_project", { id: project.id, description: null });
  await run("save_project", { id: project.id, description: "Newer" });
  await expect(cleared.change!.undo!()).rejects.toThrow("was changed since");
});

it("does not undo creating something that is used by now", async () => {
  const created = await run("save_project", { name: "New", status: "on_hold" });
  await pageQueries.createPage({ project_id: created.data.id, title: "P" });
  await expect(created.change!.undo!()).rejects.toThrow("in use");

  const newPage = await run("save_page", { project_id: project.id, title: "Draft", markdown: "text" });
  await newPage.change!.undo!();
  expect(await pageQueries.getPageById(newPage.data.id)).toBeUndefined();
});

it("moves a page and puts it back", async () => {
  const other = await projectQueries.createProject({ name: "Other" });
  const { change } = await run("save_page", { id: page.id, project_id: other.id, title: "Moved" });
  expect(change!.summary).toBe('Renamed page "Plan" to "Moved" and moved it to "Other"');
  await change!.undo!();
  expect(await pageQueries.getPageById(page.id)).toMatchObject({
    title: "Plan",
    project_id: project.id,
    sort_order: page.sort_order,
  });
});

it("says how to get the rest of long text and long lists", async () => {
  await pageQueries.updatePage(page.id, { content: doc("a".repeat(20_000)) });
  const start = (await run("read_page", { page_id: page.id })).data;
  expect(start).toMatchObject({ length: 20_000, next_offset: 15_000 });
  const rest = (await run("read_page", { page_id: page.id, offset: start.next_offset })).data;
  expect(start.text.length + rest.text.length).toBe(20_000);
  expect(rest.next_offset).toBeUndefined();

  await pageQueries.createPage({ project_id: project.id, title: "50% done" });
  expect((await run("list_pages", { limit: 1 })).data).toMatchObject({ total: 2, next_offset: 1 });
  expect((await run("list_pages", { search: "0%" })).data.pages).toMatchObject([{ title: "50% done" }]);
});

// ─── A page that is open in an editor ───────────────────────────────

let root: Root | undefined;
let shown: ReturnType<typeof useSavedContent<any>>;
function Editor() {
  shown = useSavedContent({
    autosaveKey: pageContentKey(page.id),
    what: "the page",
    kind: "pages",
    fetch: () => pageQueries.getPageById(page.id),
    save: (content) => pageQueries.updatePage(page.id, { content }),
  });
  return null;
}
const openEditor = async () => {
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(<Editor />));
  await vi.waitFor(() => expect(shown.state.status).toBe("ready"));
};
const shownContent = () => (shown.state.status === "ready" ? shown.state.content : undefined);
const append = () => run("edit_page", { page_id: page.id, action: "append", markdown: "from AI" });

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  cancelAutosave(pageContentKey(page.id));
});

it("keeps what is being typed, and shows the edit in the open editor", async () => {
  await openEditor();
  act(() => shown.autosave.schedule(doc("typed")));
  const { change } = await act(append);
  const content = await contentOf(page.id);
  expect(content).toContain("typed");
  expect(content).toContain("from AI");
  expect(shownContent()).toBe(content);

  await act(() => change!.undo!());
  expect(shownContent()).toBe(doc("typed"));
});

it("does not lose text that is typed while the edit is saved", async () => {
  await openEditor();
  before = { sql: /^update "pages"/, run: () => act(() => shown.autosave.schedule(doc("late"))) };
  await act(append);
  await flushAutosave(pageContentKey(page.id));
  const content = await contentOf(page.id);
  expect(content).toContain("late");
  expect(content).toContain("from AI");
  expect(shownContent()).toBe(content);
});

it("leaves a passage alone that was changed while the edit is saved", async () => {
  await openEditor();
  before = { sql: /^update "pages"/, run: () => act(() => shown.autosave.schedule(doc("1st", "second"))) };
  await expect(
    act(() => run("edit_page", { page_id: page.id, action: "replace_passage", passage: "first", markdown: "x" })),
  ).rejects.toThrow("not found");
  expect(await contentOf(page.id)).toBe(doc("1st", "second"));
});

it("keeps a title that can't be saved", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const key = pageTitleKey(page.id);
  scheduleAutosave(key, () => "Mine", () => Promise.reject(new Error("disk full")));
  await expect(run("save_page", { id: page.id, title: "AI" })).rejects.toThrow("could not be saved");
  expect(hasPendingAutosave(key)).toBe(true);
  expect((await pageQueries.getPageById(page.id))!.title).toBe("Plan");
  cancelAutosave(key);
});

it("does not edit a page whose own edits can't be saved", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  scheduleAutosave(pageContentKey(page.id), () => "x", () => Promise.reject(new Error("disk full")));
  await expect(append()).rejects.toThrow("not saved yet");
  expect(await contentOf(page.id)).toBe(page.content);
});

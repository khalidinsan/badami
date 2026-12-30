import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import { vaultCommand } from "./fakeVault";
import type { ToolArgs } from "../types";

let sqlite: DatabaseSync;
let calls: string[] = [];
let locked = false;
const store = new Map<string, string>();
vi.hoisted(() => {
  (globalThis as any).localStorage = { getItem: () => null, setItem: () => {} };
});

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: any) => {
    calls.push(command);
    if (command === "ld_list_sites") {
      return { sites: [{ name: "shop", url: "http://shop.test", path: "/code/shop" }] };
    }
    const answer = vaultCommand(sqlite, command, args, locked);
    if (answer !== undefined) return answer;
    if (!command.startsWith("db_query") && command !== "db_execute") return null;
    const statement = sqlite.prepare(args.sql);
    if (command === "db_query") return statement.all(...args.params).map((row) => ({ ...row }));
    return { rows_affected: Number(statement.run(...args.params).changes), last_insert_id: null };
  },
}));
vi.mock("@tauri-apps/plugin-autostart", () => ({
  isEnabled: async () => store.get("login") === "on",
  enable: async () => void store.set("login", "on"),
  disable: async () => void store.set("login", "off"),
}));
vi.mock("@/lib/platform", () => ({ isMacOS: () => true, detectClientPlatform: () => "macos" }));
vi.mock("@/lib/theme", () => ({ applyTheme: (theme: string) => store.set("theme", theme) }));
vi.mock("@/lib/dataEvents", () => ({ emitDataChanged: vi.fn(), onDataChanged: vi.fn() }));
vi.mock("@/lib/openTarget", () => ({ openTarget: vi.fn() }));
vi.mock("@/lib/todayWindow", () => ({ openTodayWindow: vi.fn() }));
vi.mock("@/db/client", async () => {
  const { Kysely } = await import("kysely");
  const { LibsqlDialect } = await import("@/db/libsql-dialect");
  return { db: new Kysely({ dialect: LibsqlDialect }) };
});

const { appTools } = await import("../app");
const { openItem, itemUrl, parseItemUrl } = await import("../items");
const { openTarget } = await import("@/lib/openTarget");
const { useSettingsStore } = await import("@/stores/settingsStore");
const { useSyncStore } = await import("@/stores/syncStore");

const signal = new AbortController().signal;
const tool = (name: string) => appTools.tools.find((t) => t.name === name)!;
const run = (name: string, args: ToolArgs = {}) => tool(name).run(args, { signal, inputs: {} });
const search = async (args: ToolArgs) => (await run("search_all", args)).data as any;

const NOW = "2026-01-01T00:00:00.000Z";
function insert(table: string, row: Record<string, string | number | null>) {
  const keys = Object.keys(row);
  sqlite
    .prepare(`INSERT INTO ${table} (${keys.join()}) VALUES (${keys.map(() => "?").join()})`)
    .run(...Object.values(row));
}
const dated = { created_at: NOW, updated_at: NOW };

const migrations = new URL("../../../db/migrations/", import.meta.url);
const schema = readdirSync(migrations)
  .filter((file) => file.endsWith(".sql"))
  .sort()
  .flatMap((file) => readFileSync(new URL(file, migrations), "utf8").split(/;\s*$/m));

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  for (const statement of schema) {
    try {
      sqlite.exec(statement);
    } catch (err) {
      // As in the app: later migrations repeat columns
      if (!String(err).includes("duplicate column")) throw err;
    }
  }
  calls = [];
  locked = false;
  store.clear();
  vi.mocked(openTarget).mockClear();
  useSettingsStore.setState({ settings: {}, loaded: true });
  useSyncStore.setState({ enabled: false, interval_minutes: 5 });

  insert("projects", { id: "p1", name: "Alpha", ...dated });
  insert("pages", {
    id: "pg1",
    project_id: "p1",
    title: "Meeting",
    content: JSON.stringify([
      { id: "a", type: "image", props: { url: "data:image/png;base64,zebra" }, content: [] },
      {
        id: "b",
        type: "paragraph",
        content: [
          { type: "text", text: "Call the plu", styles: {} },
          { type: "text", text: "mber at 100% speed", styles: { bold: true } },
        ],
      },
      { id: "c", type: "paragraph", content: [{ type: "text", text: "Next line", styles: {} }] },
    ]),
    ...dated,
  });
  insert("server_credentials", {
    id: "s1",
    name: "Production",
    protocol: "ssh",
    host: "10.20.30.40",
    port: 22,
    username: "root",
    auth_type: "password",
    ...dated,
  });
});

it("finds a page by its body text, not by its markup", async () => {
  const { total, results } = await search({ query: "PLUMBER next" });
  expect(total).toBe(1);
  expect(results.page.items[0]).toMatchObject({
    id: "pg1",
    title: "Meeting",
    project_id: "p1",
    link: "badami://page/pg1",
  });
  expect(results.page.items[0].snippet).toContain("Call the plumber at 100% speed · Next line");
  for (const query of ["paragraph", "zebra", "speedNext"]) {
    expect((await search({ query })).total).toBe(0);
  }
});

it("finds old plain text notes, a server by host, and a local site", async () => {
  insert("tasks", { id: "t1", title: "Task", content: "Buy oat milk", ...dated });
  expect((await search({ query: "oat" })).results.task.items[0].id).toBe("t1");
  expect((await search({ query: "20.30.40" })).results.server.items[0]).toMatchObject({
    id: "s1",
    snippet: expect.stringContaining("10.20.30.40"),
  });
  expect((await search({ query: "shop" })).results.local_site.items[0].id).toBe("shop");
});

it("takes LIKE wildcards literally", async () => {
  expect((await search({ query: "100%" })).total).toBe(1);
  expect((await search({ query: "%" })).total).toBe(1);
  expect((await search({ query: "Al_ha" })).total).toBe(0);
});

it("says that credentials are missing while the vault is locked, and still finds the rest", async () => {
  insert("credentials", { id: "c1", type: "web_login", name: "Alpha mail", ...dated });
  locked = true;
  const found = await search({ query: "alpha" });
  expect(found.results.project.items[0].id).toBe("p1");
  expect(found.results.credential).toBeUndefined();
  expect(JSON.stringify(found)).toContain("The vault is locked");

  // A link in the chat opens the page, which asks to unlock
  await openItem({ kind: "credential", id: "c1" });
  expect(openTarget).toHaveBeenCalledWith("/credentials?selected=c1");
});

it("never returns the secrets of a credential or of a URL", async () => {
  insert("credentials", {
    id: "c1",
    type: "login",
    name: "Mail",
    username: "me",
    url: "https://me:hunter2@mail.test/in?token=hunter2",
    notes: "backup code hunter2",
    ...dated,
  });
  insert("credential_fields", {
    id: "f1",
    credential_id: "c1",
    field_key: "pin",
    field_label: "PIN",
    plain_value: "hunter2",
  });
  insert("api_requests", {
    id: "r1",
    collection_id: "x",
    name: "Mail API",
    url: "https://api.test/v1?key=hunter2",
    auth_config: '{"token":"hunter2"}',
    ...dated,
  });
  const found = await search({ query: "mail" });
  expect(found.total).toBe(2);
  expect(found.results.credential.items[0].snippet).toContain("mail.test/in");
  expect(JSON.stringify(found)).not.toContain("hunter2");
  expect((await search({ query: "backup" })).total).toBe(0);
});

it("searches and shows saved SQL without its passwords", async () => {
  insert("db_saved_queries", {
    id: "q1",
    connection_id: "d1",
    name: "Add user",
    sql_content: `${"-- filler\n".repeat(30)}CREATE USER app IDENTIFIED BY 'hunter2'; SELECT 1`,
    ...dated,
  });
  for (const query of ["add user", "identified", "select"]) {
    const found = await search({ query });
    expect(found.results.saved_query.items[0]).toMatchObject({ id: "q1", connection_id: "d1" });
    expect(JSON.stringify(found)).not.toMatch(/hunter|nter2/);
  }
  expect((await search({ query: "IDENTIFIED" })).results.saved_query.items[0].snippet).toContain(
    "IDENTIFIED BY '[hidden]'",
  );
  expect((await search({ query: "hunter2" })).total).toBe(0);
});

it("searches and shows API descriptions and addresses without their tokens", async () => {
  const description = `${"Billing notes. ".repeat(10)}Send Authorization: Bearer hunter2hunter2 to invoices`;
  insert("api_collections", { id: "k1", name: "Billing", description, ...dated });
  insert("api_requests", {
    id: "r1",
    collection_id: "k1",
    name: "Billing list",
    url: "https://api.test/v1/list?api_key=hunter2hunter2",
    description,
    ...dated,
  });
  for (const query of ["billing", "bearer", "invoices"]) {
    const found = await search({ query });
    expect(found.results.api_collection.items[0].id).toBe("k1");
    expect(found.results.api_request.items[0]).toMatchObject({ id: "r1", collection_id: "k1" });
    expect(JSON.stringify(found)).not.toMatch(/hunter|nter2/);
  }
  expect((await search({ query: "api.test/v1" })).results.api_request.total).toBe(1);
  expect((await search({ query: "hunter2" })).total).toBe(0);
});

it("says how many there are and how to get the rest", async () => {
  for (let i = 0; i < 7; i++) insert("tasks", { id: `t${i}`, title: `Job ${i}`, ...dated });
  const first = (await search({ query: "job" })).results.task;
  expect(first).toMatchObject({ total: 7, next_offset: 5 });
  const rest = (await search({ query: "job", offset: 5 })).results.task;
  expect(rest.next_offset).toBeUndefined();
  expect(new Set([...first.items, ...rest.items].map((t: any) => t.id)).size).toBe(7);
  expect((await search({ query: "job", offset: 50 })).results.task).toEqual({ total: 7, items: [] });
});

it("parses only links to known kinds of items", () => {
  const item = { kind: "local_site", id: "a/b ?" } as const;
  expect(parseItemUrl(itemUrl(item))).toEqual(item);
  for (const url of [
    "https://task/1",
    "badami://settings/1",
    "badami://task/",
    "badami://task/1/2",
    "badami://task/1?x=1",
    " badami://task/1",
    "badami://task/1\n",
    "badami://task/%E0%A4%A",
    "badami://constructor/1",
    "javascript:badami://task/1",
  ]) {
    expect(parseItemUrl(url), url).toBeNull();
  }
});

it("opens an item that exists and rejects one that doesn't", async () => {
  await openItem({ kind: "page", id: "pg1" });
  expect(openTarget).toHaveBeenLastCalledWith("/projects/p1/pages/pg1?title=Alpha");
  await openItem({ kind: "server", id: "s1" });
  expect(openTarget).toHaveBeenLastCalledWith("/servers?selected=s1");
  vi.mocked(openTarget).mockClear();
  await expect(openItem({ kind: "task", id: "nope" })).rejects.toThrow("no longer exists");
  expect(openTarget).not.toHaveBeenCalled();
});

it("asks before opening a database connection connects to it", async () => {
  insert("db_connections", { id: "d1", name: "Main", engine: "mysql", host: "db.test", port: 3306, ...dated });
  const ask = (args: ToolArgs) => tool("open_item").approval!(args, { signal, inputs: {} });
  expect(await ask({ kind: "db_connection", id: "d1" })).toMatchObject({
    description: expect.stringContaining("MySQL at db.test:3306"),
    remember: { key: expect.stringContaining("connection:d1:read:") },
  });
  expect(await ask({ kind: "server", id: "s1" })).toBeNull();
});

it("refuses settings outside the list, and values outside the limits", async () => {
  for (const key of ["ai_providers", "ai_default_model", "sync_enabled", "sync_turso_url", "constructor"]) {
    await expect(run("change_setting", { key, value: "true" })).rejects.toThrow("can't be changed here");
  }
  for (const [key, value] of [
    ["pomodoro_work_min", "0"],
    ["pomodoro_work_min", "2.5"],
    ["app_theme", "blue"],
    ["close_to_tray", "yes"],
  ]) {
    await expect(run("change_setting", { key, value })).rejects.toThrow("must be");
  }
  await expect(run("change_setting", { key: "sync_on_launch", value: "false" })).rejects.toThrow(
    "Sync is off",
  );
  expect(calls).not.toContain("db_execute");
});

it("doesn't show private settings", async () => {
  useSettingsStore.setState({ settings: { ai_providers: "sk-secret", sync_turso_url: "libsql://x" } });
  expect(JSON.stringify((await run("get_settings")).data)).not.toMatch(/sk-secret|libsql/);
});

it("changes a setting, applies it, and puts it back", async () => {
  const { change } = await run("change_setting", { key: "app_theme", value: "light" });
  expect(store.get("theme")).toBe("light");
  await change!.undo!();
  expect(store.get("theme")).toBe("dark");
  expect(useSettingsStore.getState().getSetting("app_theme")).toBe("dark");
  expect((await run("change_setting", { key: "app_theme", value: "dark" })).change).toBeUndefined();

  const login = await run("change_setting", { key: "launch_at_login", value: "true" });
  expect(store.get("login")).toBe("on");
  await login.change!.undo!();
  expect(store.get("login")).toBe("off");
});

it("doesn't undo a setting that was changed again", async () => {
  const { change } = await run("change_setting", { key: "pomodoro_work_min", value: "50" });
  await useSettingsStore.getState().setSetting("pomodoro_work_min", "30");
  await expect(change!.undo!()).rejects.toThrow("changed again");
  expect(useSettingsStore.getState().getSetting("pomodoro_work_min")).toBe("30");
});

it("doesn't undo over a color that was picked in the Today window", async () => {
  const pick = (color: string) =>
    sqlite.prepare("INSERT OR REPLACE INTO settings VALUES ('sticky_note_color', ?)").run(color);
  pick("pink");
  const { data, change } = await run("change_setting", { key: "sticky_note_color", value: "green" });
  expect(data).toMatchObject({ previous: "pink" });
  pick("slate");
  await expect(change!.undo!()).rejects.toThrow("changed again");
  expect(sqlite.prepare("SELECT value FROM settings WHERE key = 'sticky_note_color'").get()).toEqual({
    value: "slate",
  });
});

it("marks and clears notifications, and undoes exactly that", async () => {
  const add = (id: string, read: number) =>
    insert("notifications", { id, type: "reminder", title: id, body: null, ref_id: null, read, created_at: NOW });
  add("old", 1);
  add("new", 0);
  const rows = () => sqlite.prepare("SELECT id, read FROM notifications ORDER BY id").all().map((r) => ({ ...r }));
  const before = rows();

  await expect(run("mark_notifications_read", { ids: ["new", "nope"] })).rejects.toThrow("nope");
  const marked = await run("mark_notifications_read");
  expect(marked.change!.summary).toBe("Marked 1 notification as read");
  await marked.change!.undo!();
  expect(rows()).toEqual(before);

  const cleared = await run("clear_notifications");
  expect(rows()).toEqual([]);
  await cleared.change!.undo!();
  expect(rows()).toEqual(before);
  expect((await run("clear_notifications")).change).toBeDefined();
  expect((await run("clear_notifications")).change).toBeUndefined();
});

it("stops waiting for a sync when the reply is stopped", async () => {
  await expect(run("sync_now")).rejects.toThrow("Sync is off");
  useSyncStore.setState({ enabled: true });
  const stopped = new AbortController();
  stopped.abort(new Error("stopped"));
  await expect(
    tool("sync_now").run({}, { signal: stopped.signal, inputs: {} }),
  ).rejects.toThrow("stopped");
});

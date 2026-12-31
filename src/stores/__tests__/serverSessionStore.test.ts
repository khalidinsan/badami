// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
import type { ServerCredentialRow } from "@/types/db";

const KEY = "badami_last_sessions";
const server = (id: string, project_id: string | null = null) =>
  ({ id, name: id, host: `${id}.test`, username: "root", project_id }) as ServerCredentialRow;

/** The store as it is after a start of the app */
async function start() {
  vi.resetModules();
  const { useServerSessionStore, shownSession } = await import("../serverSessionStore");
  const shown = (place: string) => {
    const state = useServerSessionStore.getState();
    const id = shownSession(state, place);
    return state.tabs.find((t) => t.id === id)?.server.id ?? null;
  };
  return Object.assign(useServerSessionStore, { shown });
}

beforeEach(() => localStorage.clear());

test("offers the last sessions after a restart, where they were", async () => {
  const before = await start();
  before.getState().addTab(server("web"), "terminal", "/srv");
  before.getState().addTab(server("web"), "files", "/etc");
  before.getState().addTab(server("gone"), "terminal");
  before.getState().setFolder(before.getState().tabs[0].id, "/var/www");
  expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual([
    { serverId: "web", type: "terminal", folder: "/var/www" },
    { serverId: "web", type: "files", folder: "/etc" },
    { serverId: "gone", type: "terminal" },
  ]);

  const after = await start();
  expect(after.getState()).toMatchObject({ tabs: [], views: {} });
  after.getState().reopenLastSessions([server("web"), server("other")], "servers");
  const { tabs, lastSessions } = after.getState();
  expect(tabs.map((t) => [t.server.id, t.type, t.initialCdPath])).toEqual([
    ["web", "terminal", "/var/www"],
    ["web", "files", "/etc"],
  ]);
  expect(after.shown("servers")).toBe("web");
  // This server is gone, so nothing offers it
  expect(lastSessions).toEqual([{ serverId: "gone", type: "terminal" }]);
});

test("starting something else keeps the offer until the next restart", async () => {
  localStorage.setItem(KEY, JSON.stringify([{ serverId: "web", type: "files" }]));
  const store = await start();
  store.getState().addTab(server("db"), "terminal");
  expect(store.getState().lastSessions).toEqual([{ serverId: "web", type: "files" }]);
  await store.getState().closeTab(store.getState().tabs[0].id);
  expect((await start()).getState().lastSessions).toEqual([]);
});

test("a damaged list offers nothing", async () => {
  localStorage.setItem(KEY, "{oops");
  expect((await start()).getState().lastSessions).toEqual([]);
});

test("a session opened on the Servers page doesn't take over a project", async () => {
  const store = await start();
  store.getState().openSession(server("web", "shop"), "terminal", "servers");
  expect(store.shown("servers")).toBe("web");
  expect(store.shown("shop")).toBeNull();
  expect(store.shown("studio")).toBeNull();
});

test("a session opened in a project leaves the Servers page as it was", async () => {
  const store = await start();
  store.getState().openSession(server("db"), "files", "servers");
  store.getState().openSession(server("web", "shop"), "terminal", "shop");
  expect([store.shown("servers"), store.shown("shop"), store.shown("studio")]).toEqual(["db", "web", null]);
  store.getState().showList("shop");
  expect([store.shown("servers"), store.shown("shop")]).toEqual(["db", null]);
  expect(store.getState().tabs).toHaveLength(2);
});

test("opening the same server in both places uses one connection", async () => {
  const store = await start();
  store.getState().openSession(server("web", "shop"), "terminal", "servers");
  store.getState().openSession(server("web", "shop"), "terminal", "shop");
  expect(store.getState().tabs).toHaveLength(1);
  expect([store.shown("servers"), store.shown("shop")]).toEqual(["web", "web"]);
});

test("after closing a session, a project goes to its list and not to another project's server", async () => {
  const store = await start();
  store.getState().openSession(server("db", "studio"), "terminal", "servers");
  store.getState().openSession(server("web", "shop"), "terminal", "shop");
  await store.getState().closeTab(store.getState().tabs[1].id);
  expect([store.shown("servers"), store.shown("shop")]).toEqual(["db", null]);
});

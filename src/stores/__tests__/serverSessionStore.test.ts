// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
import type { ServerCredentialRow } from "@/types/db";

const KEY = "badami_last_sessions";
const server = (id: string) => ({ id, name: id, host: `${id}.test`, username: "root" }) as ServerCredentialRow;

/** The store as it is after a start of the app */
async function start() {
  vi.resetModules();
  return (await import("../serverSessionStore")).useServerSessionStore;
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
  expect(after.getState()).toMatchObject({ tabs: [], visible: false });
  after.getState().reopenLastSessions([server("web"), server("other")]);
  const { tabs, activeTabId, lastSessions } = after.getState();
  expect(tabs.map((t) => [t.server.id, t.type, t.initialCdPath])).toEqual([
    ["web", "terminal", "/var/www"],
    ["web", "files", "/etc"],
  ]);
  expect(activeTabId).toBe(tabs[0].id);
  expect(lastSessions).toEqual([]);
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

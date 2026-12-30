import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => ({
  createPomodoroSession: vi.fn(),
  endPomodoroSession: vi.fn(),
  getTodaySessions: vi.fn(),
}));
const storage = vi.hoisted(() => {
  const data = new Map<string, string>();
  const mock = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    clear: () => data.clear(),
  };
  vi.stubGlobal("localStorage", mock);
  return mock;
});
/** Events reach every window, a moment later */
const listeners = vi.hoisted(() => [] as ((event: { payload: unknown }) => void)[]);
vi.mock("@tauri-apps/api/event", () => ({
  emit: async (_: string, payload: unknown) => {
    await Promise.resolve();
    for (const listener of [...listeners]) listener({ payload: structuredClone(payload) });
  },
  listen: async (_: string, listener: (event: { payload: unknown }) => void) => {
    listeners.push(listener);
    return () => {};
  },
}));
vi.mock("@tauri-apps/plugin-notification", () => ({ sendNotification: vi.fn() }));
vi.mock("@/db/queries/pomodoro", () => queries);
vi.mock("@/db/queries/settings", () => ({
  getSettings: async () => ({ pomodoro_work_min: "abc", pomodoro_break_min: "0" }),
}));
vi.mock("@/lib/errors", () => ({ toastError: vi.fn() }));

const MIN = 60_000;
const START = new Date("2030-01-10T09:00:00Z").getTime();

/** A fresh store, as after reopening the window */
async function openStore() {
  vi.resetModules();
  return (await import("../pomodoroStore")).usePomodoroStore;
}

describe("pomodoro store", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storage.clear();
    listeners.length = 0;
    vi.useFakeTimers({ now: START });
    queries.createPomodoroSession.mockResolvedValue({ id: "s1" });
    queries.endPomodoroSession.mockResolvedValue(undefined);
    queries.getTodaySessions.mockResolvedValue([]);
  });
  afterEach(() => vi.useRealTimers());

  it("uses the default lengths when the settings are invalid", async () => {
    const store = await openStore();
    await store.getState().start("t1");
    expect(store.getState()).toMatchObject({ totalSeconds: 25 * 60, breakMin: 5 });
  });

  it("follows the clock and records a finished session once", async () => {
    const store = await openStore();
    await store.getState().start("t1");
    vi.setSystemTime(START + 10 * MIN);
    store.getState().tick();
    expect(store.getState().secondsLeft).toBe(15 * 60);

    vi.setSystemTime(START + 26 * MIN);
    store.getState().tick();
    store.getState().tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState()).toMatchObject({
      status: "break",
      finishedTaskId: "t1",
      secondsLeft: 4 * 60,
      unsaved: [],
    });
    expect(queries.endPomodoroSession.mock.calls).toEqual([
      ["s1", new Date(START + 25 * MIN).toISOString(), true],
    ]);
  });

  it("goes on after the window was closed and pausing", async () => {
    const before = await openStore();
    await before.getState().start("t1");
    vi.setSystemTime(START + 5 * MIN);
    before.getState().pause();
    vi.setSystemTime(START + 60 * MIN);

    const after = await openStore();
    expect(after.getState()).toMatchObject({ status: "paused", secondsLeft: 20 * 60 });
    after.getState().resume();
    vi.setSystemTime(START + 80 * MIN);
    after.getState().tick();
    expect(after.getState().status).toBe("break");
  });

  it("does not count a skipped session", async () => {
    const store = await openStore();
    await store.getState().start("t1");
    vi.setSystemTime(START + 5000);
    store.getState().skip();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState()).toMatchObject({ status: "break", finishedTaskId: null });
    expect(queries.endPomodoroSession.mock.calls).toEqual([["s1", expect.any(String), false]]);
  });

  it("ends up with one session when two windows start at once", async () => {
    const [main, today] = [await openStore(), await openStore()];
    let id = 0;
    queries.createPomodoroSession.mockImplementation(async () => ({ id: `s${++id}` }));
    await Promise.all([main.getState().start("t1"), today.getState().start("t2")]);
    await vi.advanceTimersByTimeAsync(0);

    const { sessionId, linkedTaskId, unsaved } = main.getState();
    expect(today.getState()).toMatchObject({ status: "working", sessionId, linkedTaskId });
    expect(unsaved).toEqual([]);
    const lost = sessionId === "s1" ? "s2" : "s1";
    expect(queries.endPomodoroSession.mock.calls).toEqual([[lost, expect.any(String), false]]);
  });

  it("brings a window that missed a change up to date", async () => {
    const main = await openStore();
    const stored = localStorage.getItem("badami_pomodoro");
    await main.getState().start("t1");
    // The new window reads what was stored before the start
    localStorage.setItem("badami_pomodoro", stored ?? "{}");
    const today = await openStore();
    await vi.advanceTimersByTimeAsync(0);
    expect(today.getState()).toMatchObject({ status: "working", sessionId: "s1" });
    expect(main.getState().sessionId).toBe("s1");
  });
});

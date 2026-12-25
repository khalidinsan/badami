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
});

// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const tauri = vi.hoisted(() => ({
  invoke: vi.fn(),
  listeners: new Map<string, (event: { payload: string }) => void>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: tauri.invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: (event: { payload: string }) => void) => {
    tauri.listeners.set(name, handler);
    return () => tauri.listeners.delete(name);
  },
}));
vi.mock("@/lib/serverConnect", () => ({
  explainConnectionError: (error: unknown) => ({ title: "Failed", reason: "Why", raw: String(error) }),
}));

import { useActivityStore } from "@/stores/activityStore";
import { createSshConnection, type SshConnection, type SshSessionState } from "../useSshSession";

type Pending = { sessionId: string; resolve: () => void; reject: (error: unknown) => void };
/** Connections being opened */
let pending: Pending[];
/** Input on its way. Empty while `ssh_write` answers at once. */
let writes: (Pending & { data: string })[];
let holdWrites: boolean;
let output: string[];
/** Tell the connection that the terminal has shown the output */
let shown: (() => void)[];
let folder: string | undefined;
let endings: string[];
let state: SshSessionState;
let connection: SshConnection;
let unmount: () => void;

const emit = (kind: "output" | "status", sessionId: string, payload: string) =>
  tauri.listeners.get(`ssh-${kind}-${sessionId}`)?.({ payload });
const settle = () => vi.advanceTimersByTimeAsync(0);
const calls = (command: string) =>
  tauri.invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args);
const activity = () => useActivityStore.getState().activities[0];

beforeEach(() => {
  vi.useFakeTimers();
  pending = [];
  writes = [];
  holdWrites = false;
  output = [];
  shown = [];
  folder = undefined;
  endings = [];
  tauri.listeners.clear();
  tauri.invoke
    .mockReset()
    .mockImplementation((command: string, args: { sessionId: string; data: string }) => {
      if (command === "ssh_connect") {
        return new Promise<void>((resolve, reject) =>
          pending.push({ sessionId: args.sessionId, resolve, reject }),
        );
      }
      if (command === "ssh_write" && holdWrites) {
        return new Promise<void>((resolve, reject) =>
          writes.push({ sessionId: args.sessionId, data: args.data, resolve, reject }),
        );
      }
      return Promise.resolve();
    });
  useActivityStore.setState({ activities: [] });
  connection = createSshConnection(
    () => ({
      id: "tab",
      server: { name: "Box", host: "box", port: 22 },
      getTarget: async () => ({
        host: "box",
        port: 22,
        username: "root",
        authType: "password",
        password: "x",
        pemContent: null,
        passphrase: null,
      }),
      onOutput: (data, done) => {
        output.push(data);
        shown.push(done);
      },
      onEnded: (reason) => endings.push(reason),
      getFolder: () => folder,
      onShow: () => {},
      autoReconnect: true,
      maxReconnectAttempts: 2,
      keepaliveSecs: 30,
    }),
    (next) => (state = next),
  );
  unmount = connection.mount();
});
afterEach(() => {
  unmount();
  vi.useRealTimers();
});

async function connected() {
  void connection.connect();
  await settle();
  pending[0].resolve();
  await settle();
  expect(state.status).toBe("connected");
}

test("keeps output that arrives before the connection is reported", async () => {
  void connection.connect();
  await settle();
  emit("output", pending[0].sessionId, "Welcome");
  pending[0].resolve();
  await settle();
  expect(output).toEqual(["Welcome"]);
  expect(activity().state).toBe("success");
});

test("a try that was stopped is ended when it succeeds late, and leaves the next one alone", async () => {
  void connection.connect();
  await settle();
  connection.stop();
  expect(state.status).toBe("idle");
  expect(activity()).toBeUndefined();

  void connection.connect();
  await settle();
  pending[0].resolve();
  await settle();
  expect(state.status).toBe("connecting");
  expect(tauri.invoke).toHaveBeenCalledWith("ssh_disconnect", { sessionId: pending[0].sessionId });

  pending[1].resolve();
  await settle();
  expect(state.status).toBe("connected");
  expect(tauri.invoke).not.toHaveBeenCalledWith("ssh_disconnect", { sessionId: pending[1].sessionId });
});

test("a failed first connection ends with its error and doesn't retry", async () => {
  void connection.connect();
  await settle();
  pending[0].reject("Auth failed");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(state).toMatchObject({ status: "disconnected", ending: { kind: "failed", error: "Auth failed" } });
  expect(activity().state).toBe("failed");
  expect(pending).toHaveLength(1);
});

test("reconnects after a drop, gives up after the last attempt, and resumes on focus", async () => {
  await connected();
  emit("status", pending[0].sessionId, "disconnected");
  expect(state).toMatchObject({ status: "reconnecting", retry: { attempt: 1, max: 2 } });

  await vi.advanceTimersByTimeAsync(2000);
  pending[1].reject("timed out");
  await settle();
  expect(state.retry?.attempt).toBe(2);
  await vi.advanceTimersByTimeAsync(5000);
  pending[2].reject("timed out");
  await settle();
  expect(state).toMatchObject({ status: "disconnected", ending: { kind: "dropped", resumes: true } });
  expect(activity().state).toBe("failed");

  window.dispatchEvent(new Event("focus"));
  expect(state).toMatchObject({ status: "reconnecting", retry: { attempt: 1 } });
  void connection.reconnectNow();
  await settle();
  pending[3].resolve();
  await settle();
  expect(state.status).toBe("connected");
});

test("doesn't reconnect after the shell was closed", async () => {
  await connected();
  emit("status", pending[0].sessionId, "closed");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(state).toMatchObject({ status: "disconnected", ending: { kind: "closed" } });
  expect(pending).toHaveLength(1);
});

test("a waiting reconnect starts at once when the network or the user is back", async () => {
  for (const event of ["online", "focus"]) {
    await connected();
    emit("status", pending[0].sessionId, "disconnected");
    expect(state.retry?.at).not.toBeNull();
    window.dispatchEvent(new Event(event));
    await settle();
    expect(state.retry).toMatchObject({ attempt: 1, at: null });
    expect(pending).toHaveLength(2);
    pending[1].resolve();
    await settle();
    expect(state.status).toBe("connected");
    emit("status", pending[1].sessionId, "closed");
    pending = [];
  }
});

test("starts over when the network comes back during an attempt", async () => {
  await connected();
  emit("status", pending[0].sessionId, "disconnected");
  await vi.advanceTimersByTimeAsync(2000);
  expect(pending).toHaveLength(2);
  window.dispatchEvent(new Event("online"));
  await settle();
  expect(pending).toHaveLength(3);
  // The old attempt can still succeed, and must not stay on the server.
  pending[1].resolve();
  pending[2].resolve();
  await settle();
  expect(calls("ssh_disconnect")).toEqual([{ sessionId: pending[1].sessionId }]);
  expect(state.status).toBe("connected");
});

test("reconnects right after the computer slept through the waiting time", async () => {
  await connected();
  emit("status", pending[0].sessionId, "disconnected");
  vi.setSystemTime(Date.now() + 3_600_000);
  await vi.advanceTimersByTimeAsync(1000);
  expect(pending).toHaveLength(2);
});

test("late events of a lost connection don't touch the next one", async () => {
  await connected();
  const old = [...tauri.listeners].map(([, handler]) => handler);
  emit("status", pending[0].sessionId, "disconnected");
  void connection.reconnectNow();
  await settle();
  pending[1].resolve();
  await settle();
  for (const handler of old) handler({ payload: "disconnected" });
  expect(state.status).toBe("connected");
  expect(output).toEqual([]);
  expect(endings).toEqual(["lost"]);
});

test("input keeps its order, one call at a time, and long text arrives whole", async () => {
  await connected();
  holdWrites = true;
  const paste = `${"x".repeat(32 * 1024 - 1)}😀${"y".repeat(40_000)}`;
  expect(connection.write("a")).toBe(true);
  connection.write("b");
  await settle();
  connection.write(paste);
  connection.write("c");
  await settle();
  expect(writes.map((w) => w.data)).toEqual(["ab"]);
  for (let i = 0; i < writes.length; i++) {
    writes[i].resolve();
    await settle();
  }
  expect(writes.map((w) => w.data).join("")).toBe(`ab${paste}c`);
  // A character of two units is never cut in half.
  for (const { data } of writes) expect(data).not.toMatch(/[\ud800-\udbff]$/);
});

test("Ctrl+C stops the rest of a paste, and ends it for a program that waits for that", async () => {
  await connected();
  holdWrites = true;
  connection.write(`\x1b[200~${"x".repeat(100_000)}\x1b[201~`);
  await settle();
  connection.write("\x03");
  writes[0].resolve();
  await settle();
  expect(writes.map((w) => w.data).slice(1)).toEqual(["\x1b[201~\x03"]);
});

test("input that can't be sent reconnects, and none of it reaches the next shell", async () => {
  await connected();
  holdWrites = true;
  connection.write("rm -r ");
  await settle();
  connection.write("old");
  writes[0].reject("SESSION_LOST: The connection to the server was lost.");
  await settle();
  expect(state.status).toBe("reconnecting");
  expect(endings).toEqual(["lost"]);
  expect(connection.write("x")).toBe(false);

  void connection.reconnectNow();
  await settle();
  pending[1].resolve();
  await settle();
  connection.write("ls");
  await settle();
  expect(writes.slice(1).map((w) => [w.sessionId, w.data])).toEqual([[pending[1].sessionId, "ls"]]);
});

test("reports what the terminal has shown, in large steps", async () => {
  await connected();
  const { sessionId } = pending[0];
  for (let i = 0; i < 5; i++) emit("output", sessionId, "x".repeat(10_000));
  expect(calls("ssh_acknowledge")).toEqual([]);
  shown.forEach((done) => done());
  expect(calls("ssh_acknowledge")).toEqual([{ sessionId, chars: 40_000 }]);
  expect(calls("ssh_connect")[0]).toMatchObject({ interactive: true });
});

test("sends the last size only, and the one from while it was connecting", async () => {
  connection.resize(100, 30);
  void connection.connect();
  await settle();
  expect(calls("ssh_connect")[0]).toMatchObject({ cols: 100, rows: 30 });
  connection.resize(120, 40);
  pending[0].resolve();
  await settle();
  const { sessionId } = pending[0];
  expect(calls("ssh_resize")).toEqual([{ sessionId, cols: 120, rows: 40 }]);
  for (let cols = 119; cols >= 90; cols--) connection.resize(cols, 40);
  await vi.advanceTimersByTimeAsync(100);
  expect(calls("ssh_resize").slice(1)).toEqual([{ sessionId, cols: 90, rows: 40 }]);
});

test("goes to the folder once the prompt is there, unless the user was faster", async () => {
  folder = "/var/www/it's";
  await connected();
  emit("output", pending[0].sessionId, "Welcome");
  await vi.advanceTimersByTimeAsync(100);
  emit("output", pending[0].sessionId, "$ ");
  await vi.advanceTimersByTimeAsync(100);
  expect(calls("ssh_write")).toEqual([]);
  await vi.advanceTimersByTimeAsync(100);
  expect(calls("ssh_write").map((w) => w.data)).toEqual([" cd '/var/www/it'\\''s'\r"]);

  emit("status", pending[0].sessionId, "disconnected");
  void connection.reconnectNow();
  await settle();
  pending[1].resolve();
  await settle();
  // An answer of the terminal is not the user.
  connection.write("\x1b[?1;2c");
  connection.write("ls");
  await vi.advanceTimersByTimeAsync(5000);
  expect(calls("ssh_write").map((w) => w.data).slice(1)).toEqual(["\x1b[?1;2cls"]);
});

test("goes to the folder when the prompt came before the connection was reported", async () => {
  folder = "/srv";
  void connection.connect();
  await settle();
  emit("output", pending[0].sessionId, "$ ");
  await vi.advanceTimersByTimeAsync(500);
  pending[0].resolve();
  await settle();
  expect(calls("ssh_write").map((w) => w.data)).toEqual([" cd '/srv'\r"]);
});

test("shows that the server stopped answering, and that it answers again", async () => {
  await connected();
  emit("status", pending[0].sessionId, "silent");
  expect(state).toMatchObject({ status: "connected", silentSince: Date.now() - 5000 });
  emit("status", pending[0].sessionId, "answering");
  expect(state.silentSince).toBeNull();
});

test("closing it while it connects leaves no session and no listener behind", async () => {
  void connection.connect();
  await settle();
  unmount();
  pending[0].resolve();
  await settle();
  expect(calls("ssh_disconnect")).toEqual([{ sessionId: pending[0].sessionId }]);
  expect(tauri.listeners.size).toBe(0);
});

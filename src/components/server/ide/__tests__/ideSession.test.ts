import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ServerCredentialRow } from "@/types/db";

const { invoke, askFileConflict, askUnsaved } = vi.hoisted(() => ({
  invoke: vi.fn(),
  askFileConflict: vi.fn(),
  askUnsaved: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/lib/serverAuth", () => ({ resolveServerAuth: async () => ({ authType: "password" }) }));
vi.mock("@/lib/confirm", () => ({ askFileConflict, askUnsaved, confirmAction: vi.fn() }));

const { createIdeSession } = await import("../ideSession");

/** Files by SFTP session, and the calls that are held back until released */
let disks: Record<string, Record<string, { content: string; mtime: number }>>;
let holdWrite: Promise<void> | null;

const sessions: ReturnType<typeof createIdeSession>[] = [];
function open(id: string, content: string) {
  disks[`ide-${id}`] = { "/a": { content, mtime: 1 }, "/b": { content: "b", mtime: 1 } };
  const session = createIdeSession(id, { id: "s", name: id, host: id } as ServerCredentialRow);
  session.start();
  sessions.push(session);
  const text = (path: string) => session.store.getState().tabs.find((t) => t.path === path);
  return { session, text, disk: disks[`ide-${id}`], state: session.store.getState };
}

beforeEach(() => {
  disks = {};
  holdWrite = null;
  askFileConflict.mockReset();
  askUnsaved.mockReset();
  invoke.mockReset().mockImplementation(async (command: string, args: any) => {
    const disk = disks[args.sessionId];
    if (command === "sftp_read_file") {
      if (!disk[args.path]) throw "No such file";
      return { ...disk[args.path], size: 0 };
    }
    if (command === "sftp_write_file") {
      await holdWrite;
      const current = disk[args.path];
      if (args.expectedMtime !== null && args.expectedMtime !== current.mtime) {
        throw "FILE_CHANGED: changed";
      }
      disk[args.path] = { content: args.content, mtime: current.mtime + 1 };
      return { mtime: current.mtime + 1, size: 0 };
    }
  });
});
afterEach(() => {
  for (const session of sessions.splice(0)) session.stop();
});

it("keeps two sessions with the same path apart", async () => {
  const one = open("one", "first");
  const two = open("two", "second");
  await one.session.openFile("/a");
  await two.session.openFile("/a");
  one.state().updateContent("/a", "edited");
  expect(two.text("/a")).toMatchObject({ content: "second", isDirty: false });
  await one.session.saveFile("/a");
  expect(one.disk["/a"].content).toBe("edited");
  expect(two.disk["/a"].content).toBe("second");
});

it("keeps text typed during a save unsaved", async () => {
  const { session, text, disk, state } = open("one", "a");
  await session.openFile("/a");
  state().updateContent("/a", "saved");
  let release = () => {};
  holdWrite = new Promise((resolve) => (release = resolve));
  const save = session.saveFile("/a");
  state().updateContent("/a", "typed later");
  release();
  expect(await save).toBe(true);
  expect(disk["/a"].content).toBe("saved");
  expect(text("/a")).toMatchObject({ content: "typed later", isDirty: true, saving: false });
});

it("asks before replacing a file that changed on the server", async () => {
  const { session, text, disk, state } = open("one", "a");
  await session.openFile("/a");
  state().updateContent("/a", "mine");
  disk["/a"] = { content: "theirs", mtime: 7 };

  askFileConflict.mockResolvedValueOnce("cancel");
  expect(await session.saveFile("/a")).toBe(false);
  expect(disk["/a"].content).toBe("theirs");
  expect(text("/a")).toMatchObject({ content: "mine", isDirty: true });

  askFileConflict.mockResolvedValueOnce("overwrite");
  expect(await session.saveFile("/a")).toBe(true);
  expect(disk["/a"].content).toBe("mine");
  expect(text("/a")?.isDirty).toBe(false);
});

it("keeps a file open when saving it before closing fails", async () => {
  const { session, text, state } = open("one", "a");
  await session.openFile("/a");
  state().updateContent("/a", "mine");
  const working = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command: string, args: any) => {
    if (command === "sftp_write_file") throw "permission denied";
    return working(command, args);
  });
  askUnsaved.mockResolvedValue("save");
  await session.closeFiles(["/a"]);
  expect(text("/a")).toMatchObject({ content: "mine", isDirty: true });

  askUnsaved.mockResolvedValue("discard");
  await session.closeFiles(["/a"]);
  expect(text("/a")).toBeUndefined();
});

it("shows only the file that was clicked last", async () => {
  const { session, state } = open("one", "a");
  await session.connect();
  const slow = session.openFile("/a", true);
  await session.openFile("/b", true);
  await slow;
  expect(state().activeFile).toBe("/b");
  expect(state().tabs.map((t) => t.path)).toEqual(["/b"]);
});

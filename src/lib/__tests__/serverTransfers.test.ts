import { beforeEach, expect, test, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
const listeners = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => void>());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
    listeners.set(name, handler);
    return () => listeners.delete(name);
  },
}));
vi.mock("@/db/queries/servers", () => ({ createTransferEntry: async () => {} }));

import { useActivityStore } from "@/stores/activityStore";
import { forgetTransfers, queueTransfers, transferFile } from "../serverTransfers";

const upload = (id: string) =>
  transferFile({
    id,
    serverId: "s",
    sessionId: "x",
    protocol: "sftp",
    direction: "upload",
    localPath: `/local/${id}`,
    remotePath: `/www/${id}`,
  });
const queue = (ids: string[], extra = {}) =>
  queueTransfers(ids.map((id) => ({ id, direction: "upload" as const, fileName: id, ...extra })));
const shown = () => useActivityStore.getState().activities;

beforeEach(() => {
  invoke.mockReset();
  useActivityStore.setState({ activities: [] });
});

test("files that upload together are one activity with their joint progress", async () => {
  let arrive!: (version: unknown) => void;
  invoke.mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)));
  queue(["a", "b"]);
  const first = upload("a");
  await vi.waitFor(() => expect(invoke).toHaveBeenCalled());

  listeners.get("transfer-progress-a")!({ payload: { progress: 50 } });
  expect(shown()).toHaveLength(1);
  expect(shown()[0]).toMatchObject({ title: "Uploading 2 files", progress: 0.25, state: "working" });

  arrive(null);
  await first;
  expect(shown()[0]).toMatchObject({ detail: "50%, 1 of 2 done", state: "working" });

  invoke.mockResolvedValueOnce(null);
  await upload("b");
  expect(shown()).toHaveLength(1);
  expect(shown()[0]).toMatchObject({ title: "Uploaded 2 files", state: "success" });
});

test("a failure stays, says why, and can be retried", async () => {
  const retry = vi.fn();
  queue(["a", "b"], { retry });
  invoke.mockRejectedValueOnce("Permission denied").mockResolvedValueOnce(null);
  await expect(upload("a")).rejects.toBe("Permission denied");
  await upload("b");
  expect(shown()).toHaveLength(1);
  expect(shown()[0]).toMatchObject({
    state: "failed",
    title: "Couldn't upload a",
    detail: "Uploaded b. Permission denied",
  });
  shown()[0].action!.run();
  expect(retry).toHaveBeenCalledOnce();

  queue(["a"]);
  expect(shown().map((a) => a.state)).toEqual(["working"]);
  forgetTransfers(["a"]);
});

test("cancel stops the running file, skips the waiting ones, and leaves nothing behind", async () => {
  let stop!: (reason: unknown) => void;
  invoke.mockImplementation((command: string) =>
    command === "cancel_transfer"
      ? Promise.resolve(stop("CANCELED: The transfer was canceled."))
      : new Promise((_, reject) => (stop = reject)),
  );
  queue(["a"]);
  queue(["b"], { skip: () => forgetTransfers(["b"]) });
  const running = upload("a");
  await vi.waitFor(() => expect(invoke).toHaveBeenCalled());

  shown()[0].onCancel!();
  await expect(running).rejects.toContain("CANCELED:");
  expect(shown()).toHaveLength(0);
});

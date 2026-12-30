// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const { invoke, toast } = vi.hoisted(() => ({
  invoke: vi.fn(),
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/plugin-notification", () => ({ isPermissionGranted: async () => false }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/db/queries/servers", () => ({ createTransferEntry: async () => {} }));
vi.mock("@/stores/serverSessionStore", () => ({ useServerSessionStore: { getState: () => ({}) } }));

import type { FileEditor } from "@/hooks/useFileEditor";
import type { FileManagerSession } from "@/hooks/useFileManager";
import { useFileTransfers } from "@/hooks/useFileTransfers";
import { useActivityStore } from "@/stores/activityStore";
import type { ServerCredentialRow } from "@/types/db";
import type { FileEntry, FileTask } from "@/types/server";
import { setFileClipboard, useFileClipboard } from "../clipboard";
import type { ExternalEditor } from "../useExternalEditor";
import { useFileActions, type FileActions } from "../useFileActions";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const editor = { follow: vi.fn(), drop: vi.fn() };
const external = { follow: vi.fn(), drop: vi.fn() };
const onChanged = vi.fn();
const reveal = vi.fn();
let transfers: ReturnType<typeof useFileTransfers>;
let actions: FileActions;
let root: Root;

const session = {
  sessionId: "x",
  sessionTabId: "tab",
  protocol: "sftp" as const,
  serverId: () => "s",
  guard: <T,>(call: Promise<T>) => call,
  isOpen: () => true,
  onChanged,
};
function Harness() {
  transfers = useFileTransfers(session);
  const fm = { ...transfers, protocol: "sftp", home: "/home/dina", browser: { path: "/www", now: { current: { path: "/www" } }, reveal } };
  actions = useFileActions(
    fm as unknown as FileManagerSession,
    editor as unknown as FileEditor,
    external as unknown as ExternalEditor,
    { id: "s" } as ServerCredentialRow,
  );
  return null;
}

const tasks = (): FileTask[] =>
  invoke.mock.calls.filter(([command]) => command === "sftp_run_task").map(([, args]) => args.task);
const entry = (path: string) => ({ path, name: path.split("/").pop(), kind: "file" }) as FileEntry;

beforeEach(async () => {
  vi.resetAllMocks();
  useActivityStore.setState({ activities: [] });
  setFileClipboard(null);
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Harness />));
});
afterEach(() => act(() => root.unmount()));

test("taken names are asked about, and the answer goes to the server", async () => {
  invoke.mockRejectedValueOnce("FILE_EXISTS: a.txt").mockResolvedValue({ created: ["/to/b.txt"], skipped: ["/www/a.txt"] });
  let done!: Promise<unknown>;
  await act(async () => void (done = actions.transfer("copy", ["/www/a.txt", "/www/b.txt"], "/to")));
  expect(actions.conflict).toMatchObject({ names: "a.txt" });
  // It's a question and no failure, so nothing else shows it
  expect(transfers.transfers).toHaveLength(0);
  expect(useActivityStore.getState().activities).toHaveLength(0);

  await act(async () => actions.conflict!.answer("skip"));
  await done;
  expect(actions.conflict).toBeNull();
  expect(tasks().map((t) => "conflict" in t && t.conflict)).toEqual(["fail", "skip"]);
  expect(useActivityStore.getState().activities[0]).toMatchObject({
    state: "success",
    detail: "Skipped 1 that already existed.",
  });
});

test("cancel changes nothing, and what was cut can still be pasted", async () => {
  invoke.mockRejectedValue("FILE_EXISTS: a.txt");
  act(() => actions.toClipboard("cut", [entry("/www/a.txt")]));
  let done!: Promise<unknown>;
  await act(async () => void (done = actions.paste("/to")));
  await act(async () => actions.conflict!.answer(null));
  await done;
  expect(tasks()).toHaveLength(1);
  expect(useFileClipboard.getState().clipboard).not.toBeNull();

  invoke.mockResolvedValue({ created: ["/to/a.txt"], skipped: [] });
  await act(() => actions.paste("/to"));
  expect(useFileClipboard.getState().clipboard).toBeNull();
  // Open files go on at the new place
  expect(editor.follow).toHaveBeenCalledExactlyOnceWith("/www/a.txt", "/to/a.txt");
});

test("two questions wait for each other, each with its own answer", async () => {
  invoke.mockRejectedValueOnce("FILE_EXISTS: a").mockRejectedValueOnce("FILE_EXISTS: b").mockResolvedValue({ created: [], skipped: [] });
  await act(async () => {
    void actions.transfer("copy", ["/www/a"], "/one");
    void actions.transfer("copy", ["/www/b"], "/two");
  });
  await act(async () => actions.conflict!.answer("replace"));
  expect(actions.conflict).toMatchObject({ names: "b" });
  await act(async () => actions.conflict!.answer("keepBoth"));
  expect(tasks().slice(2)).toMatchObject([
    { toDir: "/one", conflict: "replace" },
    { toDir: "/two", conflict: "keepBoth" },
  ]);
});

test("a copy in the same folder makes a second one, a move there does nothing", async () => {
  invoke.mockResolvedValue({ created: [], skipped: [] });
  await act(() => actions.transfer("copy", ["/www/a"], "/www"));
  expect(tasks()).toMatchObject([{ conflict: "keepBoth" }]);
  await act(() => actions.transfer("move", ["/www/a"], "/www"));
  expect(tasks()).toHaveLength(1);
});

test("a folder doesn't go into itself, and the system stays where it is", async () => {
  await act(() => actions.transfer("copy", ["/www/app"], "/www/app/old"));
  await act(() => actions.transfer("move", ["/www/app"], "/www/app"));
  await act(() => actions.transfer("move", ["/etc"], "/www"));
  await act(() => actions.transfer("move", ["/home/dina"], "/www"));
  act(() => actions.remove([entry("/www/a"), entry("/usr")]));
  expect(invoke).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledTimes(5);
  expect(actions.dialog).toBeNull();
});

test("a failure stays in the list and the Island, and trying again asks about names too", async () => {
  invoke.mockRejectedValueOnce("No space left").mockRejectedValueOnce("FILE_EXISTS: a");
  await act(() => actions.transfer("copy", ["/www/a"], "/to"));
  expect(transfers.transfers).toMatchObject([{ status: "failed", error: "No space left" }]);
  // Part of it may be there
  expect(onChanged).toHaveBeenLastCalledWith(["/to"]);

  await act(async () => useActivityStore.getState().activities[0].action!.run());
  expect(transfers.transfers).toHaveLength(0);
  expect(actions.conflict).toMatchObject({ names: "a" });
});

test("an archive that exists is a failure with a reason, because only another name helps", async () => {
  invoke.mockRejectedValue("FILE_EXISTS: site.zip");
  await act(() => actions.perform({ kind: "compress", paths: ["/www/a"], archive: "/www/site.zip" }));
  expect(actions.conflict).toBeNull();
  expect(transfers.transfers).toMatchObject([{ status: "failed", error: "site.zip already exists." }]);
});

test("links that an archive may not bring along are said to be left out", async () => {
  invoke.mockResolvedValue({ created: ["/www/site"], skipped: ["current"] });
  await act(() => actions.perform({ kind: "extract", archive: "/www/site.zip", toDir: "/www", conflict: "fail" }));
  expect(useActivityStore.getState().activities[0]).toMatchObject({
    title: "Extracted site.zip",
    detail: "Left out 1 link that leads out of the folder.",
  });
  // What is new in the folder on screen is shown
  expect(reveal).toHaveBeenCalledExactlyOnceWith("/www/site");
});

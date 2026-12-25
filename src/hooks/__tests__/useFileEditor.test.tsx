// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const answers = vi.hoisted(() => ({ unsaved: vi.fn(), conflict: vi.fn() }));
vi.mock("@/lib/confirm", () => ({
  askUnsaved: answers.unsaved,
  askFileConflict: answers.conflict,
}));
vi.mock("@/lib/quit", () => ({ useUnsavedWork: () => {} }));

import { isDirty, useFileEditor, type FileEditor } from "../useFileEditor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const readFile = vi.fn();
const writeFile = vi.fn();
let editor: FileEditor;
let root: Root;

function Harness() {
  editor = useFileEditor({ readFile, writeFile });
  return null;
}

beforeEach(async () => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  readFile.mockResolvedValue({ content: "old", mtime: 1, size: 3 });
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Harness />));
  await act(() => editor.open("/a"));
});
afterEach(() => act(() => root.unmount()));

test("text typed during a save stays unsaved", async () => {
  let finish!: (version: { mtime: number; size: number }) => void;
  writeFile.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  act(() => editor.change("/a", "one"));
  let saved!: Promise<boolean>;
  act(() => void (saved = editor.save("/a")));
  act(() => editor.change("/a", "one two"));
  await act(async () => {
    finish({ mtime: 2, size: 3 });
    await saved;
  });

  expect(writeFile).toHaveBeenCalledExactlyOnceWith("/a", "one", 1);
  expect(editor.tabs[0]).toMatchObject({ content: "one two", savedContent: "one", mtime: 2 });
  expect(isDirty(editor.tabs[0])).toBe(true);
});

test("a file that changed on the server is only overwritten when the user says so", async () => {
  writeFile.mockRejectedValueOnce("FILE_CHANGED: a").mockResolvedValue({ mtime: 9, size: 4 });
  act(() => editor.change("/a", "mine"));

  answers.conflict.mockResolvedValueOnce("cancel");
  await act(() => editor.save("/a"));
  expect(writeFile).toHaveBeenCalledTimes(1);
  expect(editor.tabs[0]).toMatchObject({ content: "mine", savedContent: "old" });

  writeFile.mockRejectedValueOnce("FILE_CHANGED: a");
  answers.conflict.mockResolvedValueOnce("overwrite");
  await act(() => editor.save("/a"));
  expect(writeFile).toHaveBeenLastCalledWith("/a", "mine", undefined);
  expect(isDirty(editor.tabs[0])).toBe(false);
});

test("closing keeps the file when the user cancels or the save fails", async () => {
  act(() => editor.change("/a", "mine"));

  answers.unsaved.mockResolvedValueOnce("cancel");
  await act(async () => expect(await editor.close(["/a"])).toBe(false));

  answers.unsaved.mockResolvedValueOnce("save");
  writeFile.mockRejectedValueOnce("SESSION_LOST: gone");
  await act(async () => expect(await editor.close(["/a"])).toBe(false));
  expect(editor.tabs[0].content).toBe("mine");

  answers.unsaved.mockResolvedValueOnce("discard");
  await act(async () => expect(await editor.close(["/a"])).toBe(true));
  expect(editor.tabs).toHaveLength(0);
});

test("reopening a file shows the server's version, but never over unsaved text", async () => {
  readFile.mockResolvedValue({ content: "newer", mtime: 5, size: 5 });
  await act(() => editor.open("/a"));
  expect(editor.tabs[0]).toMatchObject({ content: "newer", mtime: 5 });

  act(() => editor.change("/a", "mine"));
  await act(() => editor.open("/a"));
  expect(editor.tabs[0].content).toBe("mine");
});

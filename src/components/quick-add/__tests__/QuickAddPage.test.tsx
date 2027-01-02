// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const listeners = new Map<string, () => void>();
const { invoke, saveDraft } = vi.hoisted(() => ({ invoke: vi.fn(), saveDraft: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (event: string, handler: () => void) => {
    listeners.set(event, handler);
    return () => {};
  },
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/lib/quickAdd/save", () => ({ saveDraft }));
vi.mock("@/lib/quickAdd/forgetFiles", () => ({ forgetFiles: vi.fn() }));
vi.mock("@/stores/settingsStore", () => ({
  useSettingsStore: { getState: () => ({ loadSettings: async () => {} }) },
}));
vi.mock("../NoteEditor", () => ({ NoteEditor: () => null }));
vi.mock("../projects", async (original) => ({
  ...(await original<typeof import("../projects")>()),
  useQuickProjects: () => quickProjects,
}));

import { DRAFT_KEY } from "@/lib/quickAdd/draft";
import { QuickAddPage } from "../QuickAddPage";

const quickProjects = {
  projects: [{ id: "p1", name: "Kopi Shop", color: "blue", usedAt: new Date().toISOString() }],
  reload: () => {},
};
let root: Root;
const undo = vi.fn();
const input = () => document.querySelector("input") as HTMLInputElement;
const hidden = () => invoke.mock.calls.filter(([command]) => command === "quick_add_hide").length;
const search = () => document.querySelector<HTMLInputElement>('[aria-label="Find a project"]');
const pill = () => document.querySelector('[aria-label^="Goes to"]')?.getAttribute("aria-label");
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(300)));
const press = (key: string, more: KeyboardEventInit = {}, on: HTMLElement = input()) =>
  act(async () => void on.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more })));
async function type(text: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), text);
  await act(async () => void input().dispatchEvent(new Event("input", { bubbles: true })));
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  localStorage.clear();
  undo.mockReset().mockResolvedValue(undefined);
  saveDraft.mockReset().mockResolvedValue({ kind: "shelf", text: "Added to the Shelf", path: null, undo });
  invoke.mockReset().mockImplementation(async (command: string) => {
    if (command === "quick_add_hide") listeners.get("quick-add-hidden")!();
    return null;
  });
  document.body.innerHTML = "<div id='root'></div>";
  root = createRoot(document.getElementById("root")!);
  await act(async () => root.render(<QuickAddPage />));
  await act(async () => listeners.get("quick-add-shown")!());
  await type("tanya vendor");
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("saves once on two quick Returns, then hides empty", async () => {
  await press("Enter");
  await press("Enter");
  expect(saveDraft).toHaveBeenCalledTimes(1);
  await settle();
  expect(document.body.textContent).toContain("Added to the Shelf");
  expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
  expect(hidden()).toBe(0);
  await act(async () => void (await vi.advanceTimersByTimeAsync(900)));
  expect(hidden()).toBe(1);
  expect(input().value).toBe("");
});

it("brings the draft back with Undo and stays open", async () => {
  await press("Enter");
  await settle();
  await press("z", { code: "KeyZ", ctrlKey: true });
  await settle();
  expect(undo).toHaveBeenCalledTimes(1);
  expect(input().value).toBe("tanya vendor");
  expect(localStorage.getItem(DRAFT_KEY)).toContain("tanya vendor");
  await act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
  expect(hidden()).toBe(0);
});

it("keeps the text when saving failed, and tries again", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  saveDraft.mockRejectedValueOnce("The disk is full.");
  await press("Enter");
  await settle();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("Couldn't save it. The disk is full.");
  expect(localStorage.getItem(DRAFT_KEY)).toContain("tanya vendor");
  await press("Enter");
  await settle();
  expect(saveDraft).toHaveBeenCalledTimes(2);
  expect(document.body.textContent).toContain("Added to the Shelf");
});

it("hides with Esc and still has the text", async () => {
  await press("Escape");
  expect(hidden()).toBe(1);
  await act(async () => listeners.get("quick-add-shown")!());
  expect(input().value).toBe("tanya vendor");
});

it("chooses the destination with a key", async () => {
  await press("1", { code: "Digit1", ctrlKey: true });
  await press("Enter");
  expect(saveDraft.mock.calls[0][1].destination).toBe("task");
});

it("asks for the project of a page, and never saves it somewhere else", async () => {
  await press("2", { code: "Digit2", ctrlKey: true });
  await settle();
  expect(search()).not.toBeNull();
  expect(pill()).toBe("Goes to Page");
  await press("Enter", { ctrlKey: true });
  await settle();
  expect(saveDraft).not.toHaveBeenCalled();
  await press("Enter", {}, search()!);
  await settle();
  expect(search()).toBeNull();
  expect(pill()).toBe("Goes to Page in Kopi Shop");
  await press("Enter", { ctrlKey: true });
  expect(saveDraft.mock.calls[0][1]).toMatchObject({ destination: "page", projectId: "p1" });
});

it("goes back to the former destination with Esc in the list of projects", async () => {
  await press("1", { code: "Digit1", ctrlKey: true });
  await press("2", { code: "Digit2", ctrlKey: true });
  await settle();
  await press("Escape", {}, search()!);
  await settle();
  expect(search()).toBeNull();
  expect(hidden()).toBe(0);
  expect(pill()).toBe("Goes to Tasks");
});

it("opens the menu on a whole click, so letting go of the mouse chooses nothing", async () => {
  const button = document.querySelector<HTMLElement>('[aria-label^="Goes to"]')!;
  const menu = () => document.querySelector('[role="menu"]');
  const mouse = (type: string) =>
    act(async () => void button.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 })));
  await mouse("pointerdown");
  await settle();
  expect(menu()).toBeNull();
  await mouse("pointerup");
  await mouse("click");
  await settle();
  expect(menu()).not.toBeNull();
  expect(search()).toBeNull();
});

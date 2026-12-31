// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/db/client", () => ({ db: {} }));

import { newDraft } from "@/lib/quickAdd/draft";
import type { Draft } from "@/lib/quickAdd/types";
import { QuickLine } from "../QuickLine";

const projects = [
  { id: "p1", name: "E-Office", color: "blue", usedAt: new Date().toISOString() },
  { id: "p2", name: "E-Office Aceh Besar", color: "green", usedAt: new Date().toISOString() },
  { id: "p3", name: "Kopi Shop", color: "pink", usedAt: new Date().toISOString() },
];
const onEnter = vi.fn();
const onShiftEnter = vi.fn();
let root: Root;
let draft: Draft;

function Harness() {
  const [state, setState] = useState(newDraft);
  draft = state;
  return (
    <QuickLine
      autoFocus
      draft={state}
      onDraft={(change) => setState((old) => ({ ...old, ...change }))}
      projects={projects}
      onEnter={onEnter}
      onShiftEnter={onShiftEnter}
    />
  );
}

const input = () => document.querySelector("input") as HTMLInputElement;
const options = () => [...document.querySelectorAll('[role="option"]')];
const selected = () => document.querySelector('[aria-selected="true"]')?.textContent;
const press = (key: string, more: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more });
  act(() => void input().dispatchEvent(event));
  return event;
};
function type(text: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), text);
  act(() => void input().dispatchEvent(new Event("input", { bubbles: true })));
}
const click = (label: string) =>
  act(() => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click());

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  onEnter.mockReset();
  onShiftEnter.mockReset();
  document.body.innerHTML = "<div id='root'></div>";
  root = createRoot(document.getElementById("root")!);
  act(() => root.render(<Harness />));
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it("adds with Return and opens the note with Shift and Return", () => {
  type("tanya vendor");
  press("Enter");
  expect(onEnter).toHaveBeenCalledTimes(1);
  press("Enter", { shiftKey: true });
  expect(onShiftEnter).toHaveBeenCalledTimes(1);
  expect(onEnter).toHaveBeenCalledTimes(1);
});

it("leaves Return to the input method and ignores a held key", () => {
  type("kopi");
  press("Enter", { isComposing: true });
  press("Enter", { keyCode: 229 });
  press("Enter", { repeat: true });
  expect(onEnter).not.toHaveBeenCalled();
});

it("chooses a project with the arrows and Return, and goes on after it", () => {
  type("kirim @eof");
  expect(options()).toHaveLength(2);
  press("ArrowDown");
  expect(selected()).toContain("Aceh Besar");
  press("ArrowDown");
  press("ArrowUp");
  press("Enter");
  expect(onEnter).not.toHaveBeenCalled();
  expect(draft.line).toBe("kirim @E-Office Aceh Besar ");
  expect(options()).toHaveLength(0);
  expect(document.activeElement).toBe(input());
  type("kirim @E-Office Aceh Besar a");
  expect(options()).toHaveLength(0);
  press("Enter");
  expect(onEnter).toHaveBeenCalledTimes(1);
});

it("keeps the @ as text with Esc, and only then lets Esc through", () => {
  type("tulis @eof");
  expect(press("Escape").defaultPrevented).toBe(true);
  expect(options()).toHaveLength(0);
  expect(draft.line).toBe("tulis @eof");
  expect(press("Escape").defaultPrevented).toBe(false);
});

it("says when there is no such project, and still adds with Return", () => {
  type("kirim @zzz");
  expect(document.body.textContent).toContain("No project called “zzz”");
  press("Enter");
  expect(onEnter).toHaveBeenCalledTimes(1);
});

it("doesn't take the @ of an email address for a project", () => {
  type("kirim ke budi@kopi");
  expect(options()).toHaveLength(0);
});

it("turns the words of a chip back into text, until they are typed again", () => {
  type("cek server besok");
  click("Remove the date");
  expect(draft.line).toBe("cek server besok");
  expect(document.querySelector('[aria-label="Remove the date"]')).toBeNull();
  type("cek server");
  type("cek server besok");
  expect(document.querySelector('[aria-label="Remove the date"]')).not.toBeNull();
});

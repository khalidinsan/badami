// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const listeners = new Map<string, () => void>();
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (event: string, handler: () => void) => {
    listeners.set(event, handler);
    return () => {};
  },
}));

import { QuickAccessPage } from "../QuickAccessPage";

const hit = (id: string) => ({
  id, type: "web_login", name: id, username: "me", url: null, urls: [], serviceName: null,
  hasPassword: true, hasTotp: false, favorite: false, group: "other",
});
const view = { visible: true, app: "Slack", typing: "ready", enter: "fill", passwordHint: null, notice: null };
let root: Root;
let searches: { query: string; answer: (ids: string[]) => void }[];

const input = () => document.querySelector("input") as HTMLInputElement;
const runs = () => invoke.mock.calls.filter(([command]) => command === "quick_access_run").map(([, args]) => args);
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 5))));
async function type(text: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), text);
  await act(async () => void input().dispatchEvent(new Event("input", { bubbles: true })));
}
async function press(key: string, more: KeyboardEventInit = {}) {
  await act(async () => void input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more })));
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  searches = [];
  invoke.mockReset();
  invoke.mockImplementation((command: string, args?: { query: string }) => {
    if (command === "quick_access_view") return Promise.resolve(view);
    if (command !== "quick_access_search") return Promise.resolve(null);
    return new Promise((resolve) => {
      searches.push({ query: args!.query, answer: (ids) => resolve({ items: ids.map(hit), total: ids.length }) });
    });
  });
  document.body.innerHTML = "<div id='root'></div>";
  root = createRoot(document.getElementById("root")!);
  await act(async () => root.render(<QuickAccessPage />));
  await settle();
  searches[searches.length - 1].answer(["Bank", "GitHub"]);
  await settle();
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it("never runs an item of the old list when Enter comes before the results", async () => {
  await type("git");
  await press("Enter");
  expect(runs()).toEqual([]);
  searches[searches.length - 1].answer(["GitHub"]);
  await settle();
  expect(runs()).toEqual([{ id: "GitHub", action: "fill" }]);
});

it("ignores a held Enter and one that ends an input method", async () => {
  await press("Enter", { repeat: true });
  await press("Enter", { isComposing: true });
  await settle();
  expect(runs()).toEqual([]);
  await press("Enter");
  await settle();
  expect(runs()).toEqual([{ id: "Bank", action: "fill" }]);
});

it("forgets everything when it closes", async () => {
  await type("bank");
  await act(async () => listeners.get("quick-access-hidden")!());
  expect(document.body.textContent).toBe("");
  await act(async () => listeners.get("quick-access-shown")!());
  expect(input().value).toBe("");
});

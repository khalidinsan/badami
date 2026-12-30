// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FileEntry } from "@/types/server";
import { selectOnly } from "../selection";
import { useFileBrowser, type FileBrowser } from "../useFileBrowser";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Requests that wait for an answer, oldest first */
let waiting: { path: string; answer: (names: string[]) => void; fail: (reason: string) => void }[];
const list = vi.fn();
let browser: FileBrowser;
let root: Root;

function Harness() {
  browser = useFileBrowser("/", list);
  return null;
}

const entriesOf = (path: string, names: string[]) =>
  names.map((name) => ({ name, path: `${path === "/" ? "" : path}/${name}` }) as FileEntry);
const names = () => browser.entries?.map((e) => e.name);
/** Answer the oldest request for a folder. */
const answer = (path: string, found: string[]) =>
  act(async () => {
    const at = waiting.findIndex((w) => w.path === path);
    waiting.splice(at, 1)[0].answer(found);
  });
const fail = (path: string, reason = "no such file") =>
  act(async () => {
    const at = waiting.findIndex((w) => w.path === path);
    waiting.splice(at, 1)[0].fail(reason);
  });
const start = <T,>(action: () => Promise<T>) => {
  let result!: Promise<T>;
  act(() => void (result = action()));
  result.catch(() => {});
  return result;
};
const visit = async (path: string, found: string[]) => {
  start(() => browser.navigateTo(path));
  await answer(path, found);
};

beforeEach(async () => {
  waiting = [];
  list.mockImplementation(
    (path: string) =>
      new Promise((resolve, reject) =>
        waiting.push({ path, answer: (n) => resolve(entriesOf(path, n)), fail: reject }),
      ),
  );
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Harness />));
  await visit("/", ["etc", "var"]);
});
afterEach(() => act(() => root.unmount()));

test("a slow listing of an older choice never replaces the newer folder", async () => {
  const slow = start(() => browser.navigateTo("/slow"));
  expect(browser).toMatchObject({ path: "/", opening: "/slow" });
  expect(names()).toEqual(["etc", "var"]);
  const fast = start(() => browser.navigateTo("/fast"));
  await answer("/fast", ["new"]);
  expect(browser).toMatchObject({ path: "/fast", opening: null });

  await answer("/slow", ["old"]);
  expect(browser.path).toBe("/fast");
  expect(names()).toEqual(["new"]);
  expect(await fast).toBe(true);
  expect(await slow).toBe(false);
  // The folder that was passed over isn't in the history
  start(() => browser.travel(-1));
  expect(browser.opening).toBe("/");
});

test("an older refresh never replaces a newer one, and one that ends late is ignored", async () => {
  start(() => browser.refresh());
  start(() => browser.refresh());
  const [older, newer] = waiting;
  await act(async () => newer.answer(["two"]));
  await act(async () => older.answer(["one"]));
  expect(names()).toEqual(["two"]);

  start(() => browser.refresh());
  start(() => browser.navigateTo("/www"));
  await answer("/www", ["index.php"]);
  await answer("/", ["late"]);
  expect(browser.path).toBe("/www");
  expect(names()).toEqual(["index.php"]);
});

test("a folder that can't be opened leaves everything as it was", async () => {
  const opening = start(() => browser.navigateTo("/gone"));
  await fail("/gone");
  await expect(opening).rejects.toBe("no such file");
  expect(browser).toMatchObject({ path: "/", opening: null, canGoBack: false });
});

test("back and forward bring back the scroll position and the selection", async () => {
  await visit("/www", ["a", "b", "c"]);
  act(() => browser.setSelection(selectOnly("/www/b")));
  browser.scroll.current = 420;
  await visit("/www/b", ["x"]);
  expect(browser.selection.paths.size).toBe(0);
  expect(browser.arrival.scroll).toBe(0);

  start(() => browser.travel(-1));
  // "c" is new, and "b" is still there
  await answer("/www", ["b", "c"]);
  expect(browser.arrival.scroll).toBe(420);
  expect([...browser.selection.paths]).toEqual(["/www/b"]);
  expect(browser).toMatchObject({ canGoBack: true, canGoForward: true });

  start(() => browser.travel(1));
  await answer("/www/b", ["x"]);
  expect(browser).toMatchObject({ path: "/www/b", canGoForward: false });
  // Going somewhere else ends the way forward
  start(() => browser.travel(-1));
  await answer("/www", ["b"]);
  await visit("/etc", ["hosts"]);
  expect(browser.canGoForward).toBe(false);
});

test("pressing back twice goes two steps, and a folder that is gone leaves the history", async () => {
  await visit("/a", []);
  await visit("/b", []);
  start(() => browser.travel(-1));
  start(() => browser.travel(-1));
  await answer("/", ["a", "b"]);
  expect(browser).toMatchObject({ path: "/", canGoBack: false });
  await answer("/a", ["late"]);
  expect(browser.path).toBe("/");

  const forward = start(() => browser.travel(1));
  await fail("/a");
  await expect(forward).rejects.toBe("no such file");
  start(() => browser.travel(1));
  await answer("/b", []);
  expect(browser).toMatchObject({ path: "/b", canGoForward: false });
});

test("a refresh keeps the selection of what is still there", async () => {
  act(() => browser.setSelection({ paths: new Set(["/etc", "/var"]), cursor: "/etc", anchor: "/etc" }));
  start(() => browser.refresh());
  await answer("/", ["var", "srv"]);
  expect([...browser.selection.paths]).toEqual(["/var"]);
});

test("a change during a slow listing reads the folder again afterwards", async () => {
  start(() => browser.navigateTo("/www"));
  start(() => browser.refresh());
  expect(waiting).toHaveLength(1);
  await answer("/www", ["before"]);
  await answer("/www", ["after"]);
  expect(names()).toEqual(["after"]);
});

test("reconnecting opens the same folder, or the nearest one that is there", async () => {
  await visit("/www/app", ["x"]);
  act(() => browser.setSelection(selectOnly("/www/app/x")));
  start(() => browser.openNearest("/www/app"));
  await answer("/www/app", ["x", "y"]);
  expect([...browser.selection.paths]).toEqual(["/www/app/x"]);

  const nearest = start(() => browser.openNearest("/www/app"));
  await fail("/www/app");
  await answer("/www", ["other"]);
  expect(await nearest).toEqual({ path: "/www", reason: "no such file" });
  expect(browser.path).toBe("/www");

  // A lost connection says nothing about the folder
  const lost = start(() => browser.openNearest("/www"));
  await fail("/www", "SESSION_LOST: gone");
  await expect(lost).rejects.toContain("SESSION_LOST");
  expect(waiting).toHaveLength(0);
});

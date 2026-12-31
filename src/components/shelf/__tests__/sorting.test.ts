import { describe, expect, it } from "vitest";
import { neighbour, nextAfter, projectsInText, shelfKey } from "../sorting";

const press = (key: string, extra: Partial<KeyboardEvent> = {}) => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  repeat: false,
  ...extra,
});

describe("shelfKey", () => {
  it.each([
    ["ArrowDown", "next"],
    ["j", "next"],
    ["ArrowUp", "previous"],
    ["k", "previous"],
    ["t", "task"],
    ["p", "project"],
    ["Backspace", "delete"],
    ["Delete", "delete"],
  ])("%s means %s", (key, action) => {
    expect(shelfKey(press(key), false)).toBe(action);
  });

  it("knows the letters with Caps Lock on", () => {
    expect(shelfKey(press("T"), false)).toBe("task");
  });

  it("does nothing while the user types or a dialog is open", () => {
    for (const key of ["t", "Backspace", "ArrowDown"]) expect(shelfKey(press(key), true)).toBeNull();
  });

  it("leaves shortcuts of the app alone", () => {
    expect(shelfKey(press("t", { metaKey: true }), false)).toBeNull();
    expect(shelfKey(press("p", { ctrlKey: true }), false)).toBeNull();
    expect(shelfKey(press("Backspace", { altKey: true }), false)).toBeNull();
  });

  it("moves on while a key is held, but deletes only once", () => {
    expect(shelfKey(press("ArrowDown", { repeat: true }), false)).toBe("next");
    expect(shelfKey(press("Backspace", { repeat: true }), false)).toBeNull();
  });
});

describe("neighbour", () => {
  it("stops at both ends", () => {
    expect(neighbour(["a", "b"], "a", 1)).toBe("b");
    expect(neighbour(["a", "b"], "b", 1)).toBe("b");
    expect(neighbour(["a", "b"], "a", -1)).toBe("a");
  });

  it("starts at the top when the open one is not in the list", () => {
    expect(neighbour(["a", "b"], "gone", 1)).toBe("a");
    expect(neighbour([], null, 1)).toBeNull();
  });
});

describe("nextAfter", () => {
  it("opens the one below", () => {
    expect(nextAfter(["a", "b", "c"], "b", ["a", "c"])).toBe("c");
  });

  it("opens the one above after the last", () => {
    expect(nextAfter(["a", "b", "c"], "c", ["a", "b"])).toBe("b");
  });

  it("skips what another window took away in the meantime", () => {
    expect(nextAfter(["a", "b", "c", "d"], "b", ["a", "d"])).toBe("d");
    expect(nextAfter(["a", "b", "c"], "b", ["a"])).toBe("a");
  });

  it("never opens the one that leaves, also when the list still has it", () => {
    expect(nextAfter(["a"], "a", ["a"])).toBeNull();
  });

  it("opens what came in when nothing else is left", () => {
    expect(nextAfter(["a"], "a", ["new"])).toBe("new");
  });
});

describe("projectsInText", () => {
  const projects = [{ name: "E-Office" }, { name: "E-Office Aceh Besar" }, { name: "Go" }];

  it("finds a whole name, whatever its case and dashes", () => {
    expect(projectsInText("Halaman login e office error", projects)).toEqual([{ name: "E-Office" }]);
  });

  it("puts the longer name first", () => {
    expect(projectsInText("rapat E-Office Aceh Besar", projects).map((p) => p.name)).toEqual([
      "E-Office Aceh Besar",
      "E-Office",
    ]);
  });

  it("does not find a name inside another word", () => {
    expect(projectsInText("Google", projects)).toEqual([]);
  });
});

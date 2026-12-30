import { describe, expect, test } from "vitest";
import { isWithin, normalizePath } from "@/lib/remoteFiles";
import type { FileEntry } from "@/types/server";
import { fromOctal, hasRight, RIGHTS, toggleRight, toOctal, WHO } from "../permissions";
import { isTopLevel, isVeryLarge, whyProtected } from "../protectedPaths";
import { findByTyping, NOTHING, pick, selectAll, selectOnly, step } from "../selection";
import { nextSort, sortEntries } from "../sorting";

const LIST = ["a", "b", "c", "d", "e"];
const chosen = (sel: { paths: ReadonlySet<string> }) => [...sel.paths].sort().join("");

describe("selection", () => {
  test("a click replaces, a toggle adds and removes, a range goes from the last click", () => {
    let sel = pick(NOTHING, LIST, "b", {});
    expect(chosen(sel)).toBe("b");
    sel = pick(sel, LIST, "d", { toggle: true });
    expect(chosen(sel)).toBe("bd");
    sel = pick(sel, LIST, "b", { toggle: true });
    expect(chosen(sel)).toBe("d");
    sel = pick(selectOnly("d"), LIST, "b", { range: true });
    expect(chosen(sel)).toBe("bcd");
    // The range starts at the same place again
    sel = pick(sel, LIST, "e", { range: true });
    expect(chosen(sel)).toBe("de");
  });

  test("a range adds to what is selected with the toggle key, and works when its start is gone", () => {
    const sel = pick(pick(selectOnly("a"), LIST, "c", { toggle: true }), LIST, "d", { toggle: true, range: true });
    expect(chosen(sel)).toBe("acd");
    expect(chosen(pick(selectOnly("gone"), LIST, "c", { range: true }))).toBe("c");
  });

  test("arrow keys move, stop at the ends, and extend with shift in both directions", () => {
    expect(chosen(step(NOTHING, LIST, 1, {}))).toBe("a");
    expect(chosen(step(NOTHING, LIST, -1, {}))).toBe("e");
    expect(chosen(step(selectOnly("e"), LIST, 1, {}))).toBe("e");
    expect(chosen(step(selectOnly("b"), LIST, 10, {}))).toBe("e");
    let sel = step(selectOnly("c"), LIST, 1, { extend: true });
    expect(chosen(sel)).toBe("cd");
    sel = step(sel, LIST, -1, { extend: true });
    sel = step(sel, LIST, -1, { extend: true });
    expect(chosen(sel)).toBe("bc");
    expect(chosen(step(selectOnly("c"), LIST, "first", { extend: true }))).toBe("abc");
    expect(step(NOTHING, [], 1, {})).toBe(NOTHING);
  });

  test("select all keeps the keyboard where it is", () => {
    expect(selectAll(selectOnly("c"), LIST)).toMatchObject({ cursor: "c" });
    expect(chosen(selectAll(NOTHING, LIST))).toBe("abcde");
  });

  test("typing jumps to a name, and repeating a letter goes through all of them", () => {
    const names = ["app", "artisan", "Assets", "public"];
    expect(findByTyping(names, "a", -1)).toBe(0);
    expect(findByTyping(names, "a", 0)).toBe(1);
    expect(findByTyping(names, "aa", 1)).toBe(2);
    expect(findByTyping(names, "aaa", 2)).toBe(0);
    expect(findByTyping(names, "ar", 0)).toBe(1);
    expect(findByTyping(names, "ar", 1)).toBe(1);
    expect(findByTyping(names, "x", 2)).toBe(-1);
  });
});

describe("sorting", () => {
  const entry = (name: string, extra: Partial<FileEntry> = {}) =>
    ({ name, path: `/${name}`, kind: "file", size: 0, modified: 0, mode: 0o644, owner: "", group: "", ...extra }) as FileEntry;
  const names = (list: FileEntry[]) => list.map((e) => e.name).join(" ");
  const sizeOf = (e: FileEntry) => (e.kind === "directory" ? -1 : e.size);

  test("folders come first in both directions, and numbers in names count", () => {
    const list = [entry("file10"), entry("file2"), entry("zoo", { kind: "directory" }), entry("Beta"), entry("bin", { kind: "directory" })];
    expect(names(sortEntries(list, { key: "name", descending: false }, sizeOf))).toBe("bin zoo Beta file2 file10");
    expect(names(sortEntries(list, { key: "name", descending: true }, sizeOf))).toBe("zoo bin file10 file2 Beta");
    expect(names(list)).toBe("file10 file2 zoo Beta bin");
  });

  test("equal values stay in the order of their names", () => {
    const list = [entry("c", { size: 5 }), entry("b", { size: 9 }), entry("a", { size: 5 })];
    expect(names(sortEntries(list, { key: "size", descending: true }, sizeOf))).toBe("b a c");
    expect(names(sortEntries(list, { key: "size", descending: false }, sizeOf))).toBe("a c b");
  });

  test("sizes and dates start with the largest, a second click turns the order around", () => {
    const first = nextSort({ key: "name", descending: false }, "size");
    expect(first).toEqual({ key: "size", descending: true });
    expect(nextSort(first, "size").descending).toBe(false);
    expect(nextSort(first, "name")).toEqual({ key: "name", descending: false });
  });
});

describe("permissions", () => {
  test("the grid and the number say the same, for every mode", () => {
    for (let mode = 0; mode <= 0o777; mode++) {
      expect(fromOctal(toOctal(mode))).toBe(mode);
      let built = 0;
      for (const who of WHO) for (const right of RIGHTS) if (hasRight(mode, who, right)) built = toggleRight(built, who, right);
      expect(built).toBe(mode);
    }
    expect(hasRight(0o640, "group", "read")).toBe(true);
    expect(hasRight(0o640, "group", "write")).toBe(false);
    expect(toOctal(toggleRight(0o644, "owner", "execute"))).toBe("744");
  });

  test("the special bits stay, and other text is no mode", () => {
    expect(toOctal(toggleRight(0o2755, "public", "read"))).toBe("2751");
    expect(toOctal(0o5)).toBe("005");
    for (const text of ["", "75", "789", "77777", "rwx", "0x1"]) expect(fromOctal(text)).toBeNull();
  });
});

describe("protected paths", () => {
  test("the system and the home folder can't be deleted, however they are written", () => {
    for (const path of ["/", "/etc", "/etc/", "/usr", "/home", "//etc", "/var/../etc", "/home/dina", "/home/dina/"]) {
      expect(whyProtected(path, "/home/dina"), path).toBeTruthy();
    }
    // A home in an unusual place protects what it is in
    expect(whyProtected("/data", "/data/users/dina")).toContain("Your home folder");
  });

  test("everything else can", () => {
    for (const path of ["/home/dina/site", "/home/dina2", "/etc/nginx/old.conf", "/var/www", "/srv", "/etcetera"]) {
      expect(whyProtected(path, "/home/dina"), path).toBeNull();
    }
    expect(whyProtected("/srv", null)).toBeNull();
    // An account that starts in "/" must not protect everything
    expect(whyProtected("/srv", "/")).toBeNull();
  });

  test("top level and very large folders need more care", () => {
    expect(isTopLevel("/srv/")).toBe(true);
    expect(isTopLevel("/srv/app")).toBe(false);
    expect(isVeryLarge({ size: 2 ** 30, files: 1 })).toBe(true);
    expect(isVeryLarge({ size: 1, files: 20_000 })).toBe(true);
    expect(isVeryLarge({ size: 2 ** 20, files: 300 })).toBe(false);
  });
});

test("paths", () => {
  expect(normalizePath("logs/../app/", "/var/www")).toBe("/var/www/app");
  expect(normalizePath("../../..", "/var")).toBe("/");
  expect(isWithin("/var/www2", "/var/www")).toBe(false);
  expect(isWithin("/var/www/a", "/var/www")).toBe(true);
  expect(isWithin("/var", "/")).toBe(true);
});

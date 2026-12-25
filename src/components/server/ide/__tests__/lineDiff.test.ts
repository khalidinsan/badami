import { expect, it } from "vitest";
import { lineDiff } from "../lineDiff";

const show = (before: string, after: string) =>
  lineDiff(before, after).map((l) => `${{ same: " ", added: "+", removed: "-", gap: "~" }[l.type]}${l.text}`);

it("shows an inserted line without marking what follows as changed", () => {
  expect(show("a\nb\nc\nd\ne", "a\nb\nnew\nc\nd\ne")).toEqual([" a", " b", "+new", " c", " d"]);
});

it("separates distant changes with a gap", () => {
  expect(show("1\n2\n3\n4\n5\n6\n7\n8", "x\n2\n3\n4\n5\n6\n7\ny")).toEqual([
    "-1", "+x", " 2", " 3", "~", " 6", " 7", "-8", "+y",
  ]);
});

it("ignores line ending differences", () => {
  expect(show("a\r\nb", "a\nb")).toEqual([]);
});

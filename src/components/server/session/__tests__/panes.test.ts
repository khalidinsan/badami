import { expect, test } from "vitest";
import { layoutPanes, paneBeside, paneIds, removePane, setRatio, splitPane, type PaneTree } from "../panes";

/** a | b over c */
const tree = (): PaneTree =>
  splitPane(splitPane({ pane: "a" }, "a", "right", "b", "ab"), "b", "down", "c", "bc");

const boxes = (t: PaneTree) =>
  Object.fromEntries(layoutPanes(t).panes.map(({ id, box }) => [id, [box.x, box.y, box.width, box.height]]));

test("splits the pane that was asked for, in half", () => {
  expect(boxes(tree())).toEqual({ a: [0, 0, 0.5, 1], b: [0.5, 0, 0.5, 0.5], c: [0.5, 0.5, 0.5, 0.5] });
  expect(layoutPanes(tree()).dividers.map((d) => [d.id, d.direction, d.box.x, d.box.width])).toEqual([
    ["ab", "right", 0, 1],
    ["bc", "down", 0.5, 0.5],
  ]);
});

test("gives the space of a closed pane to its neighbour", () => {
  expect(boxes(removePane(tree(), "b"))).toEqual({ a: [0, 0, 0.5, 1], c: [0.5, 0, 0.5, 1] });
  expect(boxes(removePane(tree(), "a"))).toEqual({ b: [0, 0, 1, 0.5], c: [0, 0.5, 1, 0.5] });
  expect(removePane({ pane: "a" }, "a")).toEqual({ pane: "a" });
  expect(paneIds(removePane(removePane(tree(), "a"), "c"))).toEqual(["b"]);
});

test("a divider moves only its own panes, and leaves each one room", () => {
  expect(boxes(setRatio(tree(), "bc", 0.8))).toMatchObject({ a: [0, 0, 0.5, 1], b: [0.5, 0, 0.5, 0.8] });
  expect(boxes(setRatio(tree(), "ab", -3)).a[2]).toBe(0.15);
  expect(boxes(setRatio(tree(), "ab", 9)).a[2]).toBe(0.85);
});

test("finds the pane on each side", () => {
  const t = setRatio(tree(), "bc", 0.7);
  expect(paneBeside(t, "a", "right")).toBe("b");
  expect(paneBeside(setRatio(t, "bc", 0.3), "a", "right")).toBe("c");
  expect(paneBeside(t, "c", "left")).toBe("a");
  expect(paneBeside(t, "c", "up")).toBe("b");
  expect(paneBeside(t, "b", "down")).toBe("c");
  expect(paneBeside(t, "a", "left")).toBeUndefined();
  expect(paneBeside(t, "a", "down")).toBeUndefined();
});

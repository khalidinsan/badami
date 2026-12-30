/** How the panes of a terminal tab share its space. Boxes are fractions of the whole, from 0 to 1. */

export const MAX_PANES = 4;
const MIN_RATIO = 0.15;

/** Where the new pane goes */
export type SplitDirection = "right" | "down";
export type Side = "left" | "right" | "up" | "down";

export type PaneTree =
  | { pane: string }
  | {
      /** Id of the divider */
      split: string;
      direction: SplitDirection;
      /** Part of the first one */
      ratio: number;
      first: PaneTree;
      second: PaneTree;
    };

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Divider {
  id: string;
  direction: SplitDirection;
  ratio: number;
  /** What it divides */
  box: Box;
}

const WHOLE: Box = { x: 0, y: 0, width: 1, height: 1 };

export const paneIds = (tree: PaneTree): string[] =>
  "pane" in tree ? [tree.pane] : [...paneIds(tree.first), ...paneIds(tree.second)];

/** Put a new pane beside `target`. */
export function splitPane(
  tree: PaneTree,
  target: string,
  direction: SplitDirection,
  pane: string,
  split: string,
): PaneTree {
  if ("pane" in tree) {
    return tree.pane === target
      ? { split, direction, ratio: 0.5, first: tree, second: { pane } }
      : tree;
  }
  return {
    ...tree,
    first: splitPane(tree.first, target, direction, pane, split),
    second: splitPane(tree.second, target, direction, pane, split),
  };
}

/** Its neighbour takes the space. The last pane can't be removed. */
export function removePane(tree: PaneTree, pane: string): PaneTree {
  if ("pane" in tree) return tree;
  if ("pane" in tree.first && tree.first.pane === pane) return tree.second;
  if ("pane" in tree.second && tree.second.pane === pane) return tree.first;
  return { ...tree, first: removePane(tree.first, pane), second: removePane(tree.second, pane) };
}

export function setRatio(tree: PaneTree, split: string, ratio: number): PaneTree {
  if ("pane" in tree) return tree;
  if (tree.split === split) {
    return { ...tree, ratio: Math.min(1 - MIN_RATIO, Math.max(MIN_RATIO, ratio)) };
  }
  return { ...tree, first: setRatio(tree.first, split, ratio), second: setRatio(tree.second, split, ratio) };
}

export function layoutPanes(
  tree: PaneTree,
  box: Box = WHOLE,
): { panes: { id: string; box: Box }[]; dividers: Divider[] } {
  if ("pane" in tree) return { panes: [{ id: tree.pane, box }], dividers: [] };
  const { split: id, direction, ratio } = tree;
  const [first, second]: Box[] =
    direction === "right"
      ? [
          { ...box, width: box.width * ratio },
          { ...box, x: box.x + box.width * ratio, width: box.width * (1 - ratio) },
        ]
      : [
          { ...box, height: box.height * ratio },
          { ...box, y: box.y + box.height * ratio, height: box.height * (1 - ratio) },
        ];
  const a = layoutPanes(tree.first, first);
  const b = layoutPanes(tree.second, second);
  return {
    panes: [...a.panes, ...b.panes],
    dividers: [{ id, direction, ratio, box }, ...a.dividers, ...b.dividers],
  };
}

/** The pane next to `from` on that side. The one that shares the longest edge wins. */
export function paneBeside(tree: PaneTree, from: string, side: Side): string | undefined {
  const { panes } = layoutPanes(tree);
  const own = panes.find((p) => p.id === from)?.box;
  if (!own) return undefined;
  const touches = (a: number, b: number) => Math.abs(a - b) < 0.001;
  const shared = (a: number, aSize: number, b: number, bSize: number) =>
    Math.min(a + aSize, b + bSize) - Math.max(a, b);
  const edge = (box: Box): number => {
    switch (side) {
      case "left":
        return touches(box.x + box.width, own.x) ? shared(box.y, box.height, own.y, own.height) : 0;
      case "right":
        return touches(own.x + own.width, box.x) ? shared(box.y, box.height, own.y, own.height) : 0;
      case "up":
        return touches(box.y + box.height, own.y) ? shared(box.x, box.width, own.x, own.width) : 0;
      case "down":
        return touches(own.y + own.height, box.y) ? shared(box.x, box.width, own.x, own.width) : 0;
    }
  };
  let best: { id: string; edge: number } | undefined;
  for (const { id, box } of panes) {
    const length = edge(box);
    if (length > 0.001 && length > (best?.edge ?? 0)) best = { id, edge: length };
  }
  return best?.id;
}

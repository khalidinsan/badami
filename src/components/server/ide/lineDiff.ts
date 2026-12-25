export interface DiffLine {
  type: "same" | "added" | "removed" | "gap";
  text: string;
}

const CONTEXT = 2;
/** Above this many comparisons, the changed part is shown as one block. */
const MAX_CELLS = 4_000_000;

/** Changed lines between two texts, with a little context around each change. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split(/\r\n?|\n/);
  const b = after.split(/\r\n?|\n/);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const same = (text: string): DiffLine => ({ type: "same", text });
  const lines = [
    ...a.slice(0, start).map(same),
    ...diffMiddle(a.slice(start, endA), b.slice(start, endB)),
    ...a.slice(endA).map(same),
  ];

  const keep = new Set<number>();
  lines.forEach((line, i) => {
    if (line.type === "same") return;
    for (let j = i - CONTEXT; j <= i + CONTEXT; j++) keep.add(j);
  });
  const result: DiffLine[] = [];
  lines.forEach((line, i) => {
    if (keep.has(i)) result.push(line);
    else if (keep.has(i - 1) && lines.slice(i).some((l) => l.type !== "same")) {
      result.push({ type: "gap", text: "" });
    }
  });
  return result;
}

function diffMiddle(a: string[], b: string[]): DiffLine[] {
  const removed = (text: string): DiffLine => ({ type: "removed", text });
  const added = (text: string): DiffLine => ({ type: "added", text });
  if (a.length * b.length > MAX_CELLS) return [...a.map(removed), ...b.map(added)];

  // Longest common subsequence: common[i][j] is its length for a[i..] and b[j..].
  const width = b.length + 1;
  const common = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i * width + j] =
        a[i] === b[j]
          ? common[(i + 1) * width + j + 1] + 1
          : Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);
    }
  }

  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      lines.push({ type: "same", text: a[i++] });
      j++;
    } else if (
      i < a.length &&
      (j === b.length || common[(i + 1) * width + j] >= common[i * width + j + 1])
    ) {
      lines.push(removed(a[i++]));
    } else {
      lines.push(added(b[j++]));
    }
  }
  return lines;
}

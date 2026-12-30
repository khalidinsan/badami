/** What is selected in a list. By path, so that it survives a refresh. */
export interface Selection {
  paths: ReadonlySet<string>;
  /** Where the keyboard is */
  cursor: string | null;
  /** Where a range starts */
  anchor: string | null;
}

export const NOTHING: Selection = { paths: new Set(), cursor: null, anchor: null };

export const selectOnly = (path: string): Selection => ({
  paths: new Set([path]),
  cursor: path,
  anchor: path,
});

export const selectAll = (sel: Selection, list: string[]): Selection => ({
  ...sel,
  paths: new Set(list),
});

function between(list: string[], a: number, b: number): string[] {
  return list.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/** Click on an entry. `list` holds all paths in the order they are shown. */
export function pick(
  sel: Selection,
  list: string[],
  path: string,
  { toggle = false, range = false },
): Selection {
  const start = range && sel.anchor !== null ? list.indexOf(sel.anchor) : -1;
  if (start !== -1) {
    const picked = between(list, start, list.indexOf(path));
    return { paths: new Set(toggle ? [...sel.paths, ...picked] : picked), cursor: path, anchor: sel.anchor };
  }
  if (!toggle) return selectOnly(path);
  const paths = new Set(sel.paths);
  if (!paths.delete(path)) paths.add(path);
  return { paths, cursor: path, anchor: path };
}

/** Move the keyboard cursor by a number of entries, or to an end of the list. */
export function step(
  sel: Selection,
  list: string[],
  by: number | "first" | "last",
  { extend = false, keep = false },
): Selection {
  if (list.length === 0) return sel;
  const last = list.length - 1;
  const at = sel.cursor === null ? -1 : list.indexOf(sel.cursor);
  const next =
    by === "first" ? 0 : by === "last" ? last : at === -1 ? (by > 0 ? 0 : last) : Math.min(Math.max(at + by, 0), last);
  const path = list[next];
  if (extend) return pick(sel, list, path, { range: true });
  return keep ? { ...sel, cursor: path } : selectOnly(path);
}

/** The next entry whose name starts with what was typed. Repeating one letter goes through them. */
export function findByTyping(names: string[], typed: string, from: number): number {
  const text = typed.toLowerCase();
  const sameLetter = text.length > 1 && [...text].every((c) => c === text[0]);
  const find = (prefix: string, start: number) => {
    for (let i = 0; i < names.length; i++) {
      const at = (start + i) % names.length;
      if (names[at].toLowerCase().startsWith(prefix)) return at;
    }
    return -1;
  };
  const found = find(text, Math.max(from, 0) + (text.length === 1 && from >= 0 ? 1 : 0));
  return found === -1 && sameLetter ? find(text[0], from + 1) : found;
}

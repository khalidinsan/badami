export type ShelfKey = "next" | "previous" | "task" | "project" | "delete";

const KEYS: Record<string, ShelfKey> = {
  arrowdown: "next",
  j: "next",
  arrowup: "previous",
  k: "previous",
  t: "task",
  p: "project",
  backspace: "delete",
  delete: "delete",
};

/** What a key does on the Shelf. `busy` while the user types or something is open over the page. */
export function shelfKey(
  e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "repeat">,
  busy: boolean,
): ShelfKey | null {
  if (busy || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return null;
  const action = KEYS[e.key.toLowerCase()] ?? null;
  // A key that is held down moves on, but must not sort one thing after the other
  if (e.repeat && action !== "next" && action !== "previous") return null;
  return action;
}

/** The one above or below, or the same one at the end of the list */
export function neighbour(ids: string[], id: string | null, step: 1 | -1): string | null {
  const index = id === null ? -1 : ids.indexOf(id);
  if (index === -1) return ids[0] ?? null;
  return ids[Math.max(0, Math.min(index + step, ids.length - 1))];
}

/**
 * What opens once `id` has left: the nearest one below it that is still there, else the
 * nearest above. `before` is the list with `id` in it, `left` what is there now.
 */
export function nextAfter(before: string[], id: string, left: string[]): string | null {
  const there = new Set(left);
  there.delete(id);
  const index = before.indexOf(id);
  return (
    before.slice(index + 1).find((other) => there.has(other)) ??
    before.slice(0, Math.max(index, 0)).reverse().find((other) => there.has(other)) ??
    [...there][0] ??
    null
  );
}

const words = (text: string) => ` ${text.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(" ") ?? ""} `;

/** Projects whose whole name is in the text, the longest name first */
export function projectsInText<T extends { name: string }>(text: string, projects: T[]): T[] {
  const inText = words(text);
  return projects
    .filter((p) => words(p.name).trim() && inText.includes(words(p.name)))
    .sort((a, b) => b.name.length - a.name.length);
}

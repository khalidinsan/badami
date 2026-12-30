import type { FileEntry } from "@/types/server";

export type SortKey = "name" | "permissions" | "size" | "modified";
export interface Sort {
  key: SortKey;
  descending: boolean;
}

const STORAGE_KEY = "badami_files_sort";
const KEYS: SortKey[] = ["name", "permissions", "size", "modified"];
const DEFAULT: Sort = { key: "name", descending: false };

/** Kept on this device only. */
export function loadSort(): Sort {
  try {
    const { key, descending } = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return KEYS.includes(key) ? { key, descending: descending === true } : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

export function saveSort(sort: Sort) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sort));
  } catch {
    // Only the order is lost.
  }
}

/** Click on a column: sort by it, or turn the order around. Sizes and dates start with the largest. */
export const nextSort = (sort: Sort, key: SortKey): Sort =>
  sort.key === key
    ? { key, descending: !sort.descending }
    : { key, descending: key === "size" || key === "modified" };

// "file2" before "file10"
const { compare } = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

const byName = (a: FileEntry, b: FileEntry) => compare(a.name, b.name) || (a.name < b.name ? -1 : 1);

/** Folders first, then by the column. `sizeOf` knows the sizes of folders that were counted. */
export function sortEntries(
  entries: FileEntry[],
  { key, descending }: Sort,
  sizeOf: (entry: FileEntry) => number,
): FileEntry[] {
  const by: Record<SortKey, (a: FileEntry, b: FileEntry) => number> = {
    name: () => 0,
    permissions: (a, b) =>
      (a.mode ?? -1) - (b.mode ?? -1) || compare(a.owner, b.owner) || compare(a.group, b.group),
    size: (a, b) => sizeOf(a) - sizeOf(b),
    modified: (a, b) => a.modified - b.modified,
  };
  const column = by[key];
  const direction = descending ? -1 : 1;
  return [...entries].sort((a, b) => {
    const folders = Number(b.kind === "directory") - Number(a.kind === "directory");
    if (folders) return folders;
    // Comparing names is slow, so only when it's needed
    return column(a, b) * direction || byName(a, b) * (key === "name" ? direction : 1);
  });
}

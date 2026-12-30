import type { FileEntry } from "@/types/server";

const UNITS = ["B", "KB", "MB", "GB", "TB", "PB"];

export function formatSize(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${unit === 0 || value >= 100 ? Math.round(value) : value.toFixed(1)} ${UNITS[unit]}`;
}

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

/** "2 folders, 14 files" */
export function countKinds(entries: FileEntry[]): string {
  const folders = entries.filter((e) => e.kind === "directory").length;
  const files = entries.length - folders;
  return [folders > 0 && plural(folders, "folder"), (files > 0 || folders === 0) && plural(files, "file")]
    .filter(Boolean)
    .join(", ");
}

// Made once: a list makes thousands of these texts.
const formatter = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { hourCycle: "h23", ...options });
const TIME = formatter({ hour: "2-digit", minute: "2-digit" });
const DAY = formatter({ month: "short", day: "2-digit" });
const DAY_AND_YEAR = formatter({ month: "short", day: "2-digit", year: "numeric" });
const FULL = formatter({ dateStyle: "full", timeStyle: "medium" });

/** When an entry changed, in local time. Without a known time, what the server lists. */
export function shortTime({ modified, modified_at }: FileEntry, now = new Date()): string {
  if (!modified) return modified_at;
  const date = new Date(modified * 1000);
  if (date.toDateString() === now.toDateString()) return `Today ${TIME.format(date)}`;
  return date.getFullYear() === now.getFullYear()
    ? `${DAY.format(date)}, ${TIME.format(date)}`
    : DAY_AND_YEAR.format(date);
}

export const fullTime = (seconds: number) => (seconds ? FULL.format(new Date(seconds * 1000)) : "Unknown");

const EXTENSIONS = {
  image: /\.(png|jpe?g|gif|webp|svg|ico|avif|bmp)$/i,
  archive: /\.(tar|tgz|tar\.gz|tar\.bz2|tar\.xz|zip|gz)$/i,
};

export const isImage = (name: string) => EXTENSIONS.image.test(name);
export const isArchive = (name: string) => EXTENSIONS.archive.test(name);
/** "site.tar.gz" without its archive ending */
export const withoutArchiveEnding = (name: string) => name.replace(EXTENSIONS.archive, "") || name;

/** Why a name can't be used. Null when it can. */
export function nameProblem(name: string): string | null {
  if (name.includes("/")) return "A name can't contain a slash.";
  if (name === "." || name === "..") return "Choose another name.";
  return null;
}

const LANGUAGES: Record<string, string> = {
  javascript: "JavaScript",
  typescript: "TypeScript",
  plaintext: "Plain text",
  markdown: "Markdown",
  shell: "Shell",
};

/** The name of a language, from Monaco's id of it */
export const languageName = (id: string) =>
  LANGUAGES[id] ?? (id.length <= 4 ? id.toUpperCase() : id[0].toUpperCase() + id.slice(1));

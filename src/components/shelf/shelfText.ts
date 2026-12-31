import dayjs, { type Dayjs } from "dayjs";
import { formatSize } from "@/components/server/files/format";
import type { ShelfItem } from "@/db/queries/shelf";
import { detectClientPlatform } from "@/lib/platform";
import { isPicture, type StoredFile } from "@/lib/storedFiles";

const platform = detectClientPlatform();
export const SHOW_IN_FOLDER = { macos: "Show in Finder", windows: "Show in Explorer", linux: "Show in folder" }[platform];
export const THIS_COMPUTER = platform === "macos" ? "this Mac" : "this computer";

const daysAgo = (date: Dayjs, now: Dayjs) => now.startOf("day").diff(date.startOf("day"), "day");

/** "14:02" for today and yesterday, then "Mon", then "Dec 3" */
export function rowTime(iso: string, now = dayjs()): string {
  const date = dayjs(iso);
  const days = daysAgo(date, now);
  if (days < 2) return date.format("HH:mm");
  if (days < 7) return date.format("ddd");
  return date.format(date.year() === now.year() ? "MMM D" : "MMM D, YYYY");
}

const SOURCES = { typed: "Typed", pasted: "Pasted", dropped: "Dropped" };

/** "Pasted today at 14:02" */
export function cameFrom({ source, created_at }: Pick<ShelfItem, "source" | "created_at">, now = dayjs()): string {
  const date = dayjs(created_at);
  const days = daysAgo(date, now);
  const day =
    days < 1
      ? "today"
      : days < 2
        ? "yesterday"
        : days < 7
          ? `on ${date.format("dddd")}`
          : `on ${date.format(date.year() === now.year() ? "MMM D" : "MMM D, YYYY")}`;
  return `${SOURCES[source]} ${day} at ${date.format("HH:mm")}`;
}

/** Today, Yesterday, and Earlier, without the empty ones. The order of the items stays. */
export function byDay(items: ShelfItem[], now = dayjs()): { label: string; items: ShelfItem[] }[] {
  const groups = ["Today", "Yesterday", "Earlier"].map((label) => ({ label, items: [] as ShelfItem[] }));
  for (const item of items) groups[Math.max(0, Math.min(daysAgo(dayjs(item.created_at), now), 2))].items.push(item);
  return groups.filter((group) => group.items.length > 0);
}

/** "PDF", from the name or else the type. "File" when neither says it. */
export function fileKind({ name, type }: Pick<StoredFile, "name" | "type">): string {
  const ending = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? type.split("/")[1]?.split(/[+;]/)[0];
  if (!ending || ending.length > 5) return "File";
  return ending.toLowerCase() === "jpeg" ? "JPG" : ending.toUpperCase();
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** "PDF, 1.2 MB" or "3 files, 4.1 MB". `size` is the width and height of a single picture. */
export function describeFiles(files: StoredFile[], size?: string): string {
  if (files.length === 1) return [fileKind(files[0]), size, formatSize(files[0].size)].filter(Boolean).join(", ");
  return `${count(files.length, files.every(isPicture) ? "picture" : "file")}, ${formatSize(files.reduce((sum, file) => sum + file.size, 0))}`;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "") || url;
  } catch {
    return url;
  }
}

/** The second line in the list: "Screenshot, PNG", "laravel.com, 2 files", "Text" */
export function describeItem({ url, files, content }: ShelfItem): string {
  const parts: string[] = [];
  if (files.length === 1 && isPicture(files[0])) {
    parts.push(/^(screen ?shot|cleanshot)/i.test(files[0].name) ? "Screenshot" : "Picture", fileKind(files[0]));
  } else if (files.length > 0) parts.push(describeFiles(files));
  if (url) parts.unshift(hostOf(url));
  if (parts.length === 0) return "Text";
  return content ? `${parts.join(", ")}, note` : parts.join(", ");
}

/** What goes along when it becomes a task, or null when the title is all there is */
export function goesAlong({ url, files, content }: ShelfItem): string | null {
  const parts = [
    content && "note",
    url && "link",
    files.length === 1 ? (isPicture(files[0]) ? "picture" : "file") : files.length > 1 && count(files.length, "file"),
  ].filter(Boolean) as string[];
  if (parts.length === 0) return null;
  if (parts.length === 1 && files.length > 1) return `${parts[0]} go along`;
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return `The ${list} ${parts.length === 1 ? "goes" : "go"} along`;
}

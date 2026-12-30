import dayjs from "dayjs";

/** When something was last changed, such as "Edited 12 min ago" or "Edited Dec 21". */
export function editedAgo(date: string): string {
  const then = dayjs(date);
  const now = dayjs();
  const minutes = now.diff(then, "minute");
  if (minutes < 1) return "Edited just now";
  if (minutes < 60) return `Edited ${minutes} min ago`;
  if (then.isSame(now, "day")) return `Edited ${now.diff(then, "hour")} h ago`;
  const days = now.startOf("day").diff(then.startOf("day"), "day");
  if (days === 1) return "Edited yesterday";
  if (days < 7) return `Edited ${then.format("dddd")}`;
  return `Edited ${then.format(then.isSame(now, "year") ? "MMM D" : "MMM D, YYYY")}`;
}

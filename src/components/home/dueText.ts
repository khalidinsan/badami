import dayjs from "dayjs";
import type { TaskRow } from "@/types/db";

/** When a task is due, in a few words. Empty for today without a time. */
export function dueText(task: Pick<TaskRow, "due_date" | "due_time">, today: string): string {
  const time = task.due_time?.slice(0, 5) ?? "";
  if (!task.due_date || task.due_date >= today) return time;
  const days = dayjs(today).diff(dayjs(task.due_date), "day");
  return days === 1 ? "Yesterday" : dayjs(task.due_date).format("MMM D");
}

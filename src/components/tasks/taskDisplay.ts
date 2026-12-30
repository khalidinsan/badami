import dayjs from "dayjs";
import { AlertCircle, AlertTriangle, ArrowUp, Flame, Minus, type LucideIcon } from "lucide-react";
import type { TaskRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";

const NEUTRAL_PILL = "bg-track dark:bg-track dark:hover:bg-track";

/** `pill` also names the dark backgrounds, because the select button brings its own. */
export const STATUSES: { value: TaskStatus; label: string; dot: string; pill: string }[] = [
  { value: "todo", label: "To do", dot: "bg-muted-foreground", pill: `${NEUTRAL_PILL} text-ink-2` },
  {
    value: "in_progress",
    label: "Doing",
    dot: "bg-primary",
    pill: "bg-blue-soft text-blue-ink dark:bg-blue-soft dark:hover:bg-blue-soft",
  },
  {
    value: "done",
    label: "Done",
    dot: "bg-success",
    pill: "bg-success-soft text-success-ink dark:bg-success-soft dark:hover:bg-success-soft",
  },
  {
    value: "cancelled",
    label: "Cancelled",
    dot: "bg-muted-foreground/50",
    pill: `${NEUTRAL_PILL} text-muted-foreground`,
  },
];

interface PriorityOption {
  value: string;
  label: string;
  icon: LucideIcon;
  color: string;
}

export const PRIORITIES: PriorityOption[] = [
  { value: "urgent", label: "Urgent", icon: Flame, color: "text-danger" },
  { value: "high", label: "High", icon: ArrowUp, color: "text-almond-ink" },
  { value: "medium", label: "Medium", icon: AlertTriangle, color: "text-warning-ink" },
  { value: "low", label: "Low", icon: AlertCircle, color: "text-blue-ink" },
  { value: "none", label: "None", icon: Minus, color: "text-muted-foreground" },
];

/** The priority to show on a task, or undefined when it has none */
export const shownPriority = (task: TaskRow) =>
  task.priority === "none" ? undefined : PRIORITIES.find((p) => p.value === task.priority);

export const isClosed = (task: Pick<TaskRow, "status">) =>
  task.status === "done" || task.status === "cancelled";

/** "Today", "Tomorrow", "Friday", "Jan 4", or "Jan 4, 2024" */
export function dayLabel(date: string): string {
  const day = dayjs(date).startOf("day");
  const today = dayjs().startOf("day");
  const away = Math.round(day.diff(today, "day", true));
  if (away === 0) return "Today";
  if (away === 1) return "Tomorrow";
  if (away === -1) return "Yesterday";
  if (away > 1 && away < 7) return day.format("dddd");
  return day.format(day.isSame(today, "year") ? "MMM D" : "MMM D, YYYY");
}

/** When the task is due, in words, and how much that matters now */
export function dueInfo(task: TaskRow) {
  if (!task.due_date) return null;
  const today = dayjs().format("YYYY-MM-DD");
  const open = !isClosed(task);
  const state = open && task.due_date < today ? "overdue" : open && task.due_date === today ? "today" : "other";
  const label = [dayLabel(task.due_date), task.due_time].filter(Boolean).join(" ");
  return { label, state } as const;
}

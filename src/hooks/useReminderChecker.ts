import { createElement, useEffect } from "react";
import { Bell } from "lucide-react";
import { toast } from "sonner";
import dayjs from "dayjs";
import * as notificationQueries from "@/db/queries/notifications";
import * as planningQueries from "@/db/queries/planning";
import * as reminderQueries from "@/db/queries/reminders";
import { emitDataChanged } from "@/lib/dataEvents";
import { today } from "@/lib/dateUtils";
import { openTarget } from "@/lib/openTarget";
import { notifyOs } from "@/lib/osNotification";
import { useSettingsStore } from "@/stores/settingsStore";

const CHECK_INTERVAL_MS = 60_000;
/** After a longer break, one summary replaces a pile of alerts. */
const MAX_SEPARATE_ALERTS = 3;

/** Where a notification leads */
export function notificationTarget(type: string, refId?: string | null): string {
  switch (type) {
    case "reminder":
      return refId ? `/tasks?selected=${encodeURIComponent(refId)}` : "/tasks";
    case "overdue":
      return "/tasks?list=overdue";
    case "expiry":
      return "/credentials";
    default:
      return "/planning";
  }
}

/** Tell the user through the OS, or inside the app when that is not allowed. */
async function alertUser(title: string, body: string, target: string) {
  if (await notifyOs(title, body)) return;
  toast.info(title, {
    description: body,
    icon: createElement(Bell),
    action: { label: "Show", onClick: () => openTarget(target) },
  });
}

const day = (date: string) => dayjs(date).format("MMMM D");

/** "Starts at 10:30", "Due today", "Was due on December 28" */
export function describeDue(task: { due_date: string | null; due_time: string | null }): string {
  if (!task.due_date) return "You asked for a reminder";
  if (task.due_date < today()) return `Was due on ${day(task.due_date)}`;
  const time = task.due_time?.slice(0, 5);
  if (task.due_date === today()) return time ? `Starts at ${time}` : "Due today";
  return `Due on ${day(task.due_date)}${time ? ` at ${time}` : ""}`;
}

async function sendDueReminders() {
  const sent: { title: string; body: string; target: string }[] = [];
  for (const reminder of await reminderQueries.getDueReminders()) {
    if (!(await reminderQueries.claimReminder(reminder.id))) continue;
    if (reminder.status === "done" || reminder.status === "cancelled") continue;
    const { title } = reminder;
    const body = describeDue(reminder);
    try {
      await notificationQueries.createNotification({
        type: "reminder",
        title,
        body,
        ref_id: reminder.task_id,
      });
    } catch (err) {
      await reminderQueries.releaseReminder(reminder.id);
      throw err;
    }
    sent.push({ title, body, target: notificationTarget("reminder", reminder.task_id) });
  }
  if (sent.length === 0) return;

  emitDataChanged("notifications");
  if (sent.length > MAX_SEPARATE_ALERTS) {
    await alertUser(`${sent.length} task reminders`, `${sent.slice(0, 3).map((r) => r.title).join(", ")}, and more`, "/tasks");
  } else {
    for (const { title, body, target } of sent) await alertUser(title, body, target);
  }
}

/**
 * Send a notice at most once per local day. The date is kept in the settings,
 * so clearing the notification list doesn't bring the notice back.
 */
export async function notifyOncePerDay(
  type: string,
  title: string,
  body: () => string,
) {
  const { loaded, getSetting, setSetting } = useSettingsStore.getState();
  const key = `last_notified_${type}`;
  if (!loaded || getSetting(key) === today()) return;
  await setSetting(key, today());
  const text = body();
  await notificationQueries.createNotification({ type, title, body: text });
  emitDataChanged("notifications");
  await alertUser(title, text, notificationTarget(type));
}

const tasksLabel = (count: number) => `${count} task${count === 1 ? "" : "s"}`;

async function sendDailyNotices() {
  const result = await planningQueries.getTasksForDateWithOverdue(today());
  const open = result.today.filter((t) => t.status !== "done" && t.status !== "cancelled").length;
  const overdue = result.overdue.length;

  if (open > 0 || overdue > 0) {
    await notifyOncePerDay("daily_summary", "Your day", () =>
      overdue > 0 ? `${tasksLabel(open)} today, ${overdue} overdue` : `${tasksLabel(open)} today`,
    );
  }
  if (overdue > 0) {
    const [first] = result.overdue;
    await notifyOncePerDay(
      "overdue",
      overdue === 1 ? first.title : `${tasksLabel(overdue)} are overdue`,
      () =>
        overdue === 1
          ? describeDue(first)
          : result.overdue.slice(0, 3).map((t) => t.title).join(", ") + (overdue > 3 ? ", and more" : ""),
    );
  }
}

let checking = false;
async function check() {
  if (checking) return;
  checking = true;
  try {
    await sendDueReminders();
    await sendDailyNotices();
  } catch (err) {
    // Not shown: it runs in the background and tries again a minute later.
    console.error("Reminder check failed:", err);
  } finally {
    checking = false;
  }
}

/** Sends reminders and daily notices. Main window only. */
export function useReminderChecker() {
  useEffect(() => {
    void check();
    const interval = setInterval(check, CHECK_INTERVAL_MS);
    return () => clearInterval(interval);
  }, []);
}

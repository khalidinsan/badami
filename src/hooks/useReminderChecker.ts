import { useEffect } from "react";
import { toast } from "sonner";
import * as notificationQueries from "@/db/queries/notifications";
import * as planningQueries from "@/db/queries/planning";
import * as reminderQueries from "@/db/queries/reminders";
import { streamChat } from "@/lib/aiClient";
import { getAiConfig } from "@/lib/aiProviders";
import { emitDataChanged } from "@/lib/dataEvents";
import { today } from "@/lib/dateUtils";
import { notifyOs } from "@/lib/osNotification";
import { useSettingsStore } from "@/stores/settingsStore";

const CHECK_INTERVAL_MS = 60_000;
/** After a longer break, one summary replaces a pile of alerts. */
const MAX_SEPARATE_ALERTS = 3;

/** Tell the user through the OS, or inside the app when that is not allowed. */
async function alertUser(title: string, body: string) {
  if (!(await notifyOs(title, body))) toast.info(title, { description: body, duration: 10_000 });
}

async function sendDueReminders() {
  const sent: string[] = [];
  for (const reminder of await reminderQueries.getDueReminders()) {
    if (!(await reminderQueries.claimReminder(reminder.id))) continue;
    if (reminder.status === "done" || reminder.status === "cancelled") continue;
    try {
      await notificationQueries.createNotification({
        type: "reminder",
        title: "Reminder",
        body: reminder.title,
        ref_id: reminder.task_id,
      });
    } catch (err) {
      await reminderQueries.releaseReminder(reminder.id);
      throw err;
    }
    sent.push(reminder.title);
  }
  if (sent.length === 0) return;

  emitDataChanged("notifications");
  if (sent.length > MAX_SEPARATE_ALERTS) {
    await alertUser(`${sent.length} task reminders`, `${sent.slice(0, 3).join(", ")} and more`);
  } else {
    for (const title of sent) await alertUser("Reminder", title);
  }
}

async function generateNotifText(context: string, fallback: string): Promise<string> {
  try {
    const { defaultModel } = getAiConfig(useSettingsStore.getState().getSetting);
    if (!defaultModel) return fallback;
    const reply = await streamChat({
      model: defaultModel,
      messages: [
        { role: "system", content: "Kamu generate teks notifikasi singkat (1 kalimat, max 60 karakter) untuk productivity app. Gaya bahasa: santai, personal, memotivasi, bahasa Indonesia casual. Boleh pakai 1 emoji di akhir. Langsung jawab teks-nya aja tanpa penjelasan." },
        { role: "user", content: context },
      ],
      maxTokens: 60,
      temperature: 0.9,
    });
    return reply.content?.trim() || fallback;
  } catch {
    return fallback;
  }
}

/**
 * Send a notice at most once per local day. The date is kept in the settings,
 * so clearing the notification list doesn't bring the notice back.
 */
export async function notifyOncePerDay(
  type: string,
  title: string,
  body: () => string | Promise<string>,
) {
  const { loaded, getSetting, setSetting } = useSettingsStore.getState();
  const key = `last_notified_${type}`;
  if (!loaded || getSetting(key) === today()) return;
  await setSetting(key, today());
  const text = await body();
  await notificationQueries.createNotification({ type, title, body: text });
  emitDataChanged("notifications");
  await alertUser(title, text);
}

const tasksLabel = (count: number) => `${count} task${count === 1 ? "" : "s"}`;

async function sendDailyNotices() {
  const result = await planningQueries.getTasksForDateWithOverdue(today());
  const open = result.today.filter((t) => t.status !== "done" && t.status !== "cancelled").length;
  const overdue = result.overdue.length;

  if (open > 0 || overdue > 0) {
    await notifyOncePerDay("daily_summary", "Daily planning", () =>
      generateNotifText(
        `User punya ${open} task hari ini dan ${overdue} task overdue. Buat notif penyemangat pagi.`,
        overdue > 0
          ? `${tasksLabel(open)} today, ${overdue} overdue`
          : `${tasksLabel(open)} today`,
      ),
    );
  }
  if (overdue > 0) {
    await notifyOncePerDay("overdue", "Overdue tasks", () =>
      generateNotifText(
        `User punya ${overdue} task yang sudah lewat deadline. Ingatkan dengan santai tapi tegas.`,
        `${tasksLabel(overdue)} past the due date`,
      ),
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

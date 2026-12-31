import { openSettings, type SettingsSectionId } from "@/components/settings/openSettings";
import * as notificationQueries from "@/db/queries/notifications";
import { APP_SETTINGS, describeAllowed, isAllowed } from "@/lib/appSettings";
import { emitDataChanged } from "@/lib/dataEvents";
import { openTarget } from "@/lib/openTarget";
import { isMacOS } from "@/lib/platform";
import { loadStatistics } from "@/lib/statistics";
import { openTodayWindow } from "@/lib/todayWindow";
import { describeSyncError, refreshSyncInfo, syncNow, useSyncStore } from "@/stores/syncStore";
import { itemUrl, openApproval, openRecord, type OpenableKind } from "./items";
import { SEARCH_KINDS, searchItems, type SearchKind } from "./search";
import { ITEM_KINDS, type ItemKind, type ToolModule, type ToolSpec } from "./types";

const PAGES = [
  "today",
  "home",
  "shelf",
  "planning",
  "projects",
  "tasks",
  "servers",
  "local-dev",
  "credentials",
  "api",
  "database",
  "ai",
  "stats",
  "settings",
  "about",
] as const;

const SECTIONS: Record<SettingsSectionId, string> = {
  appearance: "Appearance",
  pomodoro: "Pomodoro",
  today: "Today Window",
  system: "System",
  updates: "Updates",
  terminal: "SSH Terminal",
  filemanager: "File Manager",
  ai: "AI assistant",
  sync: "Cloud sync",
  vault: "Credential Vault",
  browser: "Browser extension",
  quickaccess: "Quick Access",
  quickadd: "Quick add",
  pem: "PEM Keys",
};

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** A whole number within limits. Rejects instead of guessing. */
function count(value: unknown, name: string, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null) return fallback;
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}.`);
  }
  return value as number;
}

/** Stop waiting when the reply is stopped. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

function syncStatus() {
  const { enabled, read_only, status, interval_minutes, last_synced_at, error } =
    useSyncStore.getState();
  if (!enabled) {
    return { on: false, note: "To turn sync on, the user has to do it in Settings, Cloud sync." };
  }
  const problem = error ? describeSyncError(error) : null;
  return {
    on: true,
    status,
    last_synced_at,
    interval_minutes,
    ...(read_only && { read_only: "Only an old local copy is available, so nothing can be saved." }),
    ...(problem && { problem: `${problem.title}. ${problem.hint}` }),
  };
}

const searchAll: ToolSpec = {
  name: "search_all",
  description:
    "Search all of Badami at once: projects, pages (title and body text), tasks (title and notes), servers (name, host, username), credentials (name and metadata, never secrets), API collections and requests, database connections, saved queries, and local sites. Finds items that contain every word. Use it first when you know a name but not the id. The ids work in the tools of each module.",
  properties: {
    query: { type: "string", description: "One or a few words to find" },
    kinds: {
      type: "array",
      items: { type: "string", enum: SEARCH_KINDS },
      description: "Only these kinds. Default: all.",
    },
    limit: { type: "integer", description: "Results per kind, 1 to 50. Default 5." },
    offset: { type: "integer", description: "Results to skip per kind, to get the next ones" },
  },
  required: ["query"],
  busy: "Searching Badami",
  run: async (args) => {
    const query = args.query.trim();
    if (!query) throw new Error("query is empty.");
    const kinds: SearchKind[] = args.kinds?.length ? args.kinds : SEARCH_KINDS;
    const unknown = kinds.find((kind) => !SEARCH_KINDS.includes(kind));
    if (unknown) throw new Error(`Unknown kind: ${unknown}. Use: ${SEARCH_KINDS.join(", ")}`);
    const limit = count(args.limit, "limit", 5, 1, 50);
    const offset = count(args.offset, "offset", 0, 0, 1_000_000);

    const { results, failed } = await searchItems(query, kinds, limit, offset);
    const failures = Object.entries(failed);
    if (failures.length === kinds.length) {
      throw new Error(`The search didn't work: ${failures[0][1]}`);
    }
    return {
      data: {
        total: Object.values(results).reduce((sum, { total }) => sum + total, 0),
        results: Object.fromEntries(
          Object.entries(results).map(([kind, { total, items }]) => {
            const next = offset + items.length;
            const shown = items.map((item) =>
              ITEM_KINDS.includes(kind as ItemKind)
                ? { ...item, link: itemUrl({ kind: kind as ItemKind, id: item.id }) }
                : item,
            );
            return [
              kind,
              { total, items: shown, ...(items.length > 0 && next < total && { next_offset: next }) },
            ];
          }),
        ),
        ...(failures.length > 0 && { could_not_search: failed }),
      },
    };
  },
};

const openItemTool: ToolSpec = {
  name: "open_item",
  description:
    "Show an item to the user in its own page. This takes the user away from the chat, so use it only when they ask to open or show something. Get the id from search_all or a list tool. Opening a db_connection also connects to it.",
  properties: {
    kind: { type: "string", enum: [...ITEM_KINDS, "api_collection"] },
    id: { type: "string", description: "The id. For a local_site it is the site name." },
  },
  required: ["kind", "id"],
  busy: "Opening the item",
  approval: ({ kind, id }) => openApproval(kind as OpenableKind, id),
  run: async ({ kind, id }) => {
    const title = await openRecord(kind as OpenableKind, id).catch((err) => {
      throw new Error(`${err instanceof Error ? err.message : err} Find valid ids with search_all.`);
    });
    return { data: { opened: title } };
  },
};

const openPageTool: ToolSpec = {
  name: "open_page",
  description:
    "Show a main page of Badami, or a section of Settings. This takes the user away from the chat, so use it only when they ask for it, or when they have to do something there themselves: AI providers and keys, sync setup, the vault, and PEM keys are in Settings.",
  properties: {
    page: {
      type: "string",
      enum: PAGES,
      description: "today is a small separate window with today's tasks and the Pomodoro timer",
    },
    section: {
      type: "string",
      enum: Object.keys(SECTIONS),
      description: "Only with page settings",
    },
  },
  required: ["page"],
  busy: "Opening the page",
  run: async ({ page, section }) => {
    if (section && page !== "settings") throw new Error("section only works with page settings.");
    if (page === "local-dev" && !isMacOS()) throw new Error("Local Dev exists only on macOS.");
    if (page === "today") await openTodayWindow();
    else if (section) openSettings(section as SettingsSectionId);
    else openTarget(`/${page}`);
    return {
      data: { opened: section ? `Settings, ${SECTIONS[section as SettingsSectionId]}` : page },
    };
  },
};

const getSettings: ToolSpec = {
  name: "get_settings",
  description:
    "The ordinary app settings with their values and what each accepts: theme, Pomodoro lengths, Today window, launch at login, tray and Dock, SSH terminal, file manager, and sync interval.",
  properties: {},
  busy: "Reading the settings",
  run: async () => {
    const settings = await Promise.all(
      Object.entries(APP_SETTINGS).map(async ([key, setting]) => {
        const blocked = setting.blocked?.();
        return {
          key,
          label: setting.label,
          value: await Promise.resolve()
            .then(setting.read)
            .catch(() => "unknown"),
          allowed: describeAllowed(setting),
          ...(setting.note && { note: setting.note }),
          ...(blocked && { cannot_change: blocked }),
        };
      }),
    );
    return { data: { settings } };
  },
};

const changeSetting: ToolSpec = {
  name: "change_setting",
  description:
    "Change one app setting. get_settings lists the keys and what they accept. AI providers and keys, sync setup, and the vault can't be changed here: open their Settings section with open_page for the user.",
  properties: {
    key: { type: "string", description: "A key from get_settings, such as app_theme" },
    value: {
      type: "string",
      description: 'The new value as text, such as "dark", "true", or "25"',
    },
  },
  required: ["key", "value"],
  busy: "Changing a setting",
  run: async (args) => {
    const key: string = args.key;
    if (!Object.keys(APP_SETTINGS).includes(key)) {
      throw new Error(
        `${key} can't be changed here. These can: ${Object.keys(APP_SETTINGS).join(", ")}. The user can change others in Settings (open_page).`,
      );
    }
    const setting = APP_SETTINGS[key];
    const value = args.value.trim();
    const blocked = setting.blocked?.();
    if (blocked) throw new Error(blocked);
    if (!isAllowed(setting, value)) {
      throw new Error(`${key} must be ${describeAllowed(setting)}.`);
    }
    const previous = await setting.read();
    if (previous === value) return { data: { unchanged: true, key, value } };
    await setting.write(value);

    const show = (text: string) => (text === "true" ? "on" : text === "false" ? "off" : text);
    return {
      data: { key, value, previous, ...(setting.note && { note: setting.note }) },
      change: {
        summary: `Changed "${setting.label}" from ${show(previous)} to ${show(value)}`,
        undo: async () => {
          if ((await setting.read()) !== value) {
            throw new Error(`"${setting.label}" was changed again since, so this can't be undone.`);
          }
          await setting.write(previous);
        },
      },
    };
  },
};

const getSyncStatus: ToolSpec = {
  name: "get_sync_status",
  description:
    "Whether sync between devices is on, when it last ran, and what is wrong if it failed. Turning sync on or off is only possible for the user: open_page settings, section sync.",
  properties: {},
  busy: "Checking sync",
  run: async () => {
    await refreshSyncInfo();
    return { data: syncStatus() };
  },
};

const syncNowTool: ToolSpec = {
  name: "sync_now",
  description: "Sync with the user's other devices now. Only works when sync is on.",
  properties: {},
  busy: "Syncing",
  approval: () =>
    useSyncStore.getState().enabled
      ? {
          title: "Sync with your other devices now?",
          confirmLabel: "Sync now",
          remember: { key: "sync:now", label: "Allow syncing in this chat" },
        }
      : null,
  run: async (_args, { signal }) => {
    if (!useSyncStore.getState().enabled) {
      throw new Error("Sync is off. The user can turn it on in Settings, Cloud sync (open_page).");
    }
    const worked = await untilAborted(syncNow(), signal);
    if (!worked) {
      const { title, hint } = describeSyncError(useSyncStore.getState().error ?? "Unknown error");
      throw new Error(`${title}. ${hint}`);
    }
    await refreshSyncInfo();
    return { data: syncStatus(), change: { summary: "Synced with your other devices" } };
  },
};

const getStatistics: ToolSpec = {
  name: "get_statistics",
  description:
    "The numbers on the Statistics page: Pomodoro sessions, focus minutes, average length, and day streak of all time, and the sessions, focus minutes, and completed tasks per day of the last 30 days.",
  properties: {},
  busy: "Reading the statistics",
  run: async () => {
    const { overall, days } = await loadStatistics();
    const sum = (key: "sessions" | "minutes" | "tasks") =>
      days.reduce((total, day) => total + day[key], 0);
    return {
      data: {
        all_time: {
          sessions: overall.totalSessions,
          focus_minutes: overall.totalMinutes,
          average_minutes: overall.averageDuration,
          day_streak: overall.streak,
        },
        last_30_days: {
          from: days[0].date,
          to: days[days.length - 1].date,
          sessions: sum("sessions"),
          focus_minutes: sum("minutes"),
          completed_tasks: sum("tasks"),
          days_with_activity: days
            .filter((day) => day.sessions > 0 || day.tasks > 0)
            .map(({ date, sessions, minutes, tasks }) => ({
              date,
              sessions,
              focus_minutes: minutes,
              completed_tasks: tasks,
            })),
        },
      },
    };
  },
};

const listNotifications: ToolSpec = {
  name: "list_notifications",
  description: "Notifications in Badami, such as reminders and expiring credentials. Newest first.",
  properties: {
    unread_only: { type: "boolean" },
    limit: { type: "integer", description: "1 to 100. Default 20." },
    offset: { type: "integer", description: "How many to skip, to get the next ones" },
  },
  busy: "Reading the notifications",
  run: async (args) => {
    const limit = count(args.limit, "limit", 20, 1, 100);
    const offset = count(args.offset, "offset", 0, 0, 1_000_000);
    const unreadOnly = args.unread_only === true;
    const [rows, all, unread] = await Promise.all([
      notificationQueries.getNotifications(limit, { offset, unreadOnly }),
      notificationQueries.countNotifications(),
      notificationQueries.getUnreadCount(),
    ]);
    const total = unreadOnly ? unread : all;
    const next = offset + rows.length;
    return {
      data: {
        total,
        unread,
        notifications: rows.map(({ id, type, title, body, ref_id, read, created_at }) => ({
          id,
          type,
          title,
          body,
          ...(type === "reminder" && ref_id && { task_id: ref_id }),
          read: read === 1,
          created_at,
        })),
        ...(rows.length > 0 && next < total && { next_offset: next }),
      },
    };
  },
};

const markNotificationsRead: ToolSpec = {
  name: "mark_notifications_read",
  description: "Mark notifications as read.",
  properties: {
    ids: {
      type: "array",
      items: { type: "string" },
      description: "Ids from list_notifications. Leave out to mark all of them.",
    },
  },
  busy: "Marking notifications as read",
  run: async (args) => {
    const ids: string[] | undefined = args.ids ?? undefined;
    if (ids) {
      const known = await notificationQueries.findNotificationIds(ids);
      const missing = ids.filter((id) => !known.includes(id));
      if (missing.length > 0) {
        throw new Error(`No notification has the id ${missing.join(", ")}. Use list_notifications.`);
      }
    }
    const changed = await notificationQueries.setNotificationsRead(true, ids);
    if (changed.length === 0) return { data: { marked: 0, note: "They were read already." } };
    emitDataChanged("notifications");
    return {
      data: { marked: changed.length },
      change: {
        summary: `Marked ${plural(changed.length, "notification")} as read`,
        undo: async () => {
          const restored = await notificationQueries.setNotificationsRead(false, changed);
          if (restored.length === 0) throw new Error("These notifications no longer exist.");
          emitDataChanged("notifications");
        },
      },
    };
  },
};

const clearNotifications: ToolSpec = {
  name: "clear_notifications",
  description: "Remove all notifications. The user can undo it.",
  properties: {},
  busy: "Clearing the notifications",
  run: async () => {
    const cleared = await notificationQueries.clearAll();
    if (cleared.length === 0) return { data: { cleared: 0, note: "There were none." } };
    emitDataChanged("notifications");
    return {
      data: { cleared: cleared.length },
      change: {
        summary: `Cleared ${plural(cleared.length, "notification")}`,
        undo: async () => {
          await notificationQueries.restoreNotifications(cleared);
          emitDataChanged("notifications");
        },
      },
    };
  },
};

export const appTools: ToolModule = {
  name: "app",
  description: "Search, opening items, settings, statistics, and notifications",
  tools: [
    searchAll,
    openItemTool,
    openPageTool,
    getSettings,
    changeSetting,
    getSyncStatus,
    syncNowTool,
    getStatistics,
    listNotifications,
    markNotificationsRead,
    clearNotifications,
  ],
};

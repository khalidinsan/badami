import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import { getSetting } from "@/db/queries/settings";
import { isMacOS } from "@/lib/platform";
import { applyTheme } from "@/lib/theme";
import { useSettingsStore } from "@/stores/settingsStore";
import { setSyncInterval, useSyncStore } from "@/stores/syncStore";

/** Apply a theme and save it. Goes back to the old one and rejects when it can't be saved. */
export async function saveTheme(theme: string) {
  const { getSetting, setSetting } = useSettingsStore.getState();
  const previous = getSetting("app_theme", "dark");
  applyTheme(theme);
  try {
    await setSetting("app_theme", theme);
  } catch (err) {
    applyTheme(previous);
    throw err;
  }
}

/** A setting that something other than the user's own hand may change. Values are text. */
export interface AppSetting {
  label: string;
  /** What to know about it, such as when it applies */
  note?: string;
  allowed: { options: readonly string[] } | { min: number; max: number } | { pattern: RegExp };
  read: () => string | Promise<string>;
  write: (value: string) => Promise<unknown>;
  /** Why it can't be changed now, if so */
  blocked?: () => string | null;
}

const ON_OFF = { options: ["true", "false"] } as const;

const stored = (
  key: string,
  label: string,
  defaultValue: string,
  allowed: AppSetting["allowed"],
  more?: Partial<AppSetting>,
): AppSetting => ({
  label,
  allowed,
  // Not from the store: the Today window has its own, and saves to the same table.
  read: async () => (await getSetting(key)) ?? defaultValue,
  write: (value) => useSettingsStore.getState().setSetting(key, value),
  ...more,
});

const macOnly = () => (isMacOS() ? null : "This setting exists only on macOS.");
const needsSync = () => (useSyncStore.getState().enabled ? null : "Sync is off.");
const nextToday = { note: "Applies the next time the Today window opens." };

/**
 * The ordinary settings. Everything else in the settings table is internal or
 * private: AI providers and their keys, the sync setup, and the vault.
 */
export const APP_SETTINGS: Record<string, AppSetting> = {
  app_theme: stored(
    "app_theme",
    "Theme",
    "dark",
    { options: ["light", "dark", "system"] },
    { write: saveTheme },
  ),
  pomodoro_work_min: stored("pomodoro_work_min", "Pomodoro work duration", "25", { min: 1, max: 120 }, {
    note: "Minutes. A running timer keeps its length.",
  }),
  pomodoro_break_min: stored("pomodoro_break_min", "Pomodoro break duration", "5", { min: 1, max: 60 }, {
    note: "Minutes. A running timer keeps its length.",
  }),
  today_window_always_on_top: stored(
    "today_window_always_on_top",
    "Today window always on top",
    "true",
    ON_OFF,
    nextToday,
  ),
  sticky_note_color: stored(
    "sticky_note_color",
    "Today window color",
    "default",
    { options: ["default", "yellow", "green", "pink", "purple", "slate"] },
    nextToday,
  ),
  sticky_font_size: stored(
    "sticky_font_size",
    "Today window text size",
    "md",
    { options: ["sm", "md", "lg"] },
    nextToday,
  ),
  launch_at_login: {
    label: "Launch at login",
    allowed: ON_OFF,
    read: async () => String(await isEnabled()),
    write: (value) => (value === "true" ? enable() : disable()),
  },
  close_to_tray: stored("close_to_tray", "Close to system tray", "true", ON_OFF, {
    note: "Closing the window keeps Badami running. When off, it quits.",
  }),
  show_dock_icon: stored("show_dock_icon", "Show app in Dock", "true", ON_OFF, {
    note: "When off, Badami is opened from the menu bar icon.",
    blocked: macOnly,
  }),
  ssh_terminal_font_size: stored("ssh_terminal_font_size", "Terminal font size", "13", {
    min: 8,
    max: 32,
  }),
  ssh_terminal_font_family: stored(
    "ssh_terminal_font_family",
    "Terminal font family",
    "JetBrains Mono",
    { pattern: /^[\w ,.'"-]{1,100}$/ },
  ),
  ssh_terminal_theme: stored("ssh_terminal_theme", "Terminal theme", "dark", {
    options: ["dark", "light", "monokai", "nord"],
  }),
  ssh_keepalive_interval: stored(
    "ssh_keepalive_interval",
    "SSH keepalive interval",
    "30",
    { min: 5, max: 300 },
    { note: "Seconds." },
  ),
  ssh_auto_reconnect: stored("ssh_auto_reconnect", "SSH auto reconnect", "true", ON_OFF),
  ssh_auto_reconnect_max_attempts: stored(
    "ssh_auto_reconnect_max_attempts",
    "SSH max reconnect attempts",
    "5",
    { min: 1, max: 20 },
  ),
  file_manager_show_hidden: stored(
    "file_manager_show_hidden",
    "Show hidden files in the file manager",
    "false",
    ON_OFF,
  ),
  sync_interval_minutes: {
    label: "Sync interval",
    note: "Minutes. 0 means only when asked.",
    allowed: { options: ["0", "1", "5", "15", "30"] },
    read: () => String(useSyncStore.getState().interval_minutes),
    write: (value) => setSyncInterval(Number(value)),
    blocked: needsSync,
  },
  sync_on_launch: stored("sync_on_launch", "Sync on app launch", "true", ON_OFF, {
    blocked: needsSync,
  }),
  sync_on_close: stored("sync_on_close", "Sync on app close", "true", ON_OFF, {
    blocked: needsSync,
  }),
  sync_show_status: stored("sync_show_status", "Show sync status in sidebar", "true", ON_OFF, {
    blocked: needsSync,
  }),
};

export function describeAllowed({ allowed }: AppSetting): string {
  if ("options" in allowed) return allowed.options.join(", ");
  if ("min" in allowed) return `a whole number from ${allowed.min} to ${allowed.max}`;
  return "a font name";
}

export function isAllowed({ allowed }: AppSetting, value: string): boolean {
  if ("options" in allowed) return allowed.options.includes(value);
  if ("pattern" in allowed) return allowed.pattern.test(value);
  return /^\d{1,6}$/.test(value) && Number(value) >= allowed.min && Number(value) <= allowed.max;
}

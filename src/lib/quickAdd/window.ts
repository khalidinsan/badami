import { invoke } from "@tauri-apps/api/core";

export interface QuickAddStatus {
  enabled: boolean;
  /** Such as "Command+Shift+KeyJ" */
  shortcut: string;
  /** Why the shortcut doesn't work, or null */
  problem: string | null;
}

/** The Quick add window, which is made once and then hidden and shown. */
export const quickAddWindow = {
  /** Make the window and listen to the shortcut. Safe to call again. */
  start: () => invoke<void>("quick_add_start"),
  show: () => invoke<void>("quick_add_show"),
  hide: () => invoke<void>("quick_add_hide"),
  /** While on, it stays open when another window takes the keyboard */
  hold: (on: boolean) => invoke<void>("quick_add_hold", { on }),
  /** The top edge and the middle stay where they are */
  resize: (width: number, height: number) => invoke<void>("quick_add_resize", { width, height }),
  /** The link or text of the last drop, or null. Tauri only tells about files. */
  droppedText: () => invoke<string | null>("quick_add_dropped_text"),
  status: () => invoke<QuickAddStatus>("quick_add_status"),
  setEnabled: (on: boolean) => invoke<QuickAddStatus>("quick_add_set_enabled", { on }),
  setShortcut: (shortcut: string) => invoke<QuickAddStatus>("quick_add_set_shortcut", { shortcut }),
  /** While a new shortcut is recorded */
  pauseShortcut: (paused: boolean) => invoke<void>("quick_add_pause_shortcut", { paused }),
};

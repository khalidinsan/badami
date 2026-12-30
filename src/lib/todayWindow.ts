import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import * as settingsQueries from "@/db/queries/settings";
import { toastError } from "@/lib/errors";
import { useSettingsStore } from "@/stores/settingsStore";

/** Show the Today window, which has today's tasks and the Pomodoro timer. */
export async function openTodayWindow() {
  try {
    const existing = await WebviewWindow.getByLabel("today");
    if (existing) {
      await existing.show();
      await existing.unminimize();
      await existing.setFocus();
      return;
    }

    const { getSetting } = useSettingsStore.getState();
    // Written by the Today window, so this window's settings store doesn't have it.
    const savedGeometry = await settingsQueries.getSetting("today_window_geometry");
    let geometry: { x?: number; y?: number; width?: number; height?: number } = {};
    try {
      geometry = JSON.parse(savedGeometry ?? "{}");
    } catch {
      // Unreadable: open at the default size, in the center.
    }

    const win = new WebviewWindow("today", {
      url: "/today",
      title: "Today — Badami",
      width: geometry.width ?? 300,
      height: geometry.height ?? 480,
      minWidth: 260,
      minHeight: 360,
      x: geometry.x,
      y: geometry.y,
      decorations: false,
      transparent: false,
      alwaysOnTop: getSetting("today_window_always_on_top", "true") === "true",
      resizable: true,
      center: geometry.x === undefined,
    });
    void win.once("tauri://error", (event) =>
      toastError("Couldn't open the Today window", event.payload),
    );
  } catch (err) {
    toastError("Couldn't open the Today window", err);
  }
}

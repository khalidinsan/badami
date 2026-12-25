import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { flushAllAutosaves } from "@/lib/autosave";
import { confirmAction } from "@/lib/confirm";
import { toastError } from "@/lib/errors";
import { useSettingsStore } from "@/stores/settingsStore";

/** The Today window itself: its size and place, staying on top, and closing safely. */
export function useStickyWindow() {
  const [pinned, setPinned] = useState(
    () => useSettingsStore.getState().getSetting("today_window_always_on_top", "true") === "true",
  );
  const togglingRef = useRef(false);

  useEffect(() => {
    const win = getCurrentWindow();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const saveGeometry = async () => {
      timer = undefined;
      try {
        const [position, size, scale] = await Promise.all([
          win.outerPosition(),
          win.outerSize(),
          win.scaleFactor(),
        ]);
        // The window is opened with logical units, but reports physical pixels.
        const { x, y } = position.toLogical(scale);
        const { width, height } = size.toLogical(scale);
        await useSettingsStore
          .getState()
          .setSetting(
            "today_window_geometry",
            JSON.stringify({
              x: Math.round(x),
              y: Math.round(y),
              width: Math.round(width),
              height: Math.round(height),
            }),
          );
      } catch (err) {
        console.error("Couldn't save the window position", err);
      }
    };
    const scheduleSave = () => {
      clearTimeout(timer);
      timer = setTimeout(saveGeometry, 500);
    };

    const unlisteners = [
      win.onMoved(scheduleSave),
      win.onResized(scheduleSave),
      win.onCloseRequested(async (event) => {
        if (timer) {
          clearTimeout(timer);
          await saveGeometry();
        }
        if (await flushAllAutosaves()) return;
        const closeAnyway = await confirmAction({
          title: "Close without saving?",
          description: "Some notes couldn't be saved. They will be lost if you close Today now.",
          confirmLabel: "Close anyway",
          destructive: true,
        });
        if (!closeAnyway) event.preventDefault();
      }),
    ];

    return () => {
      clearTimeout(timer);
      for (const unlisten of unlisteners) unlisten.then((fn) => fn()).catch(() => {});
    };
  }, []);

  const togglePin = async () => {
    if (togglingRef.current) return;
    togglingRef.current = true;
    try {
      await getCurrentWindow().setAlwaysOnTop(!pinned);
      setPinned(!pinned);
    } catch (err) {
      toastError("Couldn't change whether the window stays on top", err);
    } finally {
      togglingRef.current = false;
    }
  };

  return { pinned, togglePin };
}

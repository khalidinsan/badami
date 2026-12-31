import { getCurrentWindow } from "@tauri-apps/api/window";
import { quickAddWindow } from "@/lib/quickAdd/window";

/** Quick add goes away when it loses the keyboard. While it is held, a dialog of the system can take it. */
export function holdWindow(on: boolean): Promise<void> {
  if (getCurrentWindow().label !== "quick-add") return Promise.resolve();
  return quickAddWindow.hold(on).catch((err) => console.error("Couldn't hold the window", err));
}

export async function withSystemDialog<T>(open: () => Promise<T>): Promise<T> {
  await holdWindow(true);
  try {
    return await open();
  } finally {
    void holdWindow(false);
  }
}

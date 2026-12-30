import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit, emitTo, listen } from "@tauri-apps/api/event";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Power } from "lucide-react";
import { flushAllAutosaves } from "@/lib/autosave";
import { confirmAction } from "@/lib/confirm";
import { toastError } from "@/lib/errors";

const FLUSH = "flush-autosaves";
const FLUSHED = "autosaves-flushed";
const SAVE_TIMEOUT_MS = 8_000;

const unsaved = new Map<object, string>();

/**
 * Mention work that is only saved by hand, such as an edited remote file, when
 * the user quits. Pass its name while it has unsaved changes, otherwise null.
 */
export function useUnsavedWork(name: string | null) {
  useEffect(() => {
    if (!name) return;
    const key = {};
    unsaved.set(key, name);
    return () => {
      unsaved.delete(key);
    };
  }, [name]);
}

function withTimeout(saved: Promise<boolean>): Promise<boolean> {
  return Promise.race([
    saved,
    new Promise<boolean>((resolve) => setTimeout(resolve, SAVE_TIMEOUT_MS, false)),
  ]);
}

/** The Today window has its own webview, and so its own pending notes. */
async function flushTodayWindow(): Promise<boolean> {
  if (!(await WebviewWindow.getByLabel("today"))) return true;
  let unlisten = () => {};
  const saved = new Promise<boolean>((resolve, reject) => {
    listen<boolean>(FLUSHED, (event) => resolve(event.payload))
      .then((stop) => {
        unlisten = stop;
        return emit(FLUSH);
      })
      .catch(reject);
  });
  try {
    return await withTimeout(saved);
  } finally {
    unlisten();
  }
}

/** Save everything. When that is not possible, ask whether to go on. */
export async function prepareToQuit(): Promise<boolean> {
  const results = await Promise.all([
    withTimeout(flushAllAutosaves()),
    flushTodayWindow().catch(() => false),
  ]);
  const files = [...new Set(unsaved.values())];
  if (results.every(Boolean) && files.length === 0) return true;

  const win = getCurrentWindow();
  await win
    .show()
    .then(() => win.unminimize())
    .then(() => win.setFocus())
    .catch(() => {});
  const problems = [
    !results.every(Boolean) && "Some recent changes couldn't be saved.",
    files.length > 0 && `Not saved or still running: ${files.join(", ")}.`,
  ].filter(Boolean);
  return confirmAction({
    title: "Quit before everything is finished?",
    description: `${problems.join("\n")}\nThese are lost when you quit now.`,
    icon: Power,
    tone: "amber",
    confirmLabel: "Quit anyway",
    cancelLabel: "Keep Badami open",
    destructive: true,
  });
}

/**
 * Save as soon as the user leaves the window. Quitting from the Dock, logging
 * out, and shutting down end the app without asking it first.
 */
function useFlushOnBlur() {
  useEffect(() => {
    const flush = () => void flushAllAutosaves();
    window.addEventListener("blur", flush);
    return () => window.removeEventListener("blur", flush);
  }, []);
}

/** Main window: save before the app quits or restarts. */
export function useQuitGuard() {
  useFlushOnBlur();
  useEffect(() => {
    let handling = false;
    const unlisten = listen("app-quit-requested", async () => {
      // Tells Rust that this webview is alive, so it doesn't force the quit.
      await invoke("acknowledge_quit").catch(() => {});
      if (handling) {
        getCurrentWindow().setFocus().catch(() => {});
        return;
      }
      handling = true;
      try {
        if (await prepareToQuit()) await invoke("confirm_quit", { restart: false });
      } catch (err) {
        toastError("Couldn't quit Badami", err);
      } finally {
        handling = false;
      }
    });
    return () => {
      unlisten.then((stop) => stop()).catch(() => {});
    };
  }, []);
}

/** Other windows: save when the main window prepares to quit. */
export function useFlushOnQuit() {
  useFlushOnBlur();
  useEffect(() => {
    if (getCurrentWindow().label !== "today") return;
    const unlisten = listen(FLUSH, async () => {
      await emitTo("main", FLUSHED, await flushAllAutosaves());
    });
    return () => {
      unlisten.then((stop) => stop()).catch(() => {});
    };
  }, []);
}

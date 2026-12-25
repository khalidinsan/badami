import { create } from "zustand";

export interface ConfirmOptions {
  title: string;
  description?: string;
  /** Name the action, such as "Delete task". Avoid "OK". */
  confirmLabel: string;
  cancelLabel?: string;
  /** A second way to proceed, such as "Discard" beside "Save" */
  altLabel?: string;
  /** Style the confirm button as dangerous */
  destructive?: boolean;
}

export type ConfirmResult = "confirm" | "alt" | "cancel";

interface PendingConfirm extends ConfirmOptions {
  id: number;
  resolve: (result: ConfirmResult) => void;
}

/** Questions waiting for an answer. `ConfirmHost` shows the first one. */
export const useConfirmStore = create<{ queue: PendingConfirm[] }>(() => ({ queue: [] }));

let nextId = 0;

function ask(options: ConfirmOptions): Promise<ConfirmResult> {
  return new Promise((resolve) => {
    const id = nextId++;
    const entry: PendingConfirm = {
      ...options,
      id,
      resolve: (result) => {
        useConfirmStore.setState((s) => ({ queue: s.queue.filter((q) => q.id !== id) }));
        resolve(result);
      },
    };
    useConfirmStore.setState((s) => ({ queue: [...s.queue, entry] }));
  });
}

/**
 * Ask before an action. Always `await` it.
 *
 * Never use `window.confirm`: Tauri replaces it with a function that returns a
 * promise, so `if (!confirm(...)) return` does not stop anything.
 */
export async function confirmAction(options: Omit<ConfirmOptions, "altLabel">): Promise<boolean> {
  return (await ask(options)) === "confirm";
}

/** Ask what to do with unsaved changes before leaving them. */
export async function askUnsaved(what: string): Promise<"save" | "discard" | "cancel"> {
  const result = await ask({
    title: `Save changes to ${what}?`,
    description: "Your changes will be lost if you don't save them.",
    confirmLabel: "Save",
    altLabel: "Don't save",
  });
  return result === "confirm" ? "save" : result === "alt" ? "discard" : "cancel";
}

/** Ask what to do when a file changed on the server since it was opened. */
export async function askFileConflict(name: string): Promise<"overwrite" | "reload" | "cancel"> {
  const result = await ask({
    title: `${name} changed on the server`,
    description:
      "Overwrite replaces the version on the server with yours. Reload discards your changes and shows the server's version.",
    confirmLabel: "Overwrite",
    altLabel: "Reload",
    destructive: true,
  });
  return result === "confirm" ? "overwrite" : result === "alt" ? "reload" : "cancel";
}

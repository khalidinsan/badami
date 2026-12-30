import type { ComponentType, ReactNode } from "react";
import { FileDiff, Save } from "lucide-react";
import { create } from "zustand";

/** blue: nothing is lost. amber: something running stops. coral: something is gone. */
export type QuestionTone = "blue" | "amber" | "coral";

/** One line of what goes, stays, or is still running */
export interface QuestionFact {
  /** "gone" gets a red cross, "stays" a green check. Or an icon of its own. */
  icon?: "gone" | "stays" | ComponentType<{ className?: string }>;
  text: ReactNode;
}

export interface ConfirmOptions {
  title: string;
  description?: string;
  /** Name the action, such as "Delete task". Avoid "OK". */
  confirmLabel: string;
  /** The safe answer, also for Escape. "Keep it" for a delete, else "Cancel". */
  cancelLabel?: string;
  /** A second way to proceed, such as "Discard" beside "Save". It stands at the left, and cancel goes below. */
  altLabel?: string;
  /** Something is lost: red button, and the focus is on the safe answer */
  destructive?: boolean;
  /** Coral when destructive, else blue */
  tone?: QuestionTone;
  icon?: ComponentType<{ className?: string }>;
  facts?: QuestionFact[];
  /** Below the text: code, a count, a field. `data-autofocus` on a field gives it the focus. */
  body?: ReactNode;
  /**
   * Does the action while the question stays open. It closes when this is done. When it
   * throws, the reason shows in the question with "Try again".
   */
  run?: () => Promise<unknown>;
  /** "Deleting", while `run` works */
  runningLabel?: string;
  /** "Couldn't delete the server", when `run` throws */
  failedTitle?: string;
}

export type ConfirmResult = "confirm" | "alt" | "cancel";

export interface PendingConfirm extends ConfirmOptions {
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
 * Ask before an action. Always `await` it. With `run` it is true when that has worked.
 *
 * Never use `window.confirm`: Tauri replaces it with a function that returns a
 * promise, so `if (!confirm(...)) return` does not stop anything.
 */
export async function confirmAction(options: Omit<ConfirmOptions, "altLabel">): Promise<boolean> {
  return (await ask(options)) === "confirm";
}

/** The same with a third answer. "alt" is `altLabel`. */
export const askQuestion = (options: ConfirmOptions): Promise<ConfirmResult> => ask(options);

/** Ask what to do with unsaved changes before leaving them. */
export async function askUnsaved(what: string): Promise<"save" | "discard" | "cancel"> {
  const result = await ask({
    title: `Save changes to ${what}?`,
    description: "Without saving, your changes are lost.",
    icon: Save,
    confirmLabel: "Save",
    altLabel: "Don't save",
    cancelLabel: "Keep editing",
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
    cancelLabel: "Keep editing",
    icon: FileDiff,
    destructive: true,
  });
  return result === "confirm" ? "overwrite" : result === "alt" ? "reload" : "cancel";
}

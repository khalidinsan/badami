import { cancelAutosave, flushAutosave, hasPendingAutosave } from "@/lib/autosave";

export const titleKey = (id: string) => `shelf:${id}:title`;
export const noteKey = (id: string) => `shelf:${id}:note`;

/** Save what was typed just now, before the item becomes something else. Rejects when that failed. */
export async function saveEdits(id: string): Promise<void> {
  for (const key of [titleKey(id), noteKey(id)]) {
    await flushAutosave(key);
    if (hasPendingAutosave(key)) throw new Error("Your last edit isn't saved yet. Try again.");
  }
}

/** The item is gone, so there is nothing left to save to. */
export function dropEdits(id: string): void {
  cancelAutosave(titleKey(id));
  cancelAutosave(noteKey(id));
}

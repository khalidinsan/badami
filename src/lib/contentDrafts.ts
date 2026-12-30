import { useEffect, useRef } from "react";
import { flushAutosave, hasPendingAutosave, useAutosave } from "@/lib/autosave";
import { toastError } from "@/lib/errors";

export const projectContentKey = (projectId: string) => `project:${projectId}:content`;
export const pageContentKey = (pageId: string) => `page:${pageId}:content`;
export const pageTitleKey = (pageId: string) => `page:${pageId}:title`;

/** Text whose save was started but has not succeeded, by autosave key. */
const drafts = new Map<string, string>();

/**
 * Text that could not be saved yet. Flush the key first, then prefer this over
 * the stored value, or reopening the record would bring back the old text.
 */
export function unsavedDraft(key: string): string | undefined {
  return hasPendingAutosave(key) ? drafts.get(key) : undefined;
}

/** `useAutosave` for text that must stay reachable when saving fails. */
export function useDraftAutosave(
  key: string,
  what: string,
  save: (value: string) => Promise<unknown>,
) {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  return useAutosave<string>(key, async (value) => {
    drafts.set(key, value);
    try {
      await save(value);
    } catch (err) {
      // The editor shows its own status, but it may already be closed.
      if (!mounted.current) {
        toastError(`Couldn't save ${what}`, err, () => void flushAutosave(key));
      }
      throw err;
    }
    drafts.delete(key);
  });
}

const editors = new Map<string, Set<(content: string | null) => void>>();

/** Hear about text that was replaced outside its editor. Returns the unsubscribe function. */
export function onContentReplaced(key: string, show: (content: string | null) => void) {
  const listeners = editors.get(key) ?? new Set();
  editors.set(key, listeners.add(show));
  return () => {
    listeners.delete(show);
  };
}

/**
 * Change saved text that may be open in an editor. What is typed there is
 * saved first and is never lost: `change` runs again on the newer text.
 */
export async function replaceContent(
  {
    key,
    read,
    write,
  }: {
    key: string;
    /** Rejects when the record no longer exists */
    read: () => Promise<string | null>;
    /** Saves `to` only when the stored text still is `from`. False when it is not. */
    write: (from: string | null, to: string | null) => Promise<boolean>;
  },
  change: (content: string | null) => string | null | Promise<string | null>,
): Promise<{ before: string | null; after: string | null }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    await flushAutosave(key);
    const before = await read();
    const after = await change(before);
    if (hasPendingAutosave(key)) continue;
    if (after === before) return { before, after };
    if (!(await write(before, after))) continue;
    if (hasPendingAutosave(key)) {
      // Typed in the meantime, in an editor that has the old text.
      await write(after, before);
      continue;
    }
    // No `await` in between, so nothing can be typed in the old text anymore.
    for (const show of [...(editors.get(key) ?? [])]) show(after);
    return { before, after };
  }
  throw new Error("The text has edits that are not saved yet. Nothing was changed. Try again later.");
}

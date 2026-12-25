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

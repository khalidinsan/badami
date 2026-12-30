import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { cancelAutosave, flushAutosave, hasPendingAutosave } from "@/lib/autosave";
import { onContentReplaced, unsavedDraft, useDraftAutosave } from "@/lib/contentDrafts";
import { useDataChanged, type DataKind } from "@/lib/dataEvents";

type SavedContent<R> =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "error"; error: unknown }
  /** `revision` changes when the content was replaced: use it as the editor's key */
  | { status: "ready"; row: R; content: string | null; revision: number };

/**
 * Loads the document of one record and autosaves its edits. Everything here
 * belongs to that record, so give the component a `key` with the record's id.
 */
export function useSavedContent<R extends { content: string | null }>({
  autosaveKey,
  what,
  kind,
  fetch,
  save,
}: {
  autosaveKey: string;
  /** Names the document in an error, such as `"Notes"` */
  what: string;
  kind: DataKind;
  fetch: () => Promise<R | undefined>;
  save: (content: string) => Promise<unknown>;
}) {
  const [state, setState] = useState<SavedContent<R>>({ status: "loading" });
  const run = useRef(0);
  const revision = useRef(0);
  const saved = useRef<string | null>(null);
  const fetchRef = useRef(fetch);
  fetchRef.current = fetch;

  const autosave = useDraftAutosave(autosaveKey, what, async (content) => {
    await save(content);
    saved.current = content;
  });

  const show = useCallback((row: R, content: string | null) => {
    setState({ status: "ready", row, content, revision: ++revision.current });
  }, []);

  const load = useCallback(async () => {
    const current = ++run.current;
    setState({ status: "loading" });
    try {
      // An earlier visit may still be saving: reading now would return old text.
      await flushAutosave(autosaveKey);
      const row = await fetchRef.current();
      if (current !== run.current) return;
      if (!row) {
        cancelAutosave(autosaveKey);
        setState({ status: "missing" });
        return;
      }
      saved.current = row.content;
      show(row, unsavedDraft(autosaveKey) ?? row.content);
    } catch (error) {
      if (current === run.current) setState({ status: "error", error });
    }
  }, [autosaveKey, show]);

  useEffect(() => {
    void load();
    return () => {
      run.current++;
    };
  }, [load]);

  // Changed in this window, but not in the editor. Shown at once, or the next
  // edit would save the old text over it.
  const showReplaced = useRef<(content: string | null) => void>(() => {});
  showReplaced.current = (content) => {
    if (state.status !== "ready") return void load();
    run.current++;
    saved.current = content;
    flushSync(() => show(state.row, content));
  };
  useEffect(
    () => onContentReplaced(autosaveKey, (content) => showReplaced.current(content)),
    [autosaveKey],
  );

  // Another window or device changed it. Edits made here win.
  useDataChanged([kind], async (change) => {
    if (change.local && change.kind !== "all") return;
    if (state.status === "loading" || hasPendingAutosave(autosaveKey)) return;
    if (state.status !== "ready") return void load();
    const current = ++run.current;
    const before = saved.current;
    try {
      const row = await fetchRef.current();
      if (current !== run.current) return;
      if (saved.current !== before || hasPendingAutosave(autosaveKey)) return;
      if (!row) {
        setState({ status: "missing" });
      } else if (row.content !== before) {
        saved.current = row.content;
        show(row, row.content);
      }
    } catch (err) {
      console.error("Failed to refresh content", err);
    }
  });

  return { state, autosave, reload: load };
}

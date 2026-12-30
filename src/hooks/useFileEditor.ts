import { useCallback, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import type { FileManagerSession } from "@/hooks/useFileManager";
import { askFileConflict, askUnsaved } from "@/lib/confirm";
import { toastError } from "@/lib/errors";
import { useUnsavedWork } from "@/lib/quit";
import { baseName, isFileConflict, isWithin } from "@/lib/remoteFiles";
import { serverErrorText } from "@/lib/serverErrors";

export interface EditorTab {
  /** Stays the same when the file is renamed */
  id: string;
  path: string;
  name: string;
  content: string;
  /** Content on the server when it was last read or saved */
  savedContent: string;
  mtime: number;
  saving: boolean;
  /** Counts how often the content came from the server */
  loaded: number;
}

export const isDirty = (tab: EditorTab) => tab.content !== tab.savedContent;

/** Remote files open in the file manager's editor. */
export function useFileEditor({
  readFile,
  writeFile,
}: Pick<FileManagerSession, "readFile" | "writeFile">) {
  const [tabs, setTabs] = useState<EditorTab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  /** Line to show. A new object for each time. */
  const [target, setTarget] = useState<{ id: string; line: number } | null>(null);
  /** Counts what the user opened, also a file that was open already */
  const [openCount, setOpenCount] = useState(0);
  // Always current, so that async work never saves or drops old text.
  const tabsRef = useRef(tabs);
  const latestOpen = useRef(0);
  const closingRef = useRef(false);
  const runningSaves = useRef(new Map<string, Promise<unknown>>());

  const update = useCallback((next: EditorTab[]) => {
    tabsRef.current = next;
    setTabs(next);
  }, []);
  const patch = useCallback(
    (id: string, change: Partial<EditorTab>) =>
      update(tabsRef.current.map((t) => (t.id === id ? { ...t, ...change } : t))),
    [update],
  );
  const find = (id: string) => tabsRef.current.find((t) => t.id === id);
  const findPath = (path: string) => tabsRef.current.find((t) => t.path === path);

  /** Put the server's version in a tab. */
  const load = useCallback(
    (tab: EditorTab, { content, mtime }: { content: string; mtime: number }) =>
      patch(tab.id, {
        content,
        savedContent: content,
        mtime,
        // The same text stays as it is, with its undo history
        loaded: tab.content === content ? tab.loaded : tab.loaded + 1,
      }),
    [patch],
  );

  /** Open a file, or show it when it is open. Rejects when it can't be read. */
  const open = useCallback(
    async (path: string, line?: number) => {
      const request = ++latestOpen.current;
      const current = findPath(path);
      if (!current || !isDirty(current)) {
        const file = await readFile(path);
        const tab = findPath(path);
        if (!tab) {
          const { content, mtime } = file;
          update([
            ...tabsRef.current,
            { id: uuidv4(), path, name: baseName(path), content, savedContent: content, mtime, saving: false, loaded: 0 },
          ]);
        } else if (!isDirty(tab) && !tab.saving) {
          load(tab, file);
        }
      }
      // Only the file that was clicked last comes to the front
      const opened = findPath(path);
      if (request !== latestOpen.current || !opened) return;
      setActiveId(opened.id);
      setOpenCount((n) => n + 1);
      if (line !== undefined) setTarget({ id: opened.id, line });
    },
    [readFile, load, update],
  );

  const change = useCallback((id: string, content: string) => patch(id, { content }), [patch]);

  /** Save a file. False when it was not saved. */
  const save = useCallback(
    async (id: string, overwrite = false): Promise<boolean> => {
      const tab = find(id);
      if (!tab || tab.saving) return false;
      const { content, name, path } = tab;
      patch(id, { saving: true });
      const write = writeFile(path, content, overwrite ? undefined : tab.mtime);
      runningSaves.current.set(id, write);
      try {
        const { mtime } = await write;
        // Text typed during the save stays unsaved
        patch(id, { savedContent: content, mtime, saving: false });
        return true;
      } catch (err) {
        patch(id, { saving: false });
        if (!isFileConflict(err)) {
          toastError(`Couldn't save ${name}`, serverErrorText(err), () => void save(id));
          return false;
        }
      }
      const answer = await askFileConflict(name);
      if (answer === "overwrite") return save(id, true);
      if (answer === "reload") {
        try {
          const file = await readFile(path);
          const latest = find(id);
          if (latest) load(latest, file);
        } catch (err) {
          toastError(`Couldn't reload ${name}`, serverErrorText(err));
        }
      }
      return false;
    },
    [readFile, writeFile, load, patch],
  );

  const remove = useCallback(
    (ids: string[]) => {
      const index = tabsRef.current.findIndex((t) => ids.includes(t.id));
      if (index === -1) return;
      const rest = tabsRef.current.filter((t) => !ids.includes(t.id));
      update(rest);
      setActiveId((active) =>
        active && rest.some((t) => t.id === active)
          ? active
          : (rest[Math.min(index, rest.length - 1)]?.id ?? null),
      );
    },
    [update],
  );

  /** Close files, asking about unsaved changes. False when the user cancels or a save fails. */
  const close = useCallback(
    async (ids: string[]): Promise<boolean> => {
      if (closingRef.current) return false;
      closingRef.current = true;
      try {
        for (const id of ids) {
          if (find(id)?.saving) await runningSaves.current.get(id)?.catch(() => {});
          const tab = find(id);
          if (!tab || !isDirty(tab)) continue;
          setActiveId(id);
          const answer = await askUnsaved(tab.name);
          if (answer === "cancel") return false;
          if (answer === "save" && !(await save(id))) return false;
        }
        remove(ids);
        return true;
      } finally {
        closingRef.current = false;
      }
    },
    [save, remove],
  );

  /** A file or folder has another path now. Open files in it follow, with their edits. */
  const follow = useCallback(
    (from: string, to: string) => {
      if (!tabsRef.current.some((t) => isWithin(t.path, from))) return;
      update(
        tabsRef.current.map((t) => {
          if (!isWithin(t.path, from)) return t;
          const path = to + t.path.slice(from.length);
          return { ...t, path, name: baseName(path) };
        }),
      );
    },
    [update],
  );

  /** These were deleted on purpose, so there is nothing left to save. */
  const drop = useCallback(
    (paths: string[]) =>
      remove(tabsRef.current.filter((t) => paths.some((p) => isWithin(t.path, p))).map((t) => t.id)),
    [remove],
  );

  const dirtyNames = tabs.filter(isDirty).map((t) => t.name);
  useUnsavedWork(dirtyNames.length > 0 ? dirtyNames.join(", ") : null);

  return { tabs, activeId, target, openCount, open, change, save, close, follow, drop, activate: setActiveId };
}

export type FileEditor = ReturnType<typeof useFileEditor>;

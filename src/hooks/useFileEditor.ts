import { useCallback, useRef, useState } from "react";
import { toast } from "sonner";
import type { FileManagerSession } from "@/hooks/useFileManager";
import { askFileConflict, askUnsaved } from "@/lib/confirm";
import { toastError } from "@/lib/errors";
import { useUnsavedWork } from "@/lib/quit";
import { isFileConflict } from "@/lib/remoteFiles";
import { serverErrorText } from "@/lib/serverErrors";

export interface EditorTab {
  path: string;
  name: string;
  content: string;
  /** Content on the server when it was last read or saved */
  savedContent: string;
  mtime: number;
  saving: boolean;
}

export const isDirty = (tab: EditorTab) => tab.content !== tab.savedContent;

/** Remote files open in the file manager's editor. */
export function useFileEditor({
  readFile,
  writeFile,
}: Pick<FileManagerSession, "readFile" | "writeFile">) {
  const [tabs, setTabs] = useState<EditorTab[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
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
    (path: string, change: Partial<EditorTab>) =>
      update(tabsRef.current.map((t) => (t.path === path ? { ...t, ...change } : t))),
    [update],
  );
  const find = (path: string) => tabsRef.current.find((t) => t.path === path);

  /** Open a file, or show it when it is open. Rejects when it can't be read. */
  const open = useCallback(
    async (path: string) => {
      const request = ++latestOpen.current;
      const current = find(path);
      if (!current || !isDirty(current)) {
        const { content, mtime } = await readFile(path);
        const fresh = { content, savedContent: content, mtime };
        const tab = find(path);
        if (!tab) {
          const name = path.split("/").pop() || path;
          update([...tabsRef.current, { path, name, saving: false, ...fresh }]);
        } else if (!isDirty(tab) && !tab.saving) {
          patch(path, fresh);
        }
      }
      // Only the file that was clicked last comes to the front
      if (request === latestOpen.current) setActivePath(path);
    },
    [readFile, patch, update],
  );

  const change = useCallback((path: string, content: string) => patch(path, { content }), [patch]);

  /** Save a file. False when it was not saved. */
  const save = useCallback(
    async (path: string, overwrite = false): Promise<boolean> => {
      const tab = find(path);
      if (!tab || tab.saving) return false;
      const { content, name } = tab;
      patch(path, { saving: true });
      const write = writeFile(path, content, overwrite ? undefined : tab.mtime);
      runningSaves.current.set(path, write);
      try {
        const { mtime } = await write;
        // Text typed during the save stays unsaved
        patch(path, { savedContent: content, mtime, saving: false });
        toast.success(`Saved ${name}`);
        return true;
      } catch (err) {
        patch(path, { saving: false });
        if (!isFileConflict(err)) {
          toastError(`Couldn't save ${name}`, serverErrorText(err), () => void save(path));
          return false;
        }
      }
      const answer = await askFileConflict(name);
      if (answer === "overwrite") return save(path, true);
      if (answer === "reload") {
        try {
          const file = await readFile(path);
          patch(path, { content: file.content, savedContent: file.content, mtime: file.mtime });
        } catch (err) {
          toastError(`Couldn't reload ${name}`, serverErrorText(err));
        }
      }
      return false;
    },
    [readFile, writeFile, patch],
  );

  /** Close files, asking about unsaved changes. False when the user cancels or a save fails. */
  const close = useCallback(
    async (paths: string[]): Promise<boolean> => {
      if (closingRef.current) return false;
      closingRef.current = true;
      try {
        for (const path of paths) {
          if (find(path)?.saving) await runningSaves.current.get(path)?.catch(() => {});
          const tab = find(path);
          if (!tab || !isDirty(tab)) continue;
          setActivePath(path);
          const answer = await askUnsaved(tab.name);
          if (answer === "cancel") return false;
          if (answer === "save" && !(await save(path))) return false;
        }
        const index = tabsRef.current.findIndex((t) => t.path === paths[0]);
        const rest = tabsRef.current.filter((t) => !paths.includes(t.path));
        update(rest);
        setActivePath((active) =>
          active && rest.some((t) => t.path === active)
            ? active
            : (rest[Math.min(index, rest.length - 1)]?.path ?? null),
        );
        return true;
      } finally {
        closingRef.current = false;
      }
    },
    [save, update],
  );

  const dirtyNames = tabs.filter(isDirty).map((t) => t.name);
  useUnsavedWork(dirtyNames.length > 0 ? dirtyNames.join(", ") : null);

  return { tabs, activePath, open, change, save, close, activate: setActivePath };
}

export type FileEditor = ReturnType<typeof useFileEditor>;

import { useCallback, useEffect, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import { cancelRemoteTask, isSessionLost, isWithin } from "@/lib/remoteFiles";
import { serverErrorText } from "@/lib/serverErrors";
import { isCanceled } from "@/lib/serverTransfers";
import type { FileMeasure } from "@/types/server";

/** Of a folder that was counted. The task id while it still counts, the reason when it failed. */
export type FolderSize = FileMeasure | { taskId: string } | { failed: string };

export const isCounted = (size: FolderSize | undefined): size is FileMeasure =>
  size !== undefined && "size" in size;
export const isCounting = (size: FolderSize | undefined): size is { taskId: string } =>
  size !== undefined && "taskId" in size;

/** Sizes of folders, which are only counted when the user asks. */
export function useFolderSizes(measure: (taskId: string, paths: string[]) => Promise<FileMeasure[]>) {
  const [sizes, setSizes] = useState<ReadonlyMap<string, FolderSize>>(new Map());
  const sizesRef = useRef(sizes);

  const change = useCallback((edit: (sizes: Map<string, FolderSize>) => void) => {
    const next = new Map(sizesRef.current);
    edit(next);
    sizesRef.current = next;
    setSizes(next);
  }, []);

  /** Count folders in one go. A failure stands where the size would be. */
  const count = useCallback(
    async (wanted: string[]) => {
      const paths = wanted.filter((path) => !isCounting(sizesRef.current.get(path)));
      if (paths.length === 0) return;
      const taskId = uuidv4();
      change((s) => paths.forEach((path) => s.set(path, { taskId })));
      let result: FileMeasure[] = [];
      let failed: string | null = null;
      try {
        result = await measure(taskId, paths);
      } catch (err) {
        if (!isCanceled(err) && !isSessionLost(err)) failed = serverErrorText(err);
      }
      change((s) => {
        for (const path of paths) {
          const running = s.get(path);
          // Not when something changed in it meanwhile
          if (!isCounting(running) || running.taskId !== taskId) continue;
          const measured = result.find((m) => m.path === path);
          if (measured) s.set(path, measured);
          else if (failed !== null) s.set(path, { failed });
          else s.delete(path);
        }
      });
    },
    [change, measure],
  );

  const stop = useCallback((path: string) => {
    const size = sizesRef.current.get(path);
    if (isCounting(size)) void cancelRemoteTask(size.taskId).catch(() => {});
  }, []);

  /** Something changed in these folders, so what was counted is no longer true. */
  const forget = useCallback(
    (folders: string[]) => {
      const outdated = [...sizesRef.current.keys()].filter((path) =>
        folders.some((folder) => isWithin(folder, path)),
      );
      if (outdated.length > 0) change((s) => outdated.forEach((path) => s.delete(path)));
    },
    [change],
  );

  /** The user wants to see how it is now. What still counts goes on. */
  const forgetAll = useCallback(
    () => change((s) => [...s].forEach(([path, size]) => !isCounting(size) && s.delete(path))),
    [change],
  );

  useEffect(
    () => () => {
      const running = [...sizesRef.current.values()].flatMap((s) => (isCounting(s) ? s.taskId : []));
      for (const taskId of new Set(running)) void cancelRemoteTask(taskId).catch(() => {});
    },
    [],
  );

  return { sizes, count, stop, forget, forgetAll };
}

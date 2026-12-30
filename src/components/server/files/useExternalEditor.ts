import { createElement, useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Code, FileDiff } from "lucide-react";
import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import type { FileManagerSession } from "@/hooks/useFileManager";
import type { LocalFile } from "@/hooks/useFileTransfers";
import { confirmAction } from "@/lib/confirm";
import { toastError } from "@/lib/errors";
import { openInCodeEditor } from "@/lib/osOpen";
import { baseName, isFileConflict, isWithin } from "@/lib/remoteFiles";
import { serverErrorText } from "@/lib/serverErrors";

/** A remote file open in the user's code editor. Saving it there uploads it. */
interface WatchedFile {
  watchId: string;
  remotePath: string;
  local: LocalFile;
  /** Version on the server that the local copy is based on. Unknown on FTP. */
  mtime?: number;
  uploading: boolean;
  /** Saved again during the upload */
  changedAgain: boolean;
}

/** Editors can write a file in several steps. */
const SETTLE_MS = 800;

export function useExternalEditor(fm: FileManagerSession, serverName: string) {
  const { transferOne } = fm;
  /** By remote path */
  const watchedRef = useRef(new Map<string, WatchedFile>());
  const openingRef = useRef(new Set<string>());
  const timersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  /** Saves waiting to be uploaded, for the question before closing */
  const [waiting, setWaiting] = useState(0);

  const upload = useCallback(
    async (file: WatchedFile, overwrite = false) => {
      if (file.uploading) {
        file.changedAgain = true;
        return;
      }
      file.uploading = true;
      const { name, path } = file.local;
      let conflict = false;
      try {
        do {
          file.changedAgain = false;
          const done = await transferOne(
            {
              direction: "upload",
              localPath: path,
              remotePath: file.remotePath,
              expectedMtime: overwrite ? undefined : file.mtime,
            },
            () => void upload(file),
          );
          if (!done) return;
          overwrite = false;
          file.mtime = done.version?.mtime;
        } while (file.changedAgain);
      } catch (err) {
        // The Island shows any other failure
        conflict = isFileConflict(err);
      } finally {
        file.uploading = false;
      }
      if (!conflict) return;
      const replace = await confirmAction({
        title: `${name} changed on ${serverName}`,
        description:
          "Something else changed it since you opened it. Overwrite it with your version?",
        icon: FileDiff,
        tone: "amber",
        confirmLabel: "Overwrite",
        cancelLabel: "Don't upload",
        destructive: true,
      });
      if (replace) void upload(file, true);
    },
    [transferOne, serverName],
  );

  useEffect(() => {
    const watched = watchedRef.current;
    const timers = timersRef.current;
    const listening = listen<{ watch_id: string }>("file-watch-changed", ({ payload }) => {
      const file = [...watched.values()].find((f) => f.watchId === payload.watch_id);
      if (!file) return;
      clearTimeout(timers.get(file.watchId));
      timers.set(
        file.watchId,
        setTimeout(() => {
          timers.delete(file.watchId);
          setWaiting(timers.size);
          void upload(file);
        }, SETTLE_MS),
      );
      setWaiting(timers.size);
    });
    return () => {
      listening.then((unlisten) => unlisten()).catch(() => {});
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      if (watched.size === 0) return;
      for (const { watchId } of watched.values()) {
        invoke("unwatch_file", { watchId }).catch(() => {});
      }
      const names = [...watched.values()].map((f) => f.local.name).join(", ");
      watched.clear();
      toast.info(`Changes to ${names} are no longer uploaded`, {
        description: `The Files session on ${serverName} was closed`,
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the session ends
  }, []);

  const open = useCallback(
    async (remotePath: string): Promise<void> => {
      if (openingRef.current.has(remotePath)) return;
      openingRef.current.add(remotePath);
      const name = baseName(remotePath);
      try {
        const known = watchedRef.current.get(remotePath);
        if (known) {
          await openInCodeEditor(known.local.path);
          return;
        }
        const path = await invoke<string>("ensure_temp_dir", { filename: name });
        const done = await transferOne(
          { direction: "download", localPath: path, remotePath },
          () => void open(remotePath),
        )
          // The Island shows why
          .catch(() => false as const);
        if (!done) return;
        const watchId = uuidv4();
        // Before the editor opens the file, so that no save is missed
        await invoke("watch_file", { watchId, path });
        watchedRef.current.set(remotePath, {
          watchId,
          remotePath,
          local: { path, name },
          mtime: done.version?.mtime,
          uploading: false,
          changedAgain: false,
        });
        await openInCodeEditor(path);
        toast.info(`Opened ${name} in your code editor`, {
          description: `Each time you save it, it goes to ${serverName}`,
          icon: createElement(Code),
        });
      } catch (err) {
        toastError(`Couldn't open ${name} in a code editor`, serverErrorText(err));
      } finally {
        openingRef.current.delete(remotePath);
      }
    },
    [transferOne, serverName],
  );

  /** A file or folder has another path now, so that is where saves go. */
  const follow = useCallback((from: string, to: string) => {
    for (const [path, file] of [...watchedRef.current]) {
      if (!isWithin(path, from)) continue;
      watchedRef.current.delete(path);
      file.remotePath = to + path.slice(from.length);
      watchedRef.current.set(file.remotePath, file);
    }
  }, []);

  /** These were deleted on purpose, so a save must not bring them back. */
  const drop = useCallback((paths: string[]) => {
    for (const [path, { watchId }] of [...watchedRef.current]) {
      if (!paths.some((p) => isWithin(path, p))) continue;
      watchedRef.current.delete(path);
      invoke("unwatch_file", { watchId }).catch(() => {});
    }
  }, []);

  return { open, follow, drop, waiting };
}

export type ExternalEditor = ReturnType<typeof useExternalEditor>;

import { useEffect, useRef, useState, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { toast } from "sonner";
import type { FileManagerSession } from "@/hooks/useFileManager";
import type { LocalFile } from "@/hooks/useFileTransfers";
import { toastError } from "@/lib/errors";
import { detectClientPlatform } from "@/lib/platform";
import { serverErrorText } from "@/lib/serverErrors";

export interface PendingUpload {
  folder: string;
  files: LocalFile[];
  /** Names that are taken on the server */
  existing: Set<string>;
}

/** Choosing and dropping files, and the question before one is replaced. */
export function useFileUploads(
  fm: FileManagerSession,
  serverName: string,
  dropZone: RefObject<HTMLElement | null>,
  isActive: boolean,
) {
  const [pending, setPending] = useState<PendingUpload | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const connected = fm.status === "connected";

  /** Check the files, then upload them or ask first. */
  const prepare = async (paths: string[], alwaysAsk: boolean) => {
    const folder = fm.browser.path;
    try {
      let files = await invoke<LocalFile[]>("inspect_local_paths", { paths });
      const folders = files.filter((f) => f.is_dir);
      if (folders.length > 0 && fm.protocol === "ftp") {
        toast.error("Folders can't be uploaded over FTP", {
          description: `Skipped ${folders.map((f) => f.name).join(", ")}. Open the folder and choose the files in it.`,
        });
        files = files.filter((f) => !f.is_dir);
      }
      if (files.length === 0) return;
      const taken = await fm.listNames(folder);
      const existing = new Set(files.map((f) => f.name).filter((name) => taken.has(name)));
      if (alwaysAsk || existing.size > 0) setPending({ folder, files, existing });
      else void fm.uploadMany(files, folder, "skip");
    } catch (err) {
      toastError(`Couldn't check the files in ${folder}`, serverErrorText(err));
    }
  };

  const choose = async (directory: boolean) => {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({ multiple: true, directory });
      if (selected) await prepare(Array.isArray(selected) ? selected : [selected], false);
    } catch (err) {
      toastError(directory ? "Couldn't choose a folder" : "Couldn't choose files", err);
    }
  };

  const confirm = (conflict: "replace" | "skip") => {
    if (!pending) return;
    const { files, existing, folder } = pending;
    setPending(null);
    // An existing folder is merged, and the server skips the files in it.
    const wanted = conflict === "skip" ? files.filter((f) => f.is_dir || !existing.has(f.name)) : files;
    void fm.uploadMany(wanted, folder, conflict);
  };

  const handleDrop = (paths: string[]) => {
    if (pending || paths.length === 0) return;
    if (!connected) {
      toast.error(`Not connected to ${serverName}`, {
        description: "Reconnect, then drop the files again.",
      });
      return;
    }
    void prepare(paths, true);
  };
  const handleDropRef = useRef(handleDrop);
  handleDropRef.current = handleDrop;

  // Every session gets these events; only the visible one may react.
  useEffect(() => {
    if (!isActive) return;
    const listening = getCurrentWebview().onDragDropEvent(({ payload }) => {
      const rect = dropZone.current?.getBoundingClientRect();
      if (!rect || payload.type === "leave") {
        setIsDragging(false);
        return;
      }
      // Tauri calls it physical, but only Windows reports physical pixels.
      const scale = detectClientPlatform() === "windows" ? window.devicePixelRatio : 1;
      const x = payload.position.x / scale;
      const y = payload.position.y / scale;
      const inside = x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
      setIsDragging(inside && payload.type !== "drop");
      if (inside && payload.type === "drop") handleDropRef.current(payload.paths);
    });
    return () => {
      setIsDragging(false);
      listening.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [dropZone, isActive]);

  return { pending, cancel: () => setPending(null), confirm, choose, isDragging };
}

export type FileUploads = ReturnType<typeof useFileUploads>;

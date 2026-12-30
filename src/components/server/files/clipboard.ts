import { create } from "zustand";
import type { FileEntry } from "@/types/server";

/** Files waiting to be pasted. All file sessions share it, but only on one server. */
export interface FileClipboard {
  serverId: string;
  mode: "copy" | "cut";
  entries: FileEntry[];
}

export const useFileClipboard = create<{ clipboard: FileClipboard | null }>(() => ({ clipboard: null }));

export const setFileClipboard = (clipboard: FileClipboard | null) =>
  useFileClipboard.setState({ clipboard });

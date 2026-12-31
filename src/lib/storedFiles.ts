import { invoke } from "@tauri-apps/api/core";

/** A file that Badami keeps in its own folder on this computer. It never syncs. */
export interface StoredFile {
  id: string;
  name: string;
  size: number;
  /** Mime type, such as "image/png". Empty when unknown. */
  type: string;
}

export const isPicture = (file: Pick<StoredFile, "type">) => file.type.startsWith("image/");

/** Keep a copy of what was pasted. */
export async function storeBlob(name: string, blob: Blob): Promise<StoredFile> {
  return await invoke<StoredFile>("stored_file_save", new Uint8Array(await blob.arrayBuffer()), {
    headers: { "x-name": encodeURIComponent(name), "x-type": blob.type },
  });
}

/** Keep a copy of a file on this computer. Rejects for a folder. */
export const storePath = (path: string) => invoke<StoredFile>("stored_file_import", { path });

/** The bytes. Rejects with "FILE_MISSING" when it was added on another computer. */
export async function readStoredFile(file: Pick<StoredFile, "id" | "type">): Promise<Blob> {
  return new Blob([await invoke<ArrayBuffer>("stored_file_read", { id: file.id })], { type: file.type });
}

/** Where it is on this computer, or null when it is not here */
export const storedFilePath = (id: string) => invoke<string | null>("stored_file_path", { id });

/** Show it in Finder or its counterpart */
export const revealStoredFile = (id: string) => invoke<void>("stored_file_reveal", { id });

/** Gone for good. Ids that are not here are skipped. */
export const deleteStoredFiles = (ids: string[]) => invoke<void>("stored_files_delete", { ids });

export const storedFilesUsage = () => invoke<{ count: number; bytes: number }>("stored_files_usage");

// ── In notes ────────────────────────────────────────────────────────
// An image block points to the file instead of holding it, so notes stay small and sync fast.

const SCHEME = "badami-file:";

export const storedFileUrl = (file: Pick<StoredFile, "id" | "type">) =>
  `${SCHEME}${file.id}?type=${encodeURIComponent(file.type)}`;

/** The file of such an address, or null for any other address */
export function parseStoredFileUrl(url: string): Pick<StoredFile, "id" | "type"> | null {
  if (!url.startsWith(SCHEME)) return null;
  const [id, query] = url.slice(SCHEME.length).split("?");
  return { id, type: new URLSearchParams(query).get("type") ?? "" };
}

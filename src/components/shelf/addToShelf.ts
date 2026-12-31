import type { ShelfSource } from "@/db/queries/shelf";
import { toastError } from "@/lib/errors";
import { newDraft, splitPasted } from "@/lib/quickAdd/draft";
import { saveDraft, type Saved } from "@/lib/quickAdd/save";
import { deleteStoredFiles, storeBlob, storePath, type StoredFile } from "@/lib/storedFiles";

/** A file that still has to be copied into Badami's folder */
export interface NewFile {
  name: string;
  keep: () => Promise<StoredFile>;
}

export const fromPath = (path: string): NewFile => ({
  name: path.split(/[\\/]/).pop() || path,
  keep: () => storePath(path),
});

export const fromClipboard = (file: File): NewFile => ({
  name: file.name || "Picture.png",
  keep: () => storeBlob(file.name || "Picture.png", file),
});

/** Keeps a copy of each. One that fails is named in a toast and left out. */
export async function keepFiles(files: NewFile[]): Promise<StoredFile[]> {
  const kept: StoredFile[] = [];
  // One after another: a big one takes a lot of memory
  for (const { name, keep } of files) {
    try {
      kept.push(await keep());
    } catch (err) {
      toastError(`Couldn't add ${name}`, err);
    }
  }
  return kept;
}

function saveToShelf(title: string, note: string | null, files: StoredFile[], source: ShelfSource): Promise<Saved> {
  return saveDraft(
    { ...newDraft(), line: title, note, files, source, destination: "shelf" },
    { title, date: null, time: null, repeat: null, priority: null, projectId: null, destination: "shelf" },
  );
}

/** What came in together stays together, as one thing. Null when none of the files could be kept. */
export async function addFiles(files: NewFile[], source: ShelfSource): Promise<Saved | null> {
  const kept = await keepFiles(files);
  if (kept.length === 0) return null;
  // What browsers call every copied picture
  const first = kept[0].name === "image.png" && source === "pasted" ? "Pasted picture" : kept[0].name;
  try {
    return await saveToShelf(kept.length === 1 ? first : `${first} and ${kept.length - 1} more`, null, kept, source);
  } catch (err) {
    deleteStoredFiles(kept.map((f) => f.id)).catch((e) => console.error("Couldn't delete the copies", e));
    throw err;
  }
}

export function addText(text: string): Promise<Saved> {
  const { title, note } = splitPasted(text);
  return saveToShelf(title, note, [], "pasted");
}

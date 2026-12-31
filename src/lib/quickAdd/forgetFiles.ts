import { sql } from "kysely";
import { db } from "@/db/client";
import { deleteStoredFiles } from "@/lib/storedFiles";
import { DRAFT_KEY } from "./draft";

/** Longer than the answer with Undo can stay, which waits while somebody points at it */
const WAIT_MS = 10 * 60_000;
/** Survives closing the window, and is the same for every window */
const LIST_KEY = "badami_files_to_delete";

interface Waiting {
  id: string;
  /** When it may be deleted */
  at: number;
}

function readList(): Waiting[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(LIST_KEY) ?? "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function writeList(list: Waiting[]) {
  if (list.length) localStorage.setItem(LIST_KEY, JSON.stringify(list));
  else localStorage.removeItem(LIST_KEY);
}

const isDue = ({ at }: Waiting) => at <= Date.now();

/** Delete stored files soon, unless something points to them by then or `keepFiles` is called. */
export function forgetFiles(ids: string[]): void {
  if (ids.length === 0) return;
  const at = Date.now() + WAIT_MS;
  writeList([...readList().filter((w) => !ids.includes(w.id)), ...ids.map((id) => ({ id, at }))]);
  sweepLater();
}

export function keepFiles(ids: string[]): void {
  if (ids.length > 0) writeList(readList().filter((w) => !ids.includes(w.id)));
}

async function isUsed(id: string): Promise<boolean> {
  if (localStorage.getItem(DRAFT_KEY)?.includes(id)) return true;
  const { rows } = await sql<{ used: number }>`
    SELECT
      EXISTS (SELECT 1 FROM shelf_items WHERE instr(files, ${id}) OR instr(content, ${id}))
      OR EXISTS (SELECT 1 FROM tasks WHERE instr(content, ${id}))
      OR EXISTS (SELECT 1 FROM pages WHERE instr(content, ${id}))
      OR EXISTS (SELECT 1 FROM projects WHERE instr(content, ${id})) AS used
  `.execute(db);
  return !!rows[0]?.used;
}

async function sweep() {
  for (const { id } of readList().filter(isDue)) {
    try {
      const used = await isUsed(id);
      // Undone while it was looked up
      if (!readList().some((w) => w.id === id && isDue(w))) continue;
      if (!used) await deleteStoredFiles([id]);
      keepFiles([id]);
    } catch (err) {
      // Stays on the list for the next time
      console.error("Couldn't delete a stored file", err);
    }
  }
}

const sweepLater = () => void setTimeout(() => void sweep(), WAIT_MS + 50);

// What the last session did not get to. Later, because the database is not open yet.
if (readList().length > 0) sweepLater();

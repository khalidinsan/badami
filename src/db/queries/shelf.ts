import { v4 as uuidv4 } from "uuid";
import { db } from "@/db/client";
import { now } from "@/lib/dateUtils";
import type { StoredFile } from "@/lib/storedFiles";
import type { ShelfItemRow } from "@/types/db";

export type ShelfSource = "typed" | "pasted" | "dropped";

export interface ShelfItem extends Omit<ShelfItemRow, "files" | "source"> {
  files: StoredFile[];
  source: ShelfSource;
}

const toItem = ({ files, source, ...row }: ShelfItemRow): ShelfItem => ({
  ...row,
  files: JSON.parse(files) as StoredFile[],
  source: source as ShelfSource,
});

/** Newest first */
export async function getShelfItems(): Promise<ShelfItem[]> {
  const rows = await db.selectFrom("shelf_items").selectAll().orderBy("created_at", "desc").execute();
  return rows.map(toItem);
}

export async function countShelfItems(): Promise<number> {
  const row = await db
    .selectFrom("shelf_items")
    .select(db.fn.countAll<number>().as("count"))
    .executeTakeFirst();
  return Number(row?.count ?? 0);
}

export async function createShelfItem(data: {
  title: string;
  content?: string | null;
  url?: string | null;
  files?: StoredFile[];
  source?: ShelfSource;
}): Promise<ShelfItem> {
  const timestamp = now();
  const row: ShelfItemRow = {
    id: uuidv4(),
    title: data.title,
    content: data.content ?? null,
    url: data.url ?? null,
    files: JSON.stringify(data.files ?? []),
    source: data.source ?? "typed",
    created_at: timestamp,
    updated_at: timestamp,
  };
  await db.insertInto("shelf_items").values(row).execute();
  return toItem(row);
}

/** Rejects when it is no longer on the Shelf. */
export async function updateShelfItem(
  id: string,
  { files, ...data }: { title?: string; content?: string | null; url?: string | null; files?: StoredFile[] },
): Promise<void> {
  const result = await db
    .updateTable("shelf_items")
    .set({ ...data, ...(files && { files: JSON.stringify(files) }), updated_at: now() })
    .where("id", "=", id)
    .executeTakeFirst();
  if (!result.numUpdatedRows) throw new Error("This is no longer on the Shelf.");
}

export async function deleteShelfItem(id: string): Promise<void> {
  await db.deleteFrom("shelf_items").where("id", "=", id).execute();
}

/** Put back a removed item exactly as it was. */
export async function restoreShelfItem({ files, ...item }: ShelfItem): Promise<void> {
  await db
    .insertInto("shelf_items")
    .values({ ...item, files: JSON.stringify(files) })
    .execute();
}

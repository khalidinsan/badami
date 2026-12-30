import { sql } from "kysely";
import { db } from "@/db/client";
import { v4 as uuidv4 } from "uuid";
import { now } from "@/lib/dateUtils";
import type { PageRow } from "@/types/db";

/** A page without its content, which can hold megabytes of pasted images. */
export type PageListItem = Pick<PageRow, "id" | "title" | "category">;

export async function getPagesByProject(
  projectId: string,
): Promise<PageListItem[]> {
  return await db
    .selectFrom("pages")
    .select(["id", "title", "category"])
    .where("project_id", "=", projectId)
    .orderBy("sort_order", "asc")
    .orderBy("created_at", "asc")
    .execute();
}

/** One part of the pages of a project, or of all projects, and how many there are. */
export async function searchPages({
  projectId,
  search,
  limit,
  offset,
}: {
  projectId?: string;
  search?: string;
  limit: number;
  offset: number;
}) {
  let query = db.selectFrom("pages").innerJoin("projects", "projects.id", "pages.project_id");
  if (projectId) query = query.where("pages.project_id", "=", projectId);
  if (search) {
    const pattern = `%${search.replace(/[\\%_]/g, "\\$&")}%`;
    query = query.where(sql<boolean>`pages.title LIKE ${pattern} ESCAPE '\\'`);
  }
  const [pages, count] = await Promise.all([
    query
      .select([
        "pages.id",
        "pages.title",
        "pages.category",
        "pages.updated_at",
        "pages.project_id",
        "projects.name as project",
      ])
      .orderBy("projects.sort_order", "asc")
      .orderBy("projects.id", "asc")
      .orderBy("pages.sort_order", "asc")
      .orderBy("pages.created_at", "asc")
      .limit(limit)
      .offset(offset)
      .execute(),
    query.select(db.fn.countAll<number>().as("total")).executeTakeFirst(),
  ]);
  return { pages, total: Number(count?.total ?? 0) };
}

export async function getPageById(
  id: string,
): Promise<PageRow | undefined> {
  return await db
    .selectFrom("pages")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
}

/** The place after the last page of a project */
export async function nextSortOrder(projectId: string): Promise<number> {
  const maxOrder = await db
    .selectFrom("pages")
    .select(db.fn.max("sort_order").as("max_order"))
    .where("project_id", "=", projectId)
    .executeTakeFirst();
  return ((maxOrder?.max_order as number) ?? -1) + 1;
}

export async function createPage(data: {
  project_id: string;
  title: string;
  category?: string | null;
  content?: string | null;
}): Promise<PageRow> {
  const id = uuidv4();
  const timestamp = now();

  const sortOrder = await nextSortOrder(data.project_id);

  await db
    .insertInto("pages")
    .values({
      id,
      project_id: data.project_id,
      title: data.title,
      category: data.category ?? "notes",
      content: data.content ?? null,
      sort_order: sortOrder,
      created_at: timestamp,
      updated_at: timestamp,
    })
    .execute();

  return (await getPageById(id))!;
}

/** Rejects when the page no longer exists. */
export async function updatePage(
  id: string,
  data: {
    project_id?: string;
    title?: string;
    content?: string | null;
    category?: string | null;
    sort_order?: number;
  },
): Promise<void> {
  const result = await db
    .updateTable("pages")
    .set({
      ...data,
      updated_at: now(),
    })
    .where("id", "=", id)
    .executeTakeFirst();
  if (!result.numUpdatedRows) throw new Error("This page no longer exists.");
}

/** Save the text, unless it is no longer `from`. False when it was not saved. */
export async function replacePageContent(
  id: string,
  from: string | null,
  to: string | null,
): Promise<boolean> {
  const result = await db
    .updateTable("pages")
    .set({ content: to, updated_at: now() })
    .where("id", "=", id)
    .where("content", "is", from)
    .executeTakeFirst();
  return result.numUpdatedRows > 0n;
}

export async function deletePage(id: string): Promise<void> {
  await db.deleteFrom("pages").where("id", "=", id).execute();
}

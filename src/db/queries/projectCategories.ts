import { db } from "@/db/client";
import type { ProjectCategoryRow } from "@/types/db";

export async function getProjectCategories(): Promise<ProjectCategoryRow[]> {
  return await db
    .selectFrom("project_categories")
    .selectAll()
    .orderBy("sort_order", "asc")
    .orderBy("name", "asc")
    .execute();
}

export async function createProjectCategory(data: {
  id: string;
  name: string;
}): Promise<ProjectCategoryRow> {
  const maxOrder = await db
    .selectFrom("project_categories")
    .select(db.fn.max("sort_order").as("max_order"))
    .executeTakeFirst();

  const sortOrder = ((maxOrder?.max_order as number) ?? -1) + 1;

  await db
    .insertInto("project_categories")
    .values({ id: data.id, name: data.name, sort_order: sortOrder })
    .execute();

  return (await db
    .selectFrom("project_categories")
    .selectAll()
    .where("id", "=", data.id)
    .executeTakeFirst())!;
}

export async function renameProjectCategory(id: string, name: string): Promise<void> {
  const result = await db
    .updateTable("project_categories")
    .set({ name })
    .where("id", "=", id)
    .executeTakeFirst();
  if (!result.numUpdatedRows) throw new Error("This category no longer exists.");
}

export async function deleteProjectCategory(id: string): Promise<void> {
  await db.deleteFrom("project_categories").where("id", "=", id).execute();
  await db
    .updateTable("projects")
    .set({ category: null })
    .where("category", "=", id)
    .execute();
}

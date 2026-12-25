import { db } from "@/db/client";
import { v4 as uuidv4 } from "uuid";
import { now } from "@/lib/dateUtils";
import type { ProjectRow } from "@/types/db";

export async function getProjects(
  status?: string,
): Promise<ProjectRow[]> {
  let query = db
    .selectFrom("projects")
    .selectAll()
    .orderBy("sort_order", "asc")
    .orderBy("created_at", "desc");

  if (status) {
    query = query.where("status", "=", status);
  }

  return await query.execute();
}

export async function getProjectById(
  id: string,
): Promise<ProjectRow | undefined> {
  return await db
    .selectFrom("projects")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
}

export async function createProject(data: {
  name: string;
  description?: string | null;
  content?: string | null;
  icon?: string | null;
  color?: string | null;
  category?: string | null;
}): Promise<ProjectRow> {
  const id = uuidv4();
  const timestamp = now();

  const maxOrder = await db
    .selectFrom("projects")
    .select(db.fn.max("sort_order").as("max_order"))
    .executeTakeFirst();

  const sortOrder = ((maxOrder?.max_order as number) ?? -1) + 1;

  await db
    .insertInto("projects")
    .values({
      id,
      name: data.name,
      description: data.description ?? null,
      content: data.content ?? null,
      icon: data.icon ?? null,
      color: data.color ?? null,
      category: data.category ?? null,
      status: "active",
      sort_order: sortOrder,
      created_at: timestamp,
      updated_at: timestamp,
    })
    .execute();

  return (await getProjectById(id))!;
}

/** Rejects when the project no longer exists. */
export async function updateProject(
  id: string,
  data: {
    name?: string;
    description?: string | null;
    content?: string | null;
    icon?: string | null;
    color?: string | null;
    category?: string | null;
    status?: string;
    sort_order?: number;
  },
): Promise<void> {
  const result = await db
    .updateTable("projects")
    .set({
      ...data,
      updated_at: now(),
    })
    .where("id", "=", id)
    .executeTakeFirst();
  if (!result.numUpdatedRows) throw new Error("This project no longer exists.");
}

/** Pages are deleted with the project. Everything else is kept and unlinked. */
export async function deleteProject(id: string): Promise<void> {
  await db.deleteFrom("projects").where("id", "=", id).execute();
}

const LINKED_TABLES = {
  pages: "pages",
  tasks: "tasks",
  servers: "server_credentials",
  credentials: "credentials",
  connections: "db_connections",
  collections: "api_collections",
  sites: "local_dev_sites",
} as const;

export type ProjectUsage = Record<keyof typeof LINKED_TABLES, number>;

/** How many records belong to a project. */
export async function getProjectUsage(id: string): Promise<ProjectUsage> {
  const counts = await Promise.all(
    Object.entries(LINKED_TABLES).map(async ([name, table]) => {
      const row = await db
        .selectFrom(table)
        .select(db.fn.countAll<number>().as("count"))
        .where("project_id", "=", id)
        .executeTakeFirst();
      return [name, Number(row?.count ?? 0)];
    }),
  );
  return Object.fromEntries(counts);
}

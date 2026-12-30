import { db } from "@/db/client";
import { v4 as uuidv4 } from "uuid";
import { now } from "@/lib/dateUtils";
import type {
  DbConnectionRow,
  DbSavedQueryRow,
  DbSavedQueryFolderRow,
  DbQueryHistoryRow,
  DbErLayoutRow,
} from "@/types/db";

// ─── Connections ────────────────────────────────────────────────────

export async function getConnections(): Promise<DbConnectionRow[]> {
  return db
    .selectFrom("db_connections")
    .selectAll()
    .orderBy("sort_order", "asc")
    .orderBy("created_at", "desc")
    .execute();
}

export async function getConnectionById(
  id: string,
): Promise<DbConnectionRow | undefined> {
  return db
    .selectFrom("db_connections")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
}

export async function createConnection(data: {
  name: string;
  engine: string;
  project_id?: string | null;
  host?: string | null;
  port?: number | null;
  database_name?: string | null;
  username?: string | null;
  credential_id?: string | null;
  credential_field?: string | null;
  use_ssh_tunnel?: number;
  ssh_server_id?: string | null;
  ssh_local_port?: number | null;
  use_ssl?: number;
  ssl_mode?: string;
  ssl_ca_path?: string | null;
  ssl_cert_path?: string | null;
  ssl_key_path?: string | null;
  sqlite_file_path?: string | null;
  color?: string;
}): Promise<DbConnectionRow> {
  const id = uuidv4();
  const timestamp = now();

  const maxOrder = await db
    .selectFrom("db_connections")
    .select(db.fn.max("sort_order").as("max_order"))
    .executeTakeFirst();

  const sortOrder = ((maxOrder?.max_order as number) ?? -1) + 1;

  await db
    .insertInto("db_connections")
    .values({
      id,
      name: data.name,
      engine: data.engine,
      project_id: data.project_id ?? null,
      host: data.host ?? null,
      port: data.port ?? null,
      database_name: data.database_name ?? null,
      username: data.username ?? null,
      credential_id: data.credential_id ?? null,
      credential_field: data.credential_field ?? null,
      use_ssh_tunnel: data.use_ssh_tunnel ?? 0,
      ssh_server_id: data.ssh_server_id ?? null,
      ssh_local_port: data.ssh_local_port ?? null,
      use_ssl: data.use_ssl ?? 0,
      ssl_mode: data.ssl_mode ?? "prefer",
      ssl_ca_path: data.ssl_ca_path ?? null,
      ssl_cert_path: data.ssl_cert_path ?? null,
      ssl_key_path: data.ssl_key_path ?? null,
      sqlite_file_path: data.sqlite_file_path ?? null,
      color: data.color ?? "#6b7280",
      sort_order: sortOrder,
      created_at: timestamp,
      updated_at: timestamp,
    })
    .execute();

  return (await getConnectionById(id))!;
}

export async function updateConnection(
  id: string,
  data: Partial<{
    name: string;
    engine: string;
    project_id: string | null;
    host: string | null;
    port: number | null;
    database_name: string | null;
    username: string | null;
    credential_id: string | null;
    credential_field: string | null;
    use_ssh_tunnel: number;
    ssh_server_id: string | null;
    ssh_local_port: number | null;
    use_ssl: number;
    ssl_mode: string;
    ssl_ca_path: string | null;
    ssl_cert_path: string | null;
    ssl_key_path: string | null;
    sqlite_file_path: string | null;
    color: string;
    last_connected_at: string | null;
    sort_order: number;
  }>,
): Promise<DbConnectionRow | undefined> {
  await db
    .updateTable("db_connections")
    .set({ ...data, updated_at: now() })
    .where("id", "=", id)
    .execute();

  return getConnectionById(id);
}

export async function deleteConnection(id: string): Promise<void> {
  await db.deleteFrom("db_connections").where("id", "=", id).execute();
}

export async function touchConnectionConnected(id: string): Promise<void> {
  await db
    .updateTable("db_connections")
    .set({ last_connected_at: now(), updated_at: now() })
    .where("id", "=", id)
    .execute();
}

// ─── Query History ──────────────────────────────────────────────────

export async function getQueryHistory(
  connectionId: string,
  limit = 100,
): Promise<DbQueryHistoryRow[]> {
  return db
    .selectFrom("db_query_history")
    .selectAll()
    .where("connection_id", "=", connectionId)
    .orderBy("executed_at", "desc")
    .limit(limit)
    .execute();
}

/** One page of the history, newest first, and how many entries there are. */
export async function getQueryHistoryPage(
  connectionId: string,
  { limit, offset }: { limit: number; offset: number },
): Promise<{ total: number; rows: DbQueryHistoryRow[] }> {
  const query = db.selectFrom("db_query_history").where("connection_id", "=", connectionId);
  const { count } = await query
    .select(db.fn.countAll<number>().as("count"))
    .executeTakeFirstOrThrow();
  const rows = await query
    .selectAll()
    .orderBy("executed_at", "desc")
    .orderBy("id")
    .limit(limit)
    .offset(offset)
    .execute();
  return { total: Number(count), rows };
}

export async function getQueryHistoryById(id: string): Promise<DbQueryHistoryRow | undefined> {
  return db.selectFrom("db_query_history").selectAll().where("id", "=", id).executeTakeFirst();
}

export async function addQueryHistory(data: {
  connection_id: string | null;
  database_name: string | null;
  sql_content: string;
  status: string;
  error_message?: string | null;
  rows_affected?: number | null;
  duration_ms?: number | null;
}): Promise<void> {
  await db
    .insertInto("db_query_history")
    .values({
      id: uuidv4(),
      connection_id: data.connection_id,
      database_name: data.database_name,
      sql_content: data.sql_content,
      status: data.status,
      error_message: data.error_message ?? null,
      rows_affected: data.rows_affected ?? null,
      duration_ms: data.duration_ms ?? null,
      executed_at: now(),
    })
    .execute();
}

export async function clearQueryHistory(connectionId: string): Promise<void> {
  await db.deleteFrom("db_query_history").where("connection_id", "=", connectionId).execute();
}

// ─── Saved Queries ──────────────────────────────────────────────────

/** Queries of a connection, plus those whose connection was deleted. */
export async function getSavedQueries(connectionId: string): Promise<DbSavedQueryRow[]> {
  return db
    .selectFrom("db_saved_queries")
    .selectAll()
    .where((eb) =>
      eb.or([eb("connection_id", "=", connectionId), eb("connection_id", "is", null)]),
    )
    .orderBy("sort_order", "asc")
    .orderBy("created_at", "asc")
    .execute();
}

export async function getSavedQueryById(id: string): Promise<DbSavedQueryRow | undefined> {
  return db.selectFrom("db_saved_queries").selectAll().where("id", "=", id).executeTakeFirst();
}

export async function countSavedQueries(connectionId: string): Promise<number> {
  const row = await db
    .selectFrom("db_saved_queries")
    .select(db.fn.countAll<number>().as("count"))
    .where("connection_id", "=", connectionId)
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

export async function createSavedQuery(data: {
  connection_id?: string | null;
  folder_id?: string | null;
  name: string;
  description?: string | null;
  sql_content: string;
  tags?: string | null;
}): Promise<DbSavedQueryRow> {
  const id = uuidv4();
  const timestamp = now();

  await db
    .insertInto("db_saved_queries")
    .values({
      id,
      connection_id: data.connection_id ?? null,
      folder_id: data.folder_id ?? null,
      name: data.name,
      description: data.description ?? null,
      sql_content: data.sql_content,
      tags: data.tags ?? null,
      sort_order: 0,
      created_at: timestamp,
      updated_at: timestamp,
    })
    .execute();

  return (await db
    .selectFrom("db_saved_queries")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst())!;
}

export async function updateSavedQuery(
  id: string,
  data: Partial<{
    name: string;
    description: string | null;
    sql_content: string;
    folder_id: string | null;
    tags: string | null;
    sort_order: number;
  }>,
): Promise<DbSavedQueryRow | undefined> {
  await db
    .updateTable("db_saved_queries")
    .set({ ...data, updated_at: now() })
    .where("id", "=", id)
    .execute();

  return db
    .selectFrom("db_saved_queries")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
}

export async function deleteSavedQuery(id: string): Promise<void> {
  await db.deleteFrom("db_saved_queries").where("id", "=", id).execute();
}

// ─── Saved Query Folders ────────────────────────────────────────────

export async function getSavedQueryFolders(): Promise<DbSavedQueryFolderRow[]> {
  return db
    .selectFrom("db_saved_query_folders")
    .selectAll()
    .orderBy("sort_order", "asc")
    .execute();
}

export async function countQueriesInFolder(folderId: string): Promise<number> {
  const row = await db
    .selectFrom("db_saved_queries")
    .select(db.fn.countAll<number>().as("count"))
    .where("folder_id", "=", folderId)
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

export async function createSavedQueryFolder(
  name: string,
): Promise<DbSavedQueryFolderRow> {
  const id = uuidv4();
  await db
    .insertInto("db_saved_query_folders")
    .values({ id, name, sort_order: 0 })
    .execute();

  return (await db
    .selectFrom("db_saved_query_folders")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst())!;
}

export async function renameSavedQueryFolder(id: string, name: string): Promise<void> {
  await db.updateTable("db_saved_query_folders").set({ name }).where("id", "=", id).execute();
}

/** Delete a folder. Its queries stay, outside any folder. */
export async function deleteSavedQueryFolder(id: string): Promise<void> {
  await db
    .updateTable("db_saved_queries")
    .set({ folder_id: null, updated_at: now() })
    .where("folder_id", "=", id)
    .execute();
  await db
    .deleteFrom("db_saved_query_folders")
    .where("id", "=", id)
    .execute();
}

// ─── ER Layouts ─────────────────────────────────────────────────────

export async function getErLayout(
  connectionId: string,
  databaseName: string,
): Promise<DbErLayoutRow | undefined> {
  return db
    .selectFrom("db_er_layouts")
    .selectAll()
    .where("connection_id", "=", connectionId)
    .where("database_name", "=", databaseName)
    .executeTakeFirst();
}

export async function saveErLayout(
  connectionId: string,
  databaseName: string,
  layoutData: string,
): Promise<void> {
  const existing = await getErLayout(connectionId, databaseName);
  if (existing) {
    await db
      .updateTable("db_er_layouts")
      .set({ layout_data: layoutData, updated_at: now() })
      .where("id", "=", existing.id)
      .execute();
  } else {
    await db
      .insertInto("db_er_layouts")
      .values({
        id: uuidv4(),
        connection_id: connectionId,
        database_name: databaseName,
        layout_data: layoutData,
        updated_at: now(),
      })
      .execute();
  }
}

import { sql } from "kysely";
import { db } from "@/db/client";
import { v4 as uuidv4 } from "uuid";
import { now } from "@/lib/dateUtils";
import type {
  ApiCollectionRow,
  ApiFolderRow,
  ApiRequestRow,
  ApiEnvironmentRow,
  ApiEnvVariableRow,
  ApiHistoryRow,
  ApiCollectionVariableRow,
} from "@/types/db";

/** Places a new row after the existing ones of its collection. */
function nextPosition(table: "api_folders" | "api_requests", collectionId: string) {
  return sql<number>`(SELECT COALESCE(MAX(sort_order), 0) + 1 FROM ${sql.table(table)} WHERE collection_id = ${collectionId})`;
}

// ─── Collections ────────────────────────────────────────────────────

export async function getAllCollections(): Promise<ApiCollectionRow[]> {
  return db
    .selectFrom("api_collections")
    .selectAll()
    .orderBy("sort_order", "asc")
    .orderBy("created_at", "desc")
    .execute();
}

export async function getCollectionById(
  id: string,
): Promise<ApiCollectionRow | undefined> {
  return db
    .selectFrom("api_collections")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
}

export async function createCollection(data: {
  project_id?: string | null;
  name: string;
  description?: string | null;
}): Promise<ApiCollectionRow> {
  const id = uuidv4();
  const timestamp = now();
  await db
    .insertInto("api_collections")
    .values({
      id,
      project_id: data.project_id ?? null,
      name: data.name,
      description: data.description ?? null,
      sort_order: 0,
      created_at: timestamp,
      updated_at: timestamp,
    })
    .execute();
  return (await getCollectionById(id))!;
}

export async function updateCollection(
  id: string,
  data: { name?: string; description?: string | null; sort_order?: number; project_id?: string | null },
): Promise<void> {
  await db
    .updateTable("api_collections")
    .set({ ...data, updated_at: now() })
    .where("id", "=", id)
    .execute();
}

/**
 * Mark a collection or environment as changed. Folders and variables have no
 * time of their own, so turning on sync looks at their owner to see which side
 * has the newer ones.
 */
async function touch(table: "api_collections" | "api_environments", id: string): Promise<void> {
  await db.updateTable(table).set({ updated_at: now() }).where("id", "=", id).execute();
}

export async function deleteCollection(id: string): Promise<void> {
  await db.deleteFrom("api_collections").where("id", "=", id).execute();
}

/** A collection with everything in it, ready to insert. Ids are already set. */
export interface CollectionTree {
  collection: Pick<ApiCollectionRow, "id" | "project_id" | "name" | "description">;
  folders: ApiFolderRow[];
  requests: Omit<ApiRequestRow, "created_at" | "updated_at">[];
  environments: Omit<ApiEnvironmentRow, "created_at" | "updated_at">[];
  environmentVariables: ApiEnvVariableRow[];
  collectionVariables: ApiCollectionVariableRow[];
}

/** Rows per statement, well below SQLite's limit of 32766 values */
const INSERT_CHUNK = 500;

function* chunks<T>(rows: T[]) {
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) yield rows.slice(i, i + INSERT_CHUNK);
}

/** Insert a whole collection. When it fails, nothing of it is left behind. */
export async function insertCollectionTree(tree: CollectionTree): Promise<void> {
  const times = { created_at: now(), updated_at: now() };
  await db
    .insertInto("api_collections")
    .values({ ...tree.collection, sort_order: 0, ...times })
    .execute();
  try {
    for (const rows of chunks(tree.folders)) {
      await db.insertInto("api_folders").values(rows).execute();
    }
    for (const rows of chunks(tree.requests)) {
      await db
        .insertInto("api_requests")
        .values(rows.map((r) => ({ ...r, ...times })))
        .execute();
    }
    for (const rows of chunks(tree.environments)) {
      await db
        .insertInto("api_environments")
        .values(rows.map((r) => ({ ...r, ...times })))
        .execute();
    }
    for (const rows of chunks(tree.environmentVariables)) {
      await db.insertInto("api_env_variables").values(rows).execute();
    }
    for (const rows of chunks(tree.collectionVariables)) {
      await db.insertInto("api_collection_variables").values(rows).execute();
    }
  } catch (err) {
    // Deleting the collection deletes its contents too.
    await deleteCollection(tree.collection.id).catch(console.error);
    throw err;
  }
}

/** Copy a collection with its folders, requests, environments, and variables. */
export async function duplicateCollection(id: string): Promise<string> {
  const original = await getCollectionById(id);
  if (!original) throw new Error("The collection no longer exists.");
  const [folders, requests, environments, environmentVariables, collectionVariables] =
    await Promise.all([
      getFoldersByCollection(id),
      getRequestsByCollection(id),
      getEnvironmentsByCollection(id),
      db
        .selectFrom("api_env_variables")
        .selectAll()
        .where("environment_id", "in", (eb) =>
          eb.selectFrom("api_environments").select("id").where("collection_id", "=", id),
        )
        .orderBy(sql`rowid`)
        .execute(),
      getCollectionVariables(id),
    ]);

  const collection_id = uuidv4();
  const newIds = new Map([...folders, ...environments].map((row) => [row.id, uuidv4()]));
  await insertCollectionTree({
    collection: { ...original, id: collection_id, name: `${original.name} (Copy)` },
    folders: folders.map((f) => ({ ...f, id: newIds.get(f.id)!, collection_id })),
    requests: requests.map((r) => ({
      ...r,
      id: uuidv4(),
      collection_id,
      folder_id: (r.folder_id && newIds.get(r.folder_id)) || null,
    })),
    environments: environments.map((e) => ({ ...e, id: newIds.get(e.id)!, collection_id })),
    environmentVariables: environmentVariables.map((v) => ({
      ...v,
      id: uuidv4(),
      environment_id: newIds.get(v.environment_id)!,
    })),
    collectionVariables: collectionVariables.map((v) => ({ ...v, id: uuidv4(), collection_id })),
  });
  return collection_id;
}

// ─── Folders ────────────────────────────────────────────────────────

export async function getAllFolders(): Promise<ApiFolderRow[]> {
  return db
    .selectFrom("api_folders")
    .selectAll()
    .orderBy("sort_order", "asc")
    .orderBy(sql`rowid`)
    .execute();
}

export async function getFoldersByCollection(
  collectionId: string,
): Promise<ApiFolderRow[]> {
  return db
    .selectFrom("api_folders")
    .selectAll()
    .where("collection_id", "=", collectionId)
    .orderBy("sort_order", "asc")
    .execute();
}

export async function getFolderById(
  id: string,
): Promise<ApiFolderRow | undefined> {
  return db
    .selectFrom("api_folders")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
}

export async function createFolder(data: {
  collection_id: string;
  name: string;
}): Promise<ApiFolderRow> {
  const id = uuidv4();
  await touch("api_collections", data.collection_id);
  await db
    .insertInto("api_folders")
    .values({
      id,
      collection_id: data.collection_id,
      name: data.name,
      sort_order: nextPosition("api_folders", data.collection_id),
    })
    .execute();
  return (await getFolderById(id))!;
}

export async function updateFolder(
  id: string,
  data: { name?: string; sort_order?: number },
): Promise<void> {
  const folder = await getFolderById(id);
  if (!folder) return;
  await touch("api_collections", folder.collection_id);
  await db
    .updateTable("api_folders")
    .set(data)
    .where("id", "=", id)
    .execute();
}

export async function deleteFolder(id: string): Promise<void> {
  await db.deleteFrom("api_folders").where("id", "=", id).execute();
}

// ─── Requests ───────────────────────────────────────────────────────

export async function getAllRequests(): Promise<ApiRequestRow[]> {
  return db
    .selectFrom("api_requests")
    .selectAll()
    .orderBy("sort_order", "asc")
    .orderBy(sql`rowid`)
    .execute();
}

export async function getRequestsByCollection(
  collectionId: string,
): Promise<ApiRequestRow[]> {
  return db
    .selectFrom("api_requests")
    .selectAll()
    .where("collection_id", "=", collectionId)
    .orderBy("sort_order", "asc")
    .execute();
}

export async function getRequestById(
  id: string,
): Promise<ApiRequestRow | undefined> {
  return db
    .selectFrom("api_requests")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
}

export async function createRequest(data: {
  collection_id: string;
  folder_id?: string | null;
  name: string;
  method?: string;
  url?: string;
  headers?: string | null;
  params?: string | null;
  body_type?: string;
  body_content?: string | null;
  auth_type?: string;
  auth_config?: string | null;
  description?: string | null;
}): Promise<ApiRequestRow> {
  const id = uuidv4();
  const timestamp = now();
  await db
    .insertInto("api_requests")
    .values({
      id,
      collection_id: data.collection_id,
      folder_id: data.folder_id ?? null,
      name: data.name,
      method: data.method ?? "GET",
      url: data.url ?? "",
      headers: data.headers ?? null,
      params: data.params ?? null,
      body_type: data.body_type ?? "none",
      body_content: data.body_content ?? null,
      auth_type: data.auth_type ?? "none",
      auth_config: data.auth_config ?? null,
      description: data.description ?? null,
      sort_order: nextPosition("api_requests", data.collection_id),
      created_at: timestamp,
      updated_at: timestamp,
    })
    .execute();
  return (await getRequestById(id))!;
}

export type RequestPatch = Partial<
  Omit<ApiRequestRow, "id" | "collection_id" | "sort_order" | "created_at" | "updated_at">
>;

export async function updateRequest(id: string, data: RequestPatch): Promise<void> {
  const result = await db
    .updateTable("api_requests")
    .set({ ...data, updated_at: now() })
    .where("id", "=", id)
    .executeTakeFirst();
  if (!result.numUpdatedRows) throw new Error("This request no longer exists.");
}

export async function deleteRequest(id: string): Promise<void> {
  await db.deleteFrom("api_requests").where("id", "=", id).execute();
}

// ─── Environments ───────────────────────────────────────────────────

export async function getAllEnvironments(): Promise<ApiEnvironmentRow[]> {
  return db
    .selectFrom("api_environments")
    .selectAll()
    .orderBy("sort_order", "asc")
    .orderBy(sql`rowid`)
    .execute();
}

export async function getEnvironmentsByCollection(
  collectionId: string,
): Promise<ApiEnvironmentRow[]> {
  return db
    .selectFrom("api_environments")
    .selectAll()
    .where("collection_id", "=", collectionId)
    .orderBy("sort_order", "asc")
    .execute();
}

export async function getEnvironmentById(
  id: string,
): Promise<ApiEnvironmentRow | undefined> {
  return db
    .selectFrom("api_environments")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
}

export async function createEnvironment(data: {
  collection_id: string;
  name: string;
}): Promise<ApiEnvironmentRow> {
  const id = uuidv4();
  const timestamp = now();
  await db
    .insertInto("api_environments")
    .values({
      id,
      collection_id: data.collection_id,
      name: data.name,
      is_active: 0,
      sort_order: 0,
      created_at: timestamp,
      updated_at: timestamp,
    })
    .execute();
  return (await getEnvironmentById(id))!;
}

export async function updateEnvironment(
  id: string,
  data: { name?: string; is_active?: number; sort_order?: number },
): Promise<void> {
  await db
    .updateTable("api_environments")
    .set({ ...data, updated_at: now() })
    .where("id", "=", id)
    .execute();
}

/** Use one environment of a collection, or none with `null`. */
export async function setActiveEnvironment(
  collectionId: string,
  environmentId: string | null,
): Promise<void> {
  await db
    .updateTable("api_environments")
    .set({
      is_active: sql<number>`CASE WHEN id = ${environmentId} THEN 1 ELSE 0 END`,
      updated_at: now(),
    })
    .where("collection_id", "=", collectionId)
    .execute();
}

export async function deleteEnvironment(id: string): Promise<void> {
  await db.deleteFrom("api_environments").where("id", "=", id).execute();
}

// ─── Variables ──────────────────────────────────────────────────────

/** What an environment variable and a collection variable have in common */
export type ApiVariable = Omit<ApiCollectionVariableRow, "collection_id">;

/** Where variables belong: one environment, or the whole collection */
export interface VariableOwner {
  kind: "environment" | "collection";
  id: string;
}

export async function getEnvVariablesByEnvironment(
  environmentId: string,
): Promise<ApiEnvVariableRow[]> {
  return db
    .selectFrom("api_env_variables")
    .selectAll()
    .where("environment_id", "=", environmentId)
    .orderBy(sql`rowid`)
    .execute();
}

export async function getCollectionVariables(
  collectionId: string,
): Promise<ApiCollectionVariableRow[]> {
  return db
    .selectFrom("api_collection_variables")
    .selectAll()
    .where("collection_id", "=", collectionId)
    .orderBy(sql`rowid`)
    .execute();
}

export async function getVariables(owner: VariableOwner): Promise<ApiVariable[]> {
  return owner.kind === "environment"
    ? getEnvVariablesByEnvironment(owner.id)
    : getCollectionVariables(owner.id);
}

/** Every variable, with the collection it belongs to, and its environment if it has one */
export type OwnedVariable = ApiVariable & {
  collection_id: string;
  environment_id: string | null;
};

export async function getAllVariables(): Promise<OwnedVariable[]> {
  const [inEnvironments, inCollections] = await Promise.all([
    db
      .selectFrom("api_env_variables as v")
      .innerJoin("api_environments as e", "e.id", "v.environment_id")
      .selectAll("v")
      .select("e.collection_id")
      .orderBy(sql`v.rowid`)
      .execute(),
    db.selectFrom("api_collection_variables").selectAll().orderBy(sql`rowid`).execute(),
  ]);
  return [...inEnvironments, ...inCollections.map((v) => ({ ...v, environment_id: null }))];
}

const overwrittenVariable = {
  var_key: sql<string>`excluded.var_key`,
  plain_value: sql<string | null>`excluded.plain_value`,
  credential_id: sql<string | null>`excluded.credential_id`,
  credential_field: sql<string | null>`excluded.credential_field`,
  is_secret: sql<number>`excluded.is_secret`,
  enabled: sql<number>`excluded.enabled`,
};

/**
 * Save new and changed variables in one statement, then delete the removed
 * ones. Safe to repeat when it fails: the ids are set by the caller.
 */
export async function saveVariables(
  owner: VariableOwner,
  changed: ApiVariable[],
  removedIds: string[],
): Promise<void> {
  const rows = changed.map(
    ({ id, var_key, plain_value, credential_id, credential_field, is_secret, enabled }) => ({
      id,
      var_key,
      plain_value,
      credential_id,
      credential_field,
      is_secret,
      enabled,
    }),
  );
  await touch(owner.kind === "environment" ? "api_environments" : "api_collections", owner.id);
  if (owner.kind === "environment") {
    if (rows.length > 0) {
      await db
        .insertInto("api_env_variables")
        .values(rows.map((row) => ({ ...row, environment_id: owner.id })))
        .onConflict((oc) => oc.column("id").doUpdateSet(overwrittenVariable))
        .execute();
    }
    if (removedIds.length > 0) {
      await db.deleteFrom("api_env_variables").where("id", "in", removedIds).execute();
    }
  } else {
    if (rows.length > 0) {
      await db
        .insertInto("api_collection_variables")
        .values(rows.map((row) => ({ ...row, collection_id: owner.id })))
        .onConflict((oc) => oc.column("id").doUpdateSet(overwrittenVariable))
        .execute();
    }
    if (removedIds.length > 0) {
      await db.deleteFrom("api_collection_variables").where("id", "in", removedIds).execute();
    }
  }
}

// ─── History ────────────────────────────────────────────────────────

const HISTORY_SUMMARY = [
  "id",
  "request_id",
  "collection_id",
  "method",
  "url",
  "status_code",
  "elapsed_ms",
  "sent_at",
] as const;

export type ApiHistorySummary = Pick<ApiHistoryRow, (typeof HISTORY_SUMMARY)[number]>;

/** Longest part of a response body kept in history */
export const HISTORY_BODY_LIMIT = 256 * 1024;

/**
 * The newest entries without their bodies, which can be large.
 * Pass `collectionIds` to only get those of certain collections.
 */
export async function getHistory(
  collectionIds: string[] | null,
  limit: number,
): Promise<ApiHistorySummary[]> {
  return db
    .selectFrom("api_history")
    .select(HISTORY_SUMMARY)
    .$if(collectionIds !== null, (qb) => qb.where("collection_id", "in", collectionIds!))
    .orderBy("sent_at", "desc")
    .limit(limit)
    .execute();
}

/** One page of the history, newest first, and how many entries there are in total. */
export async function getHistoryPage(
  filter: { collectionId?: string; requestId?: string },
  limit: number,
  offset: number,
): Promise<{ total: number; entries: ApiHistorySummary[] }> {
  const rows = db
    .selectFrom("api_history")
    .$if(!!filter.collectionId, (qb) => qb.where("collection_id", "=", filter.collectionId!))
    .$if(!!filter.requestId, (qb) => qb.where("request_id", "=", filter.requestId!));
  const [{ total }, entries] = await Promise.all([
    rows.select((eb) => eb.fn.countAll<number>().as("total")).executeTakeFirstOrThrow(),
    rows
      .select(HISTORY_SUMMARY)
      .orderBy("sent_at", "desc")
      .orderBy(sql`rowid`, "desc")
      .limit(limit)
      .offset(offset)
      .execute(),
  ]);
  return { total, entries };
}

export async function getHistoryEntry(id: string): Promise<ApiHistoryRow | undefined> {
  return db.selectFrom("api_history").selectAll().where("id", "=", id).executeTakeFirst();
}

export async function createHistoryEntry(
  data: Omit<ApiHistoryRow, "id" | "sent_at" | "request_id" | "collection_id"> & {
    request_id: string;
    collection_id: string;
  },
): Promise<void> {
  await db
    .insertInto("api_history")
    .values({
      ...data,
      id: uuidv4(),
      // The request can be deleted while it is being sent.
      request_id: sql<
        string | null
      >`(SELECT id FROM api_requests WHERE id = ${data.request_id})`,
      collection_id: sql<
        string | null
      >`(SELECT id FROM api_collections WHERE id = ${data.collection_id})`,
      response_body: data.response_body?.slice(0, HISTORY_BODY_LIMIT) ?? null,
      sent_at: now(),
    })
    .execute();
}

export async function deleteHistoryEntry(id: string): Promise<void> {
  await db.deleteFrom("api_history").where("id", "=", id).execute();
}

/** Delete all history, or only that of certain collections. */
export async function clearHistory(collectionIds: string[] | null): Promise<void> {
  await db
    .deleteFrom("api_history")
    .$if(collectionIds !== null, (qb) => qb.where("collection_id", "in", collectionIds!))
    .execute();
}

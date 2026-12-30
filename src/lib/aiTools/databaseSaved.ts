import * as queries from "@/db/queries/dbClient";
import { emitDataChanged } from "@/lib/dataEvents";
import type { DbSavedQueryRow } from "@/types/db";
import { hidePasswords } from "./databaseQuery";
import { bounded, CONNECTION_ID, connectionItem, connectionOf, startAt } from "./databaseShared";
import type { ToolSpec } from "./types";

const PREVIEW = 300;
const MAX_SQL = 15_000;

const preview = (sql: string) => {
  const text = hidePasswords(sql);
  return text.length > PREVIEW
    ? `${text.slice(0, PREVIEW)}… [${text.length - PREVIEW} more characters, pass id to read it]`
    : text;
};

async function savedQueryOf(id: string): Promise<DbSavedQueryRow> {
  const query = await queries.getSavedQueryById(id);
  if (!query) {
    throw new Error(`There is no saved query with id "${id}". Get valid ids from list_db_queries.`);
  }
  return query;
}

const folderNamed = async (name: string) =>
  (await queries.getSavedQueryFolders()).find((f) => f.name === name);

const listQueries: ToolSpec = {
  name: "list_db_queries",
  description:
    "List the saved queries of a connection with their folders, or the history of the SQL that ran on it, newest first. Pass id to read the whole SQL of one.",
  properties: {
    source: { type: "string", enum: ["saved", "history"] },
    connection_id: { ...CONNECTION_ID, description: "Needed unless you pass id" },
    id: { type: "string", description: "Read the whole SQL of this saved query or history entry" },
    search: { type: "string", description: "Part of the name or SQL" },
    limit: { type: "integer", description: "Default 30, at most 100" },
    offset: { type: "integer", description: "Entries to skip. With id: characters to skip." },
  },
  required: ["source"],
  busy: "Looking up database queries",
  run: async ({ source, connection_id, id, search, limit, offset }) => {
    const start = startAt(offset);
    if (id) {
      const query =
        source === "saved" ? await savedQueryOf(id) : await queries.getQueryHistoryById(id);
      if (!query) {
        throw new Error(`There is no history entry with id "${id}". List the history for valid ids.`);
      }
      const { sql_content, ...rest } = query;
      const sql = hidePasswords(sql_content);
      const end = start + MAX_SQL;
      return {
        data: {
          ...rest,
          ...("error_message" in rest &&
            rest.error_message && { error_message: hidePasswords(rest.error_message) }),
          sql: sql.slice(start, end),
          ...(end < sql.length && { total_characters: sql.length, next_offset: end }),
        },
      };
    }
    if (!connection_id) throw new Error("Pass connection_id, or the id of one query.");
    const conn = await connectionOf(connection_id);
    const size = bounded(limit, 30, 100);
    const term = search?.toLowerCase();
    const matchesSql = (sql: string) => hidePasswords(sql).toLowerCase().includes(term);

    if (source === "history") {
      // Searching the stored SQL would tell which password is in it
      const matches = search
        ? (await queries.getQueryHistory(conn.id, -1)).filter((r) => matchesSql(r.sql_content))
        : null;
      const { total, rows } = matches
        ? { total: matches.length, rows: matches.slice(start, start + size) }
        : await queries.getQueryHistoryPage(conn.id, { limit: size, offset: start });
      const next = start + rows.length;
      return {
        data: {
          total,
          history: rows.map((r) => ({
            id: r.id,
            sql: preview(r.sql_content),
            database: r.database_name,
            status: r.status,
            error: r.error_message ? hidePasswords(r.error_message) : undefined,
            rows: r.rows_affected,
            duration_ms: r.duration_ms,
            executed_at: r.executed_at,
          })),
          ...(next < total && { next_offset: next }),
        },
      };
    }

    const [all, folders] = await Promise.all([
      queries.getSavedQueries(conn.id),
      queries.getSavedQueryFolders(),
    ]);
    const found = all.filter(
      (q) => !term || q.name.toLowerCase().includes(term) || matchesSql(q.sql_content),
    );
    const shown = found.slice(start, start + size);
    const next = start + shown.length;
    return {
      data: {
        total: found.length,
        queries: shown.map((q) => ({
          id: q.id,
          name: q.name,
          description: q.description ?? undefined,
          folder: folders.find((f) => f.id === q.folder_id)?.name,
          sql: preview(q.sql_content),
          ...(q.connection_id === null && { from_deleted_connection: true }),
        })),
        ...(next < found.length && { next_offset: next }),
        folders: folders.map(({ id: folderId, name }) => ({ id: folderId, name })),
      },
    };
  },
};

const saveQuery: ToolSpec = {
  name: "save_db_query",
  description:
    "Save SQL in the saved queries of a connection, or change a saved query (with id). With only a folder, it adds that empty folder. This does not run the SQL.",
  properties: {
    id: { type: "string", description: "Saved query to change. Leave out to add one." },
    connection_id: { ...CONNECTION_ID, description: "Needed for a new query" },
    name: { type: "string" },
    sql: { type: "string" },
    description: { type: "string", description: "Null clears it" },
    folder: {
      type: "string",
      description: "Name of the folder, which is added when it does not exist. Null for no folder.",
    },
  },
  busy: "Saving the query",
  approval: async ({ id, sql }) => {
    const before = id && sql ? await savedQueryOf(id) : null;
    if (!before || before.sql_content === sql) return null;
    return {
      title: `Replace the SQL of "${before.name}"?`,
      description: "The next time you run this saved query, the new SQL runs.",
      code: `-- Now\n${hidePasswords(before.sql_content)}\n\n-- New\n${sql}`,
      confirmLabel: "Replace SQL",
      destructive: true,
    };
  },
  run: async ({ id, connection_id, name, sql, description, folder }) => {
    const before = id ? await savedQueryOf(id) : null;
    const onlyFolder = !before && folder && !name && !sql;
    const folderName = folder?.trim();
    if (folder !== undefined && folder !== null && !folderName) {
      throw new Error("The folder needs a name.");
    }
    if ((name !== undefined && !name?.trim()) || (sql !== undefined && !sql?.trim())) {
      throw new Error("name and sql can't be empty.");
    }
    if (!before && !onlyFolder && (!connection_id || !name || !sql)) {
      throw new Error("A new query needs connection_id, name, and sql.");
    }
    if (before && sql && sql.includes("[hidden]") && !before.sql_content.includes("[hidden]")) {
      throw new Error(
        "The SQL still has [hidden] where the saved query has a password. Ask the user to edit it.",
      );
    }
    const conn = connection_id ? await connectionOf(connection_id) : null;

    const existing = folderName ? await folderNamed(folderName) : undefined;
    if (onlyFolder && existing) throw new Error(`There already is a folder "${folderName}".`);
    const added =
      folderName && !existing ? await queries.createSavedQueryFolder(folderName) : undefined;
    /** False when other queries are in it by now */
    const removeAddedFolder = async () => {
      if (!added) return true;
      if ((await queries.countQueriesInFolder(added.id)) > 0) return false;
      await queries.deleteSavedQueryFolder(added.id);
      return true;
    };

    if (onlyFolder) {
      emitDataChanged("connections");
      return {
        data: { folder: added },
        change: {
          summary: `Added the query folder "${folderName}"`,
          undo: async () => {
            if (!(await removeAddedFolder())) {
              throw new Error("There are queries in this folder now. Delete it instead.");
            }
            emitDataChanged("connections");
          },
        },
      };
    }

    const values = {
      ...(name !== undefined && { name: name.trim() as string }),
      ...(sql !== undefined && { sql_content: sql as string }),
      ...(description !== undefined && { description: (description?.trim() || null) as string | null }),
      ...(folder !== undefined && { folder_id: (existing ?? added)?.id ?? null }),
    };
    const keys = Object.keys(values) as (keyof typeof values)[];
    if (before && keys.every((key) => values[key] === before[key])) {
      throw new Error("Nothing to change: the saved query already has these values.");
    }
    const saved = before
      ? await queries.updateSavedQuery(before.id, values)
      : await queries.createSavedQuery({ connection_id: conn!.id, name, sql_content: sql, ...values });
    if (!saved) throw new Error("This saved query was deleted in the meantime.");
    emitDataChanged("connections", saved.connection_id ?? undefined);

    return {
      data: { id: saved.id, name: saved.name, folder: (existing ?? added)?.name },
      change: {
        summary: `${before ? "Changed" : "Saved"} the query "${saved.name}"`,
        item: conn ? connectionItem(conn) : undefined,
        undo: async () => {
          const current = await queries.getSavedQueryById(saved.id);
          if (!current) throw new Error("This saved query was deleted since.");
          const compared = before ? keys : (["name", "sql_content", "description", "folder_id"] as const);
          if (compared.some((key) => current[key] !== saved[key])) {
            throw new Error("The query was changed again since. Edit it instead.");
          }
          if (before) {
            await queries.updateSavedQuery(
              before.id,
              Object.fromEntries(keys.map((key) => [key, before[key]])),
            );
          } else {
            await queries.deleteSavedQuery(saved.id);
          }
          await removeAddedFolder();
          emitDataChanged("connections", saved.connection_id ?? undefined);
        },
      },
    };
  },
};

const deleteQuery: ToolSpec = {
  name: "delete_db_query",
  description:
    "Delete a saved query, delete a folder (its queries stay), or clear the query history of a connection.",
  properties: {
    kind: { type: "string", enum: ["query", "folder", "history"] },
    id: {
      type: "string",
      description: "Id of the saved query or folder from list_db_queries, or the connection id for history",
    },
  },
  required: ["kind", "id"],
  busy: "Deleting queries",
  approval: async ({ kind, id }) => {
    if (kind === "query") {
      const query = await savedQueryOf(id);
      return {
        title: `Delete saved query "${query.name}"?`,
        description: "This can't be undone.",
        code: hidePasswords(query.sql_content),
        confirmLabel: "Delete query",
        destructive: true,
      };
    }
    if (kind === "folder") {
      const folder = await folderOf(id);
      return {
        title: `Delete folder "${folder.name}"?`,
        description: `The ${await queries.countQueriesInFolder(id)} queries in it are kept and move out of the folder.`,
        confirmLabel: "Delete folder",
        destructive: true,
      };
    }
    const conn = await connectionOf(id);
    const { total } = await queries.getQueryHistoryPage(id, { limit: 1, offset: 0 });
    return {
      title: `Clear the query history of "${conn.name}"?`,
      description: `This deletes ${total} history ${total === 1 ? "entry" : "entries"}. Saved queries stay. This can't be undone.`,
      confirmLabel: "Clear history",
      destructive: true,
    };
  },
  run: async ({ kind, id }) => {
    let summary: string;
    if (kind === "query") {
      const query = await savedQueryOf(id);
      await queries.deleteSavedQuery(id);
      summary = `Deleted the saved query "${query.name}"`;
    } else if (kind === "folder") {
      const folder = await folderOf(id);
      await queries.deleteSavedQueryFolder(id);
      summary = `Deleted the query folder "${folder.name}"`;
    } else {
      const conn = await connectionOf(id);
      await queries.clearQueryHistory(id);
      summary = `Cleared the query history of "${conn.name}"`;
    }
    emitDataChanged("connections");
    return { data: { success: true }, change: { summary } };
  },
};

async function folderOf(id: string) {
  const folder = (await queries.getSavedQueryFolders()).find((f) => f.id === id);
  if (!folder) {
    throw new Error(`There is no folder with id "${id}". Get valid ids from list_db_queries.`);
  }
  return folder;
}

export const savedQueryTools = [listQueries, saveQuery, deleteQuery];

import { invoke } from "@tauri-apps/api/core";
import { sql, type RawBuilder } from "kysely";
import { db } from "@/db/client";
import { maskText } from "@/lib/apiSecrets";
import { errorText } from "@/lib/errors";
import { isMacOS } from "@/lib/platform";
import { listItems } from "@/lib/vaultItems";
import type { ListSitesResult } from "@/types/localDev";
import { hidePasswords } from "./databaseQuery";

export const SEARCH_KINDS = [
  "project",
  "page",
  "task",
  "server",
  "credential",
  "api_collection",
  "api_request",
  "db_connection",
  "saved_query",
  "local_site",
] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];

export interface SearchHit {
  id: string;
  title: string;
  snippet: string;
  /** Where it belongs, such as `project_id` */
  [parent: string]: string;
}

export interface KindResult {
  total: number;
  items: SearchHit[];
}

const SNIPPET = 200;

const escapeLike = (text: string) => text.replace(/[\\%_]/g, "\\$&");
const contains = (value: RawBuilder<unknown>, text: string) =>
  sql<boolean>`${value} LIKE ${`%${escapeLike(text)}%`} ESCAPE '\\'`;

/** Lines of the given columns, without the empty ones. */
const lines = (...columns: string[]) =>
  sql.join(
    columns.map((column) => sql`coalesce(${sql.ref(column)} || char(10), '')`),
    sql` || `,
  );

/** The text of a rich text document, with each block on its own line. Images stay behind. */
const richText = (column: string) => {
  const content = sql.ref(column);
  return sql`coalesce((
    SELECT group_concat(CASE key WHEN 'text' THEN value ELSE char(10) END, '')
    FROM json_tree(
      CASE WHEN json_valid(${content}) AND substr(ltrim(${content}), 1, 1) = '['
      THEN ${content} ELSE json_array(json_object('text', ${content})) END
    )
    WHERE key = 'text' OR (key = 'type' AND value NOT IN ('text', 'link'))
  ), '')`;
};

interface Source {
  /** Selects id, title, detail, body, parent and updated_at. All but the ids are searched. */
  rows: RawBuilder<unknown>;
  parent?: string;
  /** Hides secrets in detail and body, which are then searched and shown only in this form */
  hide?: (text: string) => string;
}

interface Row {
  id: string;
  title: string;
  detail: string;
  body: string;
  parent: string | null;
}

const hideTokens = (text: string) => maskText(text, []);

const SOURCES: Record<Exclude<SearchKind, "local_site" | "credential">, Source> = {
  project: {
    rows: sql`SELECT id, name AS title, ${lines("status", "category")} AS detail,
      ${lines("description")} || ${richText("content")} AS body, NULL AS parent, updated_at
      FROM projects`,
  },
  page: {
    rows: sql`SELECT p.id, p.title, coalesce(projects.name, '') AS detail,
      ${richText("p.content")} AS body, p.project_id AS parent, p.updated_at
      FROM pages p LEFT JOIN projects ON projects.id = p.project_id`,
    parent: "project_id",
  },
  task: {
    rows: sql`SELECT id, title, ${lines("status", "due_date")} AS detail,
      ${richText("content")} AS body, project_id AS parent, updated_at FROM tasks`,
    parent: "project_id",
  },
  server: {
    rows: sql`SELECT id, name AS title,
      ${lines("protocol", "host", "port", "username", "environment")} AS detail,
      '' AS body, project_id AS parent, updated_at FROM server_credentials`,
    parent: "project_id",
  },
  api_collection: {
    rows: sql`SELECT id, name AS title, '' AS detail, ${lines("description")} AS body,
      project_id AS parent, updated_at FROM api_collections`,
    parent: "project_id",
    hide: hideTokens,
  },
  api_request: {
    rows: sql`SELECT id, name AS title, ${lines("method", "url")} AS detail,
      ${lines("description")} AS body, collection_id AS parent, updated_at FROM api_requests`,
    parent: "collection_id",
    hide: hideTokens,
  },
  db_connection: {
    rows: sql`SELECT id, name AS title,
      ${lines("engine", "host", "port", "database_name", "username", "sqlite_file_path")} AS detail,
      '' AS body, project_id AS parent, updated_at FROM db_connections`,
    parent: "project_id",
  },
  saved_query: {
    rows: sql`SELECT id, name AS title, '' AS detail,
      ${lines("description", "tags", "sql_content")} AS body, connection_id AS parent, updated_at
      FROM db_saved_queries`,
    parent: "connection_id",
    hide: hidePasswords,
  },
};

/** Logins and query strings in a URL often hold tokens. */
const hideUrlSecrets = (text: string) =>
  text.replace(/\/\/[^/?#\s]*@/g, "//").replace(/\?[^\s#]*/g, "?…");

const oneLine = (text: string) => text.trim().replace(/\s*\n\s*/g, " · ");

const toHit = (row: Row, parent: string | undefined): SearchHit => ({
  id: row.id,
  title: row.title,
  snippet: [oneLine(hideUrlSecrets(row.detail)), oneLine(row.body)].filter(Boolean).join(" · "),
  ...(parent && row.parent && { [parent]: row.parent }),
});

/** Like `searchTable`, but in text that has to be cleaned first, which SQLite can't do. */
async function searchHidden(
  { rows, parent }: Source,
  hide: (text: string) => string,
  query: string,
  limit: number,
  offset: number,
): Promise<KindResult> {
  const all = await sql<Row>`SELECT * FROM (${rows}) ORDER BY updated_at DESC, id`.execute(db);
  const words = query.toLowerCase().split(/\s+/);
  const found = all.rows
    .map((row) => ({ ...row, detail: hide(row.detail), body: hide(row.body) }))
    .filter((row) => {
      const text = `${row.title}\n${row.detail}\n${row.body}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
  const inTitle = (row: Row) => row.title.toLowerCase().includes(query.toLowerCase());
  const sorted = [...found.filter(inTitle), ...found.filter((row) => !inTitle(row))];
  return {
    total: found.length,
    items: sorted.slice(offset, offset + limit).map((row) => {
      const text = row.body.toLowerCase();
      const at = words.map((word) => text.indexOf(word)).find((index) => index >= 0) ?? 0;
      const start = Math.max(0, at - 60);
      return toHit({ ...row, body: row.body.slice(start, start + SNIPPET) }, parent);
    }),
  };
}

async function searchTable(
  source: Source,
  query: string,
  limit: number,
  offset: number,
): Promise<KindResult> {
  const { rows, parent, hide } = source;
  if (hide) return searchHidden(source, hide, query, limit, offset);
  const words = query.split(/\s+/);
  const everything = sql`title || char(10) || detail || char(10) || body`;
  const positions = words.map((word) => sql`nullif(instr(lower(body), lower(${word})), 0)`);
  const matches = sql.join(
    words.map((word) => contains(everything, word)),
    sql` AND `,
  );
  const found = await sql<Row & { total: number }>`
    WITH items AS MATERIALIZED (${rows}), found AS MATERIALIZED (SELECT * FROM items WHERE ${matches})
    SELECT id, title, detail, parent, (SELECT count(*) FROM found) AS total,
      substr(body, max(1, coalesce(${sql.join(positions)}, 1) - 60), ${SNIPPET}) AS body
    FROM found
    ORDER BY ${contains(sql`title`, query)} DESC, updated_at DESC, id
    LIMIT ${limit} OFFSET ${offset}`.execute(db);

  const last = found.rows[0];
  if (!last && offset > 0) {
    return { total: (await searchTable(source, query, 1, 0)).total, items: [] };
  }
  return {
    total: Number(last?.total ?? 0),
    items: found.rows.map((row) => toHit(row, parent)),
  };
}

async function searchSites(query: string, limit: number, offset: number): Promise<KindResult> {
  if (!isMacOS()) return { total: 0, items: [] };
  const { sites } = await invoke<ListSitesResult>("ld_list_sites");
  const words = query.toLowerCase().split(/\s+/);
  const found = sites.filter((site) => {
    const text = `${site.name}\n${site.url}\n${site.path}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return {
    total: found.length,
    items: found.slice(offset, offset + limit).map((site) => ({
      id: site.name,
      title: site.name,
      snippet: `${site.url} · ${site.path}`,
    })),
  };
}

/** The notes and values of a credential can hold a secret, so they are left out. */
async function searchCredentials(query: string, limit: number, offset: number): Promise<KindResult> {
  const words = query.toLowerCase().split(/\s+/);
  const inTitle = (hit: SearchHit) => hit.title.toLowerCase().includes(query.toLowerCase());
  const found = (await listItems())
    .filter((c) => !c.damaged)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .map((c) =>
      toHit(
        {
          id: c.id,
          title: c.name,
          detail: [c.type, c.username, c.service_name, c.url, c.environment, c.tags].filter(Boolean).join("\n"),
          body: "",
          parent: c.project_id,
        },
        "project_id",
      ),
    )
    .filter((hit) => {
      const text = `${hit.title}\n${hit.snippet}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
  return {
    total: found.length,
    items: [...found.filter(inTitle), ...found.filter((hit) => !inTitle(hit))].slice(offset, offset + limit),
  };
}

/** Find items that contain every word of `query`. One part that fails doesn't hide the rest. */
export async function searchItems(
  query: string,
  kinds: readonly SearchKind[],
  limit: number,
  offset: number,
) {
  const results: Partial<Record<SearchKind, KindResult>> = {};
  const failed: Partial<Record<SearchKind, string>> = {};
  await Promise.all(
    kinds.map(async (kind) => {
      try {
        const result =
          kind === "local_site"
            ? await searchSites(query, limit, offset)
            : kind === "credential"
              ? await searchCredentials(query, limit, offset)
              : await searchTable(SOURCES[kind], query, limit, offset);
        if (result.total > 0) results[kind] = result;
      } catch (err) {
        console.error(`AI search: couldn't search ${kind}`, err);
        failed[kind] = errorText(err);
      }
    }),
  );
  return { results, failed };
}

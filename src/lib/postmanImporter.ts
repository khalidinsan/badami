// ─── Postman Collection v2 Importer/Exporter ────────────────────────

import { v4 as uuidv4 } from "uuid";
import * as apiQueries from "@/db/queries/api";
import type { CollectionTree } from "@/db/queries/api";
import { parseAuth, parseBodyType, parseRows } from "@/lib/apiRequest";
import type { AuthConfig, KeyValueEntry } from "@/types/api";
import type { ApiCollectionRow, ApiFolderRow, ApiRequestRow } from "@/types/db";

// ─── Postman types (subset) ─────────────────────────────────────────
// Files come from many versions and tools, so every field can be missing.

interface PostmanCollection {
  info?: { name?: string; description?: PostmanDescription; schema?: string };
  item?: PostmanItem[];
  variable?: PostmanKeyValue[];
  auth?: PostmanAuth | null;
  event?: PostmanEvent[];
}

type PostmanDescription = string | { content?: string } | null;

interface PostmanEvent {
  script?: { exec?: string | string[] };
}

interface PostmanItem {
  name?: string;
  description?: PostmanDescription;
  item?: PostmanItem[]; // folder children
  request?: PostmanRequest | string;
  auth?: PostmanAuth | null;
  event?: PostmanEvent[];
}

interface PostmanUrl {
  raw?: string;
  protocol?: string;
  host?: string | string[];
  port?: string;
  path?: string | (string | { value?: string })[];
  query?: PostmanKeyValue[];
  hash?: string;
  /** Values of `:name` parts of the path */
  variable?: PostmanKeyValue[];
}

interface PostmanRequest {
  method?: string;
  description?: PostmanDescription;
  header?: PostmanKeyValue[] | string | null;
  url?: string | PostmanUrl;
  body?: {
    mode?: string;
    disabled?: boolean;
    raw?: string;
    urlencoded?: PostmanKeyValue[] | string;
    formdata?: PostmanKeyValue[];
    graphql?: { query?: string; variables?: string };
    options?: { raw?: { language?: string } };
  } | null;
  auth?: PostmanAuth | null;
}

interface PostmanKeyValue {
  key?: string | null;
  value?: unknown;
  type?: string;
  disabled?: boolean;
}

/** Settings are under the key named by `type`: a list in v2.1, an object in v2.0. */
interface PostmanAuth {
  type?: string;
  [type: string]: unknown;
}

// ─── Import ──────────────────────────────────────────────────────────

export interface ParsedPostman {
  tree: CollectionTree;
  /** What the file has that could not be imported */
  warnings: string[];
}

const text = (value: unknown): string =>
  value === null || value === undefined
    ? ""
    : typeof value === "object"
      ? JSON.stringify(value)
      : String(value);

const describe = (value: PostmanDescription | undefined): string | null =>
  (typeof value === "object" ? value?.content : value) || null;

const toRows = (items: PostmanKeyValue[] | null | undefined): KeyValueEntry[] =>
  (Array.isArray(items) ? items : []).map((item) => ({
    key: text(item.key),
    value: text(item.value),
    enabled: !item.disabled,
  }));

/** Read a Postman collection, without saving anything. Throws when it is not one. */
export function parsePostman(json: string, projectId: string | null): ParsedPostman {
  let data: PostmanCollection | null;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error("This file is not valid JSON.");
  }
  if (!data?.info?.schema?.includes("collection/v2") || !Array.isArray(data.item)) {
    throw new Error(
      "This is not a Postman v2 collection. In Postman, export it as Collection v2.1.",
    );
  }

  const collection_id = uuidv4();
  const warnings: string[] = [];
  let scripts = countScripts(data.event);
  const tree: CollectionTree = {
    collection: {
      id: collection_id,
      project_id: projectId,
      name: data.info.name || "Imported collection",
      description: describe(data.info.description),
    },
    folders: [],
    requests: [],
    environments: [],
    environmentVariables: [],
    collectionVariables: (Array.isArray(data.variable) ? data.variable : [])
      .filter((v) => v.key)
      .map((v) => ({
        id: uuidv4(),
        collection_id,
        var_key: text(v.key),
        plain_value: text(v.value),
        credential_id: null,
        credential_field: null,
        is_secret: v.type === "secret" ? 1 : 0,
        enabled: v.disabled ? 0 : 1,
      })),
  };

  const addItems = (
    items: PostmanItem[],
    folder: ApiFolderRow | null,
    inheritedAuth: AuthConfig | null,
  ) => {
    for (const item of items) {
      const name = item.name || "Untitled";
      const label = folder ? `${folder.name} / ${name}` : name;
      scripts += countScripts(item.event);

      if (Array.isArray(item.item)) {
        const child: ApiFolderRow = {
          id: uuidv4(),
          collection_id,
          name: label,
          sort_order: tree.folders.length + 1,
        };
        tree.folders.push(child);
        addItems(
          item.item,
          child,
          item.auth ? parsePostmanAuth(item.auth, label, warnings) : inheritedAuth,
        );
      } else if (item.request) {
        const request: PostmanRequest =
          typeof item.request === "string" ? { url: item.request } : item.request;
        const headers = parseHeaders(request.header);
        const auth = request.auth
          ? parsePostmanAuth(request.auth, label, warnings)
          : inheritedAuth;
        tree.requests.push({
          id: uuidv4(),
          collection_id,
          folder_id: folder?.id ?? null,
          name,
          method: (request.method || "GET").toUpperCase(),
          ...parseUrl(request.url, label, warnings),
          ...parseBody(request.body, headers, label, warnings),
          headers: JSON.stringify(headers),
          auth_type: auth?.type ?? "none",
          auth_config: auth && JSON.stringify(auth),
          description: describe(request.description) ?? describe(item.description),
          sort_order: tree.requests.length + 1,
        });
      }
    }
  };
  addItems(data.item, null, data.auth ? parsePostmanAuth(data.auth, "Collection", warnings) : null);

  if (scripts > 0) {
    warnings.push(`${scripts} ${scripts === 1 ? "script" : "scripts"}: scripts aren't supported`);
  }
  return { tree, warnings };
}

function countScripts(events: PostmanEvent[] | undefined): number {
  if (!Array.isArray(events)) return 0;
  return events.filter((event) => {
    const lines = event.script?.exec;
    return (Array.isArray(lines) ? lines.join("") : (lines ?? "")).trim() !== "";
  }).length;
}

function parseHeaders(header: PostmanRequest["header"]): KeyValueEntry[] {
  if (typeof header !== "string") return toRows(header);
  return header
    .split("\n")
    .filter((line) => line.includes(":"))
    .map((line) => {
      const colon = line.indexOf(":");
      return { key: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim(), enabled: true };
    });
}

/** Postman keeps values as typed, with their %20. They are encoded when sent. */
function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseUrl(
  url: PostmanRequest["url"],
  label: string,
  warnings: string[],
): { url: string; params: string } {
  if (!url || typeof url === "string") return { url: url || "", params: "[]" };

  let raw = text(url.raw);
  if (!raw) {
    const host = Array.isArray(url.host) ? url.host.join(".") : text(url.host);
    const path = Array.isArray(url.path)
      ? url.path.map((part) => (typeof part === "string" ? part : text(part?.value))).join("/")
      : text(url.path).replace(/^\//, "");
    raw = `${url.protocol ? `${url.protocol}://` : ""}${host}${url.port ? `:${url.port}` : ""}${path ? `/${path}` : ""}${url.hash ? `#${url.hash}` : ""}`;
  }

  const params = toRows(url.query).map((row) => ({
    ...row,
    key: decode(row.key),
    value: decode(row.value),
  }));
  const hashAt = raw.indexOf("#");
  let base = hashAt === -1 ? raw : raw.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : raw.slice(hashAt);
  // The parameters are in both places.
  if (params.length > 0) base = base.replace(/\?.*$/s, "");

  for (const { key, value } of toRows(url.variable)) {
    if (!key) continue;
    const segments = base.split("/");
    if (!segments.includes(`:${key}`)) continue;
    if (value) base = segments.map((s) => (s === `:${key}` ? value : s)).join("/");
    else warnings.push(`${label}: fill in ":${key}" in the URL`);
  }
  return { url: base + hash, params: JSON.stringify(params) };
}

const CONTENT_TYPES: Record<string, string> = {
  xml: "application/xml",
  html: "text/html",
  javascript: "application/javascript",
};

function parseBody(
  body: PostmanRequest["body"],
  headers: KeyValueEntry[],
  label: string,
  warnings: string[],
): { body_type: string; body_content: string | null } {
  const none = { body_type: "none", body_content: null };
  if (!body?.mode || body.disabled) return none;

  switch (body.mode) {
    case "raw": {
      const content = body.raw ?? "";
      const contentType = headers.find((h) => h.enabled && h.key.toLowerCase() === "content-type");
      const language =
        body.options?.raw?.language ?? (contentType?.value.includes("json") ? "json" : "text");
      if (language === "json") return { body_type: "json", body_content: content };
      // Postman sends the type that belongs to the language.
      if (!contentType && CONTENT_TYPES[language]) {
        headers.push({ key: "Content-Type", value: CONTENT_TYPES[language], enabled: true });
      }
      return content ? { body_type: "raw", body_content: content } : none;
    }
    case "urlencoded": {
      const rows =
        typeof body.urlencoded === "string"
          ? [...new URLSearchParams(body.urlencoded)].map(([key, value]) => ({
              key,
              value,
              enabled: true,
            }))
          : toRows(body.urlencoded);
      return { body_type: "urlencoded", body_content: JSON.stringify(rows) };
    }
    case "formdata": {
      const items = Array.isArray(body.formdata) ? body.formdata : [];
      for (const item of items) {
        if (item.type === "file") {
          warnings.push(`${label}: file field "${text(item.key)}", files aren't supported`);
        }
      }
      return {
        body_type: "form_data",
        body_content: JSON.stringify(toRows(items.filter((item) => item.type !== "file"))),
      };
    }
    case "graphql": {
      let variables: unknown = {};
      try {
        variables = JSON.parse(body.graphql?.variables || "{}");
      } catch {
        warnings.push(`${label}: GraphQL variables that aren't valid JSON`);
      }
      return {
        body_type: "json",
        body_content: JSON.stringify({ query: body.graphql?.query ?? "", variables }, null, 2),
      };
    }
    default:
      warnings.push(`${label}: "${body.mode}" body isn't supported`);
      return none;
  }
}

function parsePostmanAuth(
  auth: PostmanAuth,
  label: string,
  warnings: string[],
): AuthConfig | null {
  const type = auth.type ?? "noauth";
  const settings = auth[type];
  const values: Record<string, unknown> = Array.isArray(settings)
    ? Object.fromEntries((settings as PostmanKeyValue[]).map((kv) => [kv.key, kv.value]))
    : ((settings as Record<string, unknown> | null | undefined) ?? {});
  const get = (key: string) => text(values[key]);

  switch (type) {
    case "noauth":
      return null;
    case "bearer":
      return { type: "bearer", token: get("token") };
    case "basic":
      return { type: "basic", username: get("username"), password: get("password") };
    case "apikey":
      return {
        type: "api_key",
        key: get("key"),
        value: get("value"),
        add_to: get("in") === "query" ? "query" : "header",
      };
    case "oauth2": {
      const grant = get("grant_type");
      if (grant && grant !== "client_credentials") {
        warnings.push(
          `${label}: OAuth 2.0 with the "${grant}" grant, only client credentials are supported`,
        );
      }
      return {
        type: "oauth2",
        grant_type: "client_credentials",
        token_url: get("accessTokenUrl"),
        client_id: get("clientId"),
        client_secret: get("clientSecret"),
        scope: get("scope"),
        cached_token: get("accessToken") || undefined,
      };
    }
    default:
      warnings.push(`${label}: "${type}" auth isn't supported`);
      return null;
  }
}

// ─── Export ──────────────────────────────────────────────────────────

export interface PostmanExport {
  json: string;
  /** What the collection has that is not in the file */
  notes: string[];
}

/** Read a collection from the database as a Postman v2.1 file. */
export async function exportPostman(collectionId: string): Promise<PostmanExport> {
  const [collection, folders, requests, variables, environments] = await Promise.all([
    apiQueries.getCollectionById(collectionId),
    apiQueries.getFoldersByCollection(collectionId),
    apiQueries.getRequestsByCollection(collectionId),
    apiQueries.getCollectionVariables(collectionId),
    apiQueries.getEnvironmentsByCollection(collectionId),
  ]);
  if (!collection) throw new Error("The collection no longer exists.");

  const json = toPostman(collection, folders, requests, variables);
  const notes: string[] = [];
  if (json.includes("{{CRED:") || variables.some((v) => v.credential_id)) {
    notes.push("Linked credentials aren't included.");
  }
  if (environments.length > 0) notes.push("Environments aren't included.");
  return { json, notes };
}

export function toPostman(
  collection: Pick<ApiCollectionRow, "name" | "description">,
  folders: ApiFolderRow[],
  requests: ApiRequestRow[],
  variables: apiQueries.ApiVariable[],
): string {
  const file: PostmanCollection = {
    info: {
      name: collection.name,
      description: collection.description ?? "",
      schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    },
    item: [
      ...folders.map((folder) => ({
        name: folder.name,
        item: requests.filter((r) => r.folder_id === folder.id).map(exportRequest),
      })),
      ...requests.filter((r) => !r.folder_id).map(exportRequest),
    ],
    variable: variables
      .filter((v) => v.var_key && !v.credential_id)
      .map((v) => ({
        key: v.var_key,
        value: v.plain_value ?? "",
        type: v.is_secret ? "secret" : "string",
        disabled: v.enabled !== 1,
      })),
  };
  return JSON.stringify(file, null, 2);
}

const exportRows = (rows: KeyValueEntry[]): PostmanKeyValue[] =>
  rows
    .filter((row) => row.key)
    .map((row) => ({ key: row.key, value: row.value, disabled: !row.enabled }));

function exportRequest(request: ApiRequestRow): PostmanItem {
  const params = exportRows(parseRows(request.params));
  const url: PostmanRequest["url"] =
    params.length === 0 ? request.url : exportUrl(request.url, params);
  return {
    name: request.name,
    request: {
      method: request.method,
      description: request.description ?? undefined,
      header: exportRows(parseRows(request.headers)),
      url,
      body: exportBody(request),
      auth: exportAuth(request),
    },
  };
}

/** Postman reads parameters from both `raw` and `query`, so they have to agree. */
function exportUrl(url: string, params: PostmanKeyValue[]): PostmanUrl {
  const [, base, typed, hash] = url.match(/^([^?#]*)(?:\?([^#]*))?(#.*)?$/s) ?? ["", url];
  const typedParams = (typed ?? "")
    .split("&")
    .filter(Boolean)
    .map((part) => {
      const [key, ...value] = part.split("=");
      return { key, value: value.join("="), disabled: false };
    });
  // Encoded where needed to keep the separators apart. Import decodes it.
  const escape = (value: unknown) => text(value).replace(/[%&#+]/g, encodeURIComponent);
  const query = [
    ...typedParams,
    ...params.map((p) => ({ ...p, key: escape(p.key), value: escape(p.value) })),
  ];
  const sent = query
    .filter((q) => !q.disabled)
    .map((q) => `${q.key}=${q.value}`)
    .join("&");
  const [, protocol, host, path] = base.match(/^(?:([a-z]+):\/\/)?([^/]*)\/?(.*)$/is) ?? [];
  return {
    raw: `${base}${sent ? `?${sent}` : ""}${hash ?? ""}`,
    protocol,
    host: host ? [host] : undefined,
    path: path ? path.split("/") : undefined,
    query,
    hash: hash?.slice(1),
  };
}

function exportBody(request: ApiRequestRow): PostmanRequest["body"] {
  if (!request.body_content) return undefined;
  switch (parseBodyType(request.body_type)) {
    case "json":
      return {
        mode: "raw",
        raw: request.body_content,
        options: { raw: { language: "json" } },
      };
    case "raw":
      return {
        mode: "raw",
        raw: request.body_content,
        options: { raw: { language: "text" } },
      };
    case "urlencoded":
      return { mode: "urlencoded", urlencoded: exportRows(parseRows(request.body_content)) };
    case "form_data":
      return { mode: "formdata", formdata: exportRows(parseRows(request.body_content)) };
    case "none":
      return undefined;
  }
}

function exportAuth(request: ApiRequestRow): PostmanAuth {
  const list = (values: Record<string, string>): PostmanKeyValue[] =>
    Object.entries(values).map(([key, value]) => ({ key, value, type: "string" }));
  const auth = parseAuth(request);
  switch (auth?.type) {
    case "bearer":
      return { type: "bearer", bearer: list({ token: auth.token }) };
    case "basic":
      return {
        type: "basic",
        basic: list({ username: auth.username, password: auth.password }),
      };
    case "api_key":
      return {
        type: "apikey",
        apikey: list({ key: auth.key, value: auth.value, in: auth.add_to }),
      };
    case "oauth2":
      return {
        type: "oauth2",
        oauth2: list({
          grant_type: "client_credentials",
          accessTokenUrl: auth.token_url,
          clientId: auth.client_id,
          clientSecret: auth.client_secret,
          scope: auth.scope,
        }),
      };
    default:
      return { type: "noauth" };
  }
}

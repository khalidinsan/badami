import * as apiQueries from "@/db/queries/api";
import type { OwnedVariable } from "@/db/queries/api";
import {
  isFormBody,
  isTokenExpired,
  parseAuth,
  parseBodyType,
  parseRows,
  type SendOptions,
} from "@/lib/apiRequest";
import { collectSecrets, MASK, type KnownSecrets } from "@/lib/apiSecrets";
import type { CurlRequest } from "@/lib/curlExporter";
import { errorText } from "@/lib/errors";
import { currentRequest, useApiStore } from "@/stores/apiStore";
import type { OAuth2AuthConfig } from "@/types/api";
import type { ApiCollectionRow, ApiEnvironmentRow, ApiFolderRow, ApiRequestRow } from "@/types/db";
import type { ItemRef, ToolArgs } from "./types";

export const store = useApiStore.getState;

export const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** The API page keeps the store up to date only while it is open. */
export async function refresh() {
  await store().load();
  // Another load took over
  if (store().status === "loading") await store().load();
  if (store().status !== "ready") {
    throw new Error(`Couldn't load the API collections: ${errorText(store().error)}`);
  }
}

export const allRequests = (): ApiRequestRow[] => {
  const { requests, drafts } = store();
  return Object.values(requests).flatMap((rows) =>
    rows.map((row) => (drafts[row.id] ? { ...row, ...drafts[row.id] } : row)),
  );
};

export type Secrets = KnownSecrets & { variables: OwnedVariable[] };

export async function loadSecrets(...extra: ApiRequestRow[]): Promise<Secrets> {
  const variables = await apiQueries.getAllVariables();
  return { ...collectSecrets(variables, allRequests(), extra), variables };
}

export function findCollection(id: string): ApiCollectionRow {
  const found = store().collections.find((c) => c.id === id);
  if (!found) {
    throw new Error(`No collection has the id "${id}". list_api_collections shows the ids.`);
  }
  return found;
}

export function findFolder(id: string): ApiFolderRow {
  const found = Object.values(store().folders)
    .flat()
    .find((f) => f.id === id);
  if (!found) throw new Error(`No folder has the id "${id}". list_api_collections shows the ids.`);
  return found;
}

export function findEnvironment(id: string): ApiEnvironmentRow {
  const found = Object.values(store().environments)
    .flat()
    .find((e) => e.id === id);
  if (!found) {
    throw new Error(`No environment has the id "${id}". list_api_collections shows the ids.`);
  }
  return found;
}

export function getRequest(id: string): ApiRequestRow {
  const found = currentRequest(id);
  if (!found) throw new Error(`No request has the id "${id}". list_api_requests shows the ids.`);
  return found;
}

export function readName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) throw new Error("name can't be empty.");
  return name;
}

export const PAGE = {
  limit: { type: "integer", description: "Default 50, at most 200" },
  offset: { type: "integer", description: "Skip this many. Default 0" },
};

function readNumber(value: unknown, name: string, fallback: number, min: number, max: number) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isInteger(value) || (value as number) < min) {
    throw new Error(`${name} must be a whole number of at least ${min}.`);
  }
  return Math.min(value as number, max);
}

export const readPage = (args: ToolArgs) => ({
  limit: readNumber(args.limit, "limit", 50, 1, 200),
  offset: readNumber(args.offset, "offset", 0, 0, Infinity),
});

/** `next_offset` is only there when more is left. */
export const nextOffset = (offset: number, shown: number, total: number) =>
  offset + shown < total ? { next_offset: offset + shown } : {};

const TEXT_LIMIT = 8_000;
export const TEXT_PAGE = {
  offset: { type: "integer", description: "Start of the body at this character. Default 0" },
  limit: { type: "integer", description: `Characters of the body. Default ${TEXT_LIMIT}, at most 15000` },
};

export function pageOfText(text: string, args: ToolArgs) {
  const offset = readNumber(args.offset, "offset", 0, 0, Infinity);
  const body = text.slice(offset, offset + readNumber(args.limit, "limit", TEXT_LIMIT, 1, 15_000));
  return { body_length: text.length, ...nextOffset(offset, body.length, text.length), body };
}

export const requestItem = (request: Pick<ApiRequestRow, "id" | "name">): ItemRef => ({
  kind: "api_request",
  id: request.id,
  title: request.name,
});

/** A masked request in the same form as the arguments of `save_api_request`. */
export function describeRequest(request: CurlRequest, page: ToolArgs) {
  const list = (json: string | null) => {
    const rows = parseRows(json).map(({ enabled, ...row }) => (enabled ? row : { ...row, enabled }));
    return rows.length > 0 ? rows : undefined;
  };
  const type = parseBodyType(request.body_type);
  const auth = parseAuth(request);
  const { cached_token, ...config } = { cached_token: undefined, ...auth };
  return {
    method: request.method,
    url: request.url,
    params: list(request.params),
    headers: list(request.headers),
    auth: auth ? config : undefined,
    access_token: cached_token && (isTokenExpired(auth as OAuth2AuthConfig) ? "expired" : MASK),
    body_type: type,
    ...(isFormBody(type)
      ? { form: list(request.body_content) }
      : type !== "none" && pageOfText(request.body_content ?? "", page)),
  };
}

export const describeOptions = ({ timeoutSeconds, disableSslVerify }: SendOptions) => ({
  timeout_seconds: timeoutSeconds,
  verify_tls: !disableSslVerify,
});

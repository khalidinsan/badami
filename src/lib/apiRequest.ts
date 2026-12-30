import {
  findUnresolved,
  resolveApiString,
  type ApiVariables,
} from "@/lib/apiVariables";
import type {
  AuthConfig,
  AuthType,
  BodyType,
  KeyValueEntry,
  SendRequestPayload,
} from "@/types/api";
import type { ApiRequestRow } from "@/types/db";

// ─── Reading saved fields ────────────────────────────────────────────

function parseJson(json: string | null): unknown {
  if (!json) return null;
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/** Rows of a saved header, parameter, or form table. Anything else gives no rows. */
export function parseRows(json: string | null): KeyValueEntry[] {
  const rows = parseJson(json);
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((row) => typeof row === "object" && row !== null)
    .map((row) => ({
      key: String(row.key ?? ""),
      value: String(row.value ?? ""),
      // History entries from before rows were stored with their checkbox
      enabled: row.enabled !== false,
    }));
}

export const DEFAULT_AUTH: { [T in AuthType]: Extract<AuthConfig, { type: T }> | null } = {
  none: null,
  bearer: { type: "bearer", token: "" },
  basic: { type: "basic", username: "", password: "" },
  api_key: { type: "api_key", key: "", value: "", add_to: "header" },
  oauth2: {
    type: "oauth2",
    grant_type: "client_credentials",
    token_url: "",
    client_id: "",
    client_secret: "",
    scope: "",
  },
};

type RequestFields = Pick<ApiRequestRow, "auth_type" | "auth_config">;

/** The auth settings in use. Empty ones when what is saved belongs to another type. */
export function parseAuth(request: RequestFields): AuthConfig | null {
  const type = request.auth_type as AuthType;
  const saved = parseJson(request.auth_config) as AuthConfig | null;
  const fallback = DEFAULT_AUTH[type] ?? null;
  return saved?.type === type ? ({ ...fallback, ...saved } as AuthConfig) : fallback;
}

/** "binary" was offered in the past, but never sent anything. */
export function parseBodyType(value: string | null): BodyType {
  return value === "binary" || !value ? "none" : (value as BodyType);
}

export const isFormBody = (type: BodyType) => type === "form_data" || type === "urlencoded";

/** Whether a body holds the rows of a form instead of text. */
export function isFormContent(content: string): boolean {
  const rows = parseJson(content);
  return (
    Array.isArray(rows) &&
    rows.length > 0 &&
    rows.every((r) => typeof r === "object" && r !== null && "key" in r && "enabled" in r)
  );
}

export function isTokenExpired(config: { token_expires_at?: string }): boolean {
  return !!config.token_expires_at && new Date(config.token_expires_at) <= new Date();
}

// ─── Building what is sent ───────────────────────────────────────────

/** Something the user has to fix before the request can be sent */
export class RequestBlockedError extends Error {
  constructor(
    message: string,
    readonly fix?: "variables" | "auth",
  ) {
    super(message);
  }
}

function listNames(names: string[]): string {
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Auth values to fill in and send. The OAuth2 client secret never leaves with a request. */
function authFields(request: RequestFields): Record<string, string> | null {
  const config = parseAuth(request);
  if (!config) return null;
  if (config.type === "oauth2") {
    if (!config.cached_token || isTokenExpired(config)) {
      throw new RequestBlockedError(
        `The OAuth access token ${config.cached_token ? "has expired" : "is missing"}. Get a new token first.`,
        "auth",
      );
    }
    return { cached_token: config.cached_token };
  }
  const { type: _, ...fields } = config;
  return fields;
}

/** Longest time to wait for a response, in seconds */
export const MAX_TIMEOUT = 300;

export interface SendOptions {
  disableSslVerify: boolean;
  timeoutSeconds: number;
}

/** Turn a request into what is sent, with all variables filled in. */
export async function buildPayload(
  request: ApiRequestRow,
  variables: ApiVariables,
  options: SendOptions & {
    environmentName: string | null;
    /** Send unknown `{{names}}` as they are */
    allowUnresolved?: boolean;
  },
): Promise<SendRequestPayload> {
  if (!request.url.trim()) throw new RequestBlockedError("Enter a URL first.");

  const enabled = (json: string | null) => parseRows(json).filter((r) => r.enabled && r.key.trim());
  const headers = enabled(request.headers);
  const params = enabled(request.params);
  const auth = authFields(request);
  const bodyType = parseBodyType(request.body_type);
  // Resolved row by row: a value with a quote in it would break the JSON.
  const form = isFormBody(bodyType) ? enabled(request.body_content) : null;
  const text = bodyType === "none" || form ? null : (request.body_content ?? "");

  if (!options.allowUnresolved) {
    const rows = [...headers, ...params, ...(form ?? [])];
    const unresolved = findUnresolved(
      [request.url, ...rows.flatMap((r) => [r.key, r.value]), text ?? "", ...Object.values(auth ?? {})],
      variables,
    );
    if (unresolved.length > 0) {
      const have = unresolved.length === 1 ? "has" : "have";
      throw new RequestBlockedError(
        options.environmentName
          ? `${listNames(unresolved)} ${have} no value in ${options.environmentName}.`
          : `${listNames(unresolved)} ${have} no value, and no environment is selected.`,
        "variables",
      );
    }
  }

  const fill = (value: string) => resolveApiString(value, variables);
  const fillRows = (rows: KeyValueEntry[]) =>
    Promise.all(
      rows.map(async (r) => ({ key: await fill(r.key), value: await fill(r.value) })),
    );

  const url = (await fill(request.url)).trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new RequestBlockedError("Add http:// or https:// to the URL.");
  }
  let body: SendRequestPayload["body"] = null;
  if (form) body = { body_type: bodyType, content: JSON.stringify(await fillRows(form)) };
  else if (text) body = { body_type: bodyType, content: await fill(text) };

  let config: Record<string, string> | null = null;
  if (auth) {
    config = {};
    for (const [key, value] of Object.entries(auth)) config[key] = await fill(value);
  }

  return {
    method: request.method,
    url,
    headers: await fillRows(headers),
    params: await fillRows(params),
    body,
    auth: { auth_type: request.auth_type, config },
    disable_ssl_verify: options.disableSslVerify,
    timeout_seconds: options.timeoutSeconds,
  };
}

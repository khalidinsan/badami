import type { RequestPatch } from "@/db/queries/api";
import {
  DEFAULT_AUTH,
  isFormBody,
  MAX_TIMEOUT,
  parseAuth,
  parseBodyType,
  parseRows,
  type SendOptions,
} from "@/lib/apiRequest";
import {
  AUTH_SECRETS,
  isReference,
  isSecretName,
  isSecretValue,
  looksLikeToken,
  MASK,
  unmaskText,
  unmaskValue,
} from "@/lib/apiSecrets";
import { parseCurl } from "@/lib/curlImporter";
import { HTTP_METHODS, type AuthType, type KeyValueEntry } from "@/types/api";
import type { ApiRequestRow } from "@/types/db";
import { SecretError, type ApprovalInput, type ToolArgs } from "./types";

/** In the place of a secret: the user types it in the approval card. */
export const ASK = "(ask)";

export const SECRET_NOTE = `Never write a secret yourself: use {{VARIABLE}}, or "${ASK}" to let the user type it. "${MASK}" stands for a hidden value; send it back unchanged to keep that value.`;

const rows = (description: string) => ({
  type: "array",
  description: `${description} Replaces the whole list; null removes all.`,
  items: {
    type: "object",
    properties: {
      key: { type: "string" },
      value: { type: "string" },
      enabled: { type: "boolean", description: "Default true. Disabled ones are kept but not sent." },
    },
    required: ["key", "value"],
  },
});

/** What is sent. Shared by saving a request and sending one that isn't saved. */
export const REQUEST_PROPERTIES = {
  curl: {
    type: "string",
    description: "Import this cURL command. Other arguments given with it win.",
  },
  method: { type: "string", enum: HTTP_METHODS },
  url: { type: "string", description: "With http:// or https://. {{VARIABLE}} works here and in all other values." },
  params: rows("Query parameters, not encoded."),
  headers: rows("Headers. Put authentication in auth instead."),
  body_type: { type: "string", enum: ["none", "json", "raw", "form_data", "urlencoded"] },
  body: { type: "string", description: "Text of a json or raw body. null empties it." },
  form: rows("Fields of a form_data or urlencoded body. Files aren't supported."),
  auth: {
    type: "object",
    description:
      "Only the fields that change. null turns authentication off. bearer: token. basic: username, password. api_key: key (name), value, add_to. oauth2 (client credentials): token_url, client_id, client_secret, scope.",
    properties: {
      type: { type: "string", enum: Object.keys(DEFAULT_AUTH) },
      token: { type: "string" },
      username: { type: "string" },
      password: { type: "string" },
      key: { type: "string" },
      value: { type: "string" },
      add_to: { type: "string", enum: ["header", "query"] },
      token_url: { type: "string" },
      client_id: { type: "string" },
      client_secret: { type: "string" },
      scope: { type: "string" },
    },
  },
  timeout_seconds: {
    type: "integer",
    description: `1 to ${MAX_TIMEOUT}, default 30. Kept until Badami closes.`,
  },
  verify_tls: {
    type: "boolean",
    description: "false skips certificate checks. Default true. Kept until Badami closes.",
  },
};

export const EMPTY_REQUEST: ApiRequestRow = {
  id: "",
  collection_id: "",
  folder_id: null,
  name: "",
  method: "GET",
  url: "",
  headers: null,
  params: null,
  body_type: "none",
  body_content: null,
  auth_type: "none",
  auth_config: null,
  description: null,
  sort_order: 0,
  created_at: "",
  updated_at: "",
};

const LISTS = { headers: "header", params: "parameter", form: "form field" } as const;
type ListName = keyof typeof LISTS;
const LIST_NAMES = Object.keys(LISTS) as ListName[];

const AUTH_LABELS: Record<string, string> = {
  token: "Token",
  password: "Password",
  value: "API key",
  client_secret: "Client secret",
};

/** The secrets the user has to type for these arguments. */
export function requestInputs(args: ToolArgs): ApprovalInput[] {
  const inputs: ApprovalInput[] = [];
  for (const [field, value] of Object.entries(args.auth ?? {})) {
    if (value !== ASK) continue;
    if (!AUTH_LABELS[field]) throw new Error(`auth.${field} can't be "${ASK}".`);
    inputs.push({ key: `auth.${field}`, label: AUTH_LABELS[field], secret: true });
  }
  for (const list of LIST_NAMES) {
    readList(args, list)?.forEach((row, i) => {
      if (row.value !== ASK) return;
      // Under any other name, it would not be hidden afterwards.
      if (!isSecretName(row.key)) {
        throw new Error(
          `"${ASK}" doesn't work for the ${LISTS[list]} "${row.key}". Let the user type it with save_api_variables, and use {{NAME}}.`,
        );
      }
      inputs.push({
        key: `${list}.${i}`,
        label: `Value of the ${LISTS[list]} "${row.key}"`,
        secret: true,
      });
    });
  }
  return inputs;
}

export function typedInput(inputs: Record<string, string>, key: string): string {
  if (!inputs[key]) throw new Error("The user didn't enter the value.");
  return inputs[key];
}

function readList(args: ToolArgs, list: ListName): KeyValueEntry[] | null {
  const value = args[list];
  if (value === undefined || value === null) return null;
  return (value as unknown[]).map((item) => {
    const row = (item ?? {}) as Record<string, unknown>;
    if (typeof row.key !== "string" || !row.key.trim()) {
      throw new Error(`Every item of ${list} needs a key.`);
    }
    if (!["string", "number", "boolean"].includes(typeof row.value)) {
      throw new Error(`The ${LISTS[list]} "${row.key}" needs a value of type string.`);
    }
    return { key: row.key, value: String(row.value), enabled: row.enabled !== false };
  });
}

const sameKey = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function listJson(
  args: ToolArgs,
  list: ListName,
  saved: KeyValueEntry[],
  inputs: Record<string, string>,
  known: readonly string[],
): string | null {
  const next = readList(args, list);
  if (!next) return null;
  return JSON.stringify(
    next.map((row, i) => {
      if (row.value === ASK) return { ...row, value: typedInput(inputs, `${list}.${i}`) };
      if (row.value.includes(MASK)) {
        const before = saved.filter((r) => sameKey(r.key, row.key));
        const now = next.filter((r) => sameKey(r.key, row.key));
        if (before.length === 0 || before.length !== now.length) {
          throw new Error(
            `${MASK} stands for a hidden value, and there is none saved for the ${LISTS[list]} "${row.key}". Use {{VARIABLE}} or "${ASK}".`,
          );
        }
        const old = before[now.indexOf(row)].value;
        return { ...row, value: unmaskValue(row.key, row.value, old, known) };
      }
      // What is in a form is the content of the request, like any other body.
      if (list !== "form" && isSecretValue(row.key, row.value)) {
        throw new SecretError(
          `The ${LISTS[list]} "${row.key}" is a secret. Use {{VARIABLE}}, or "${ASK}" to let the user type it.`,
        );
      }
      return row;
    }),
  );
}

function authPatch(
  auth: Record<string, unknown> | null,
  current: ApiRequestRow,
  inputs: Record<string, string>,
  known: readonly string[],
): RequestPatch {
  if (!auth) return { auth_type: "none" };
  const { type = current.auth_type, ...fields } = auth;
  if (!Object.prototype.hasOwnProperty.call(DEFAULT_AUTH, String(type))) {
    throw new Error(`auth.type must be one of: ${Object.keys(DEFAULT_AUTH).join(", ")}`);
  }
  const defaults = DEFAULT_AUTH[type as AuthType];
  if (Object.keys(fields).length === 0) return { auth_type: type as string };
  if (!defaults) throw new Error("Set auth.type to bearer, basic, api_key, or oauth2.");

  const config: Record<string, unknown> = {
    ...(parseAuth({ ...current, auth_type: type as string }) ?? defaults),
  };
  for (const [field, given] of Object.entries(fields)) {
    if (!(field in defaults) || field === "grant_type") {
      throw new Error(`auth.${field} doesn't belong to ${type} authentication.`);
    }
    const value = given ?? "";
    if (typeof value !== "string") throw new Error(`auth.${field} must be of type string`);
    if (field === "add_to" && value !== "header" && value !== "query") {
      throw new Error("auth.add_to must be header or query.");
    }
    const saved = String(config[field] ?? "");
    if (value === ASK) config[field] = typedInput(inputs, `auth.${field}`);
    else if (value === MASK) {
      if (!saved) throw new Error(`There is no saved auth.${field} to keep.`);
    } else if (value.includes(MASK)) config[field] = unmaskText(value, saved, known);
    else if (value && !isReference(value) && AUTH_SECRETS.includes(field)) {
      throw new SecretError(
        `auth.${field} is a secret. Use {{VARIABLE}}, or "${ASK}" to let the user type it.`,
      );
    } else if (field === "username" && looksLikeToken(value)) {
      throw new SecretError("auth.username looks like a secret key. Save it with save_api_variables, and use {{NAME}}.");
    } else config[field] = value;
  }
  return { auth_type: type as string, auth_config: JSON.stringify(config) };
}

const isJson = (text: string) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

function bodyPatch(
  args: ToolArgs,
  current: ApiRequestRow,
  inputs: Record<string, string>,
  known: readonly string[],
): RequestPatch {
  const { body, form } = args;
  if (body === undefined && form === undefined && args.body_type === undefined) return {};
  if (typeof body === "string" && form) throw new Error("Pass either body or form, not both.");
  const saved = parseBodyType(current.body_type);
  const type =
    args.body_type !== undefined
      ? parseBodyType(args.body_type)
      : form
        ? isFormBody(saved)
          ? saved
          : "urlencoded"
        : typeof body === "string" && (saved === "none" || isFormBody(saved))
          ? isJson(body)
            ? "json"
            : "raw"
          : saved;
  if (form && !isFormBody(type)) throw new Error("form needs body_type form_data or urlencoded.");
  if (typeof body === "string" && type !== "json" && type !== "raw") {
    throw new Error("body needs body_type json or raw. Use form for form fields.");
  }

  const patch: RequestPatch = { body_type: type };
  if (form) {
    const rows = isFormBody(saved) ? parseRows(current.body_content) : [];
    patch.body_content = listJson(args, "form", rows, inputs, known);
  } else if (typeof body === "string") {
    if (body.includes(ASK)) {
      throw new Error(`"${ASK}" doesn't work inside a body. Use a secret variable as {{NAME}}.`);
    }
    const old = isFormBody(saved) ? "" : (current.body_content ?? "");
    patch.body_content = unmaskText(body, old, known) || null;
  } else if (body === null || form === null) patch.body_content = null;
  return patch;
}

function curlPatch(command: string): { patch: RequestPatch; options: Partial<SendOptions>; warnings: string[] } {
  if (command.includes(MASK)) {
    throw new Error(`The cURL command has "${MASK}" where a secret should be. Ask the user for the original.`);
  }
  const { request, disableSslVerify, timeoutSeconds, warnings } = parseCurl(command);
  return {
    patch: request,
    options: {
      ...(disableSslVerify && { disableSslVerify }),
      ...(timeoutSeconds && { timeoutSeconds: Math.min(timeoutSeconds, MAX_TIMEOUT) }),
    },
    warnings,
  };
}

/** What these arguments change in a request. Only has the fields that were passed. */
export function requestPatch(
  args: ToolArgs,
  current: ApiRequestRow,
  inputs: Record<string, string>,
  known: readonly string[],
): { patch: RequestPatch; options: Partial<SendOptions>; warnings: string[] } {
  const imported = args.curl
    ? curlPatch(args.curl)
    : { patch: {}, options: {}, warnings: [] };
  const base: ApiRequestRow = { ...current, ...imported.patch };
  const patch: RequestPatch = { ...imported.patch };
  const options: Partial<SendOptions> = { ...imported.options };

  if (args.method === null) throw new Error("method can't be empty.");
  if (args.method !== undefined) patch.method = args.method;
  if (args.url !== undefined) {
    const url = args.url ?? "";
    if (url.includes(ASK)) {
      throw new Error(`"${ASK}" doesn't work inside a URL. Use params, or a secret variable as {{NAME}}.`);
    }
    patch.url = unmaskText(url, base.url, known);
  }
  for (const list of ["headers", "params"] as const) {
    if (args[list] !== undefined) {
      patch[list] = listJson(args, list, parseRows(base[list]), inputs, known);
    }
  }
  Object.assign(patch, bodyPatch(args, base, inputs, known));
  if (args.auth !== undefined) Object.assign(patch, authPatch(args.auth, base, inputs, known));

  if (args.timeout_seconds !== undefined) {
    const seconds = args.timeout_seconds ?? 30;
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_TIMEOUT) {
      throw new Error(`timeout_seconds must be a whole number from 1 to ${MAX_TIMEOUT}.`);
    }
    options.timeoutSeconds = seconds;
  }
  if (args.verify_tls !== undefined) options.disableSslVerify = args.verify_tls === false;
  return { patch, options, warnings: imported.warnings };
}

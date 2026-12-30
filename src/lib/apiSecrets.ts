import type { OwnedVariable } from "@/db/queries/api";
import { isFormBody, parseAuth, parseBodyType, parseRows } from "@/lib/apiRequest";
import { splitVariables } from "@/lib/apiVariables";
import type { CurlRequest } from "@/lib/curlExporter";

// Keeps secrets of the API client out of what the AI assistant gets to see.

/** Shown instead of a secret. Sending it back means "keep what is there". */
export const MASK = "(set)";

/** Fields of auth settings that hold a secret */
export const AUTH_SECRETS: readonly string[] = [
  "token",
  "password",
  "value",
  "client_secret",
  "cached_token",
];

// ─── Recognizing secrets ─────────────────────────────────────────────

const SECRET_NAME =
  /password|passwd|passphrase|passcode|secret|credential|cookie|authorization|api_?key|(^|_)(pwd|pass|pin|auth|jwt|bearer|otp|totp|signature|sig|session|session_?id|sid|csrf|xsrf|[a-z0-9]*tokens?)(_|$)|(^|_)(access|private|secret|auth|encryption|signing|subscription|master|service|client|app|account|license)_?keys?(_|$)/;
/** What a setting about a secret ends with, such as `token_type` */
const ABOUT_SECRET =
  /_(type|url|uri|endpoint|method|name|enabled|required|count|limit|status|field|header|length|usage|used|expires|expires_in|expires_at|expiry|expiration|ttl)$/;
/** Numbers with these names are counts, such as `max_tokens` */
const COUNT_NAME = /(^|_)tokens$/;

const normalize = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");

export function isSecretName(name: string): boolean {
  const normalized = normalize(name);
  return SECRET_NAME.test(normalized) && !ABOUT_SECRET.test(normalized);
}

const TOKENS =
  /\beyJ[\w-]{8,}\.[\w-]{8,}(?:\.[\w-]*)?|\bgh[pousr]_\w{20,}|\bgithub_pat_\w{20,}|\bglpat-[\w-]{16,}|\b[srp]k-[\w-]{16,}|\b[srp]k_(?:live|test)_\w{10,}|\bwhsec_[\w+/=]{16,}|\bxox[a-z]-[\w-]{10,}|\bAKIA[0-9A-Z]{16}\b|\bAIza[\w-]{30,}|\bya29\.[\w-]{10,}|\bnpm_\w{30,}/g;

/** Whether a value on its own is a key or token, judging by its shape. */
export function looksLikeToken(value: string): boolean {
  const text = value.trim();
  if (text.search(TOKENS) !== -1) return true;
  if (/^[\da-f]{32,}$/i.test(text)) return true;
  if (!/^[\w+/=-]{20,}$/.test(text) || !/\d/.test(text)) return false;
  // UUIDs and slugs are ids, not secrets.
  return (/[a-z]/.test(text) && /[A-Z]/.test(text)) || (/^[a-z\d]{24,}$/i.test(text) && /\d.*\d.*\d/.test(text));
}

/** Whether a value only names variables, such as `Bearer {{TOKEN}}`. */
export function isReference(value: string): boolean {
  if (!value.includes("{{")) return false;
  const rest = value.replace(/\{\{([^{}]+)\}\}/g, (match, name: string) =>
    /^[\w .-]{1,64}$/.test(name) && !looksLikeToken(name) ? "" : match,
  );
  return /^\s*((bearer|basic|token|apikey|digest)\b)?[\s:]*$/i.test(rest);
}

function isSecretPair(name: string, value: string): boolean {
  if (!value || isReference(value) || !isSecretName(name)) return false;
  return !(COUNT_NAME.test(normalize(name)) && /^-?[\d.]+$/.test(value));
}

/** Whether the value of a header, parameter, or field is a secret as a whole. */
export const isSecretValue = (name: string, value: string): boolean =>
  !!value && !isReference(value) && (isSecretPair(name, value) || looksLikeToken(value));

// ─── Finding secrets in text ─────────────────────────────────────────

interface Span {
  start: number;
  end: number;
  /** What the value is named, and how, when that is why it is hidden */
  field?: string;
}

/** Each matches what comes before the value, its name, and the value. */
const NAMED_VALUES = [
  // JSON, also when the text ends inside the value
  /("([^"\\]{1,100})"\s*:\s*")([^"\\]*(?:\\[^][^"\\]*)*)/g,
  /("([^"\\]{1,100})"\s*:\s*)(-?\d[\d.]*)/g,
  // JSON inside a JSON string
  /(\\"([^"\\]{1,100})\\"\s*:\s*\\")((?:(?!\\")[^])*)/g,
  // Queries, forms, and settings
  /((?:^|[?&#;,\s"'\\])([\w.\-[\]%]{1,60})=)([^&\s"'<>#;]+)/g,
  /((?:^|[\s,;<])([\w.-]{1,60})\s?=\s?")([^"]*)/g,
  /((?:^|[\s,;<])([\w.-]{1,60})\s?=\s?')([^']*)/g,
  // Headers and YAML
  /((?:^|\n)[ \t>*-]{0,20}([\w-]{1,60}):[ \t]{1,20})([^\r\n]+)/g,
  // XML
  /(<([\w:.-]{1,60})(?:\s[^<>]{0,300})?>)([^<]+)/g,
];
const SECRET_CONTAINER = /cookie|credential|secret|token|password|authorization|api_?key/;
const PRIVATE_KEY =
  /-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----[^]*?(?:-----END [A-Z ]{0,30}PRIVATE KEY-----|$)/g;
const CREDENTIAL_LINK = /\{\{\s*CRED:[^}]*\}\}/g;

/** The strings inside a JSON list or object, which can be cut off. */
function stringsInside(text: string, open: number): { spans: Span[]; end: number } {
  const spans: Span[] = [];
  const token = /"([^"\\]*(?:\\[^][^"\\]*)*)"?(\s*:)?|[[\]{}]/g;
  token.lastIndex = open;
  let depth = 0;
  for (let match = token.exec(text); match; match = token.exec(text)) {
    const [whole, value, colon] = match;
    if (value !== undefined) {
      if (value && !colon) {
        spans.push({ start: match.index + 1, end: match.index + 1 + value.length });
      }
    } else if (whole === "[" || whole === "{") depth++;
    else if (--depth === 0) return { spans, end: token.lastIndex };
  }
  return { spans, end: text.length };
}

/** A secret as it can appear in a URL, in JSON, and in a Basic header */
function* writtenForms(secret: string) {
  yield secret;
  yield encodeURIComponent(secret.replace(/[\uD800-\uDFFF]/g, ""));
  yield new URLSearchParams({ "": secret }).toString().slice(1);
  yield JSON.stringify(secret).slice(1, -1);
}

function knownSpans(text: string, known: readonly string[]): Span[] {
  const spans: Span[] = [];
  for (const secret of known) {
    for (const form of new Set(writtenForms(secret))) {
      if (!form) continue;
      for (let at = text.indexOf(form); at !== -1; at = text.indexOf(form, at + form.length)) {
        spans.push({ start: at, end: at + form.length });
      }
    }
  }
  return spans;
}

function textSpans(text: string, known: readonly string[]): Span[] {
  const spans = knownSpans(text, known);
  const add = (start: number, value: string, field?: string) => {
    if (value && !isReference(value)) spans.push({ start, end: start + value.length, field });
  };
  for (const pattern of [TOKENS, PRIVATE_KEY, CREDENTIAL_LINK]) {
    for (const match of text.matchAll(pattern)) {
      spans.push({ start: match.index!, end: match.index! + match[0].length });
    }
  }
  for (const [i, pattern] of NAMED_VALUES.entries()) {
    for (const match of text.matchAll(pattern)) {
      const [, before, name, value] = match;
      if (isSecretPair(name, value)) add(match.index! + before.length, value, `${i} ${name}`);
    }
  }
  let scanned = 0;
  for (const match of text.matchAll(/"([^"\\]{1,100})"\s*:\s*[[{]/g)) {
    if (match.index! < scanned || !SECRET_CONTAINER.test(normalize(match[1]))) continue;
    const inside = stringsInside(text, match.index! + match[0].length - 1);
    for (const { start, end } of inside.spans) add(start, text.slice(start, end), `in ${match[1]}`);
    scanned = inside.end;
  }
  for (const match of text.matchAll(/(\b(?:bearer|basic)\s{1,5})([\w.~+/=-]{8,})/gi)) {
    // Not in a sentence, such as "Bearer authentication"
    if (match[2].length >= 16 || /[\d=+_]|[a-z][A-Z]/.test(match[2])) {
      add(match.index! + match[1].length, match[2]);
    }
  }
  for (const match of text.matchAll(/(:\/\/[^\s/:@"'<>?#]{0,200}:)([^\s/@"'<>]{1,500})@/g)) {
    add(match.index! + match[1].length, match[2], "login");
  }
  return merge(spans);
}

function merge(spans: Span[]): Span[] {
  spans.sort((a, b) => a.start - b.start);
  const merged: Span[] = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last && span.start < last.end) {
      last.end = Math.max(last.end, span.end);
      last.field ??= span.field;
    } else merged.push({ ...span });
  }
  return merged;
}

const valueSpans = (name: string, value: string, known: readonly string[]): Span[] =>
  isSecretValue(name, value)
    ? [{ start: 0, end: value.length, field: isSecretPair(name, value) ? "whole" : undefined }]
    : textSpans(value, known);

function replaceSpans(text: string, spans: Span[]): string {
  if (spans.length === 0) return text;
  let result = "";
  let at = 0;
  for (const { start, end } of spans) {
    result += text.slice(at, start) + MASK;
    at = end;
  }
  return result + text.slice(at);
}

// ─── Hiding ──────────────────────────────────────────────────────────

/** Text without its secrets. `known` are values to hide wherever they are. */
export const maskText = (text: string, known: readonly string[]): string =>
  replaceSpans(text, textSpans(text, known));

/** Text without exactly these values. Everything else stays, whatever it looks like. */
export const hideValues = (text: string, known: readonly string[]): string =>
  replaceSpans(text, merge(knownSpans(text, known)));

/** The value of a header, parameter, or form field, without its secrets. */
export const maskValue = (name: string, value: string, known: readonly string[]): string =>
  replaceSpans(value, valueSpans(name, value, known));

/** A request without its secrets. Its type stays the same, so it can be exported. */
export function maskRequest<T extends CurlRequest>(request: T, known: readonly string[]): T {
  const maskRows = (json: string | null) =>
    json &&
    JSON.stringify(
      parseRows(json).map((r) => ({
        ...r,
        key: maskText(r.key, known),
        value: maskValue(r.key, r.value, known),
      })),
    );
  const auth = parseAuth(request);
  const hidden =
    auth &&
    Object.fromEntries(
      Object.entries(auth)
        .filter(([, value]) => value !== undefined)
        .map(([field, value]) => [field, maskAuthField(field, String(value), known)]),
    );
  return {
    ...request,
    url: maskText(request.url, known),
    headers: maskRows(request.headers),
    params: maskRows(request.params),
    body_content: isFormBody(parseBodyType(request.body_type))
      ? maskRows(request.body_content)
      : request.body_content && maskText(request.body_content, known),
    auth_config: hidden && JSON.stringify(hidden),
  };
}

export function maskAuthField(field: string, value: string, known: readonly string[]): string {
  if (field === "type") return value;
  if (AUTH_SECRETS.includes(field)) return !value || isReference(value) ? value : MASK;
  return looksLikeToken(value) ? MASK : maskText(value, known);
}

// ─── Putting secrets back ────────────────────────────────────────────

const LOST =
  `${MASK} stands for a hidden value, and it only works in the field that value came from. ` +
  "Keep that field as it is, or use a secret variable as {{NAME}} instead.";

type Segment = string | { frame: Frame; index: number };
interface Frame {
  isArray: boolean;
  /** Of the current item, which is how many there are once it is read */
  index: number;
  key: string | null;
  path: Segment[];
}
interface Leaf extends Span {
  path: Segment[];
}

/**
 * The values in JSON and where they belong. Null when it is not JSON. Values
 * without quotes can be anything, such as `{{NAME}}` or a mask.
 */
function jsonLeaves(text: string): Leaf[] | null {
  if (!/^\s*[[{]/.test(text)) return null;
  const leaves: Leaf[] = [];
  const stack: Frame[] = [];
  let closed = false;
  const tokens = /"[^"\\]*(?:\\[^][^"\\]*)*"|\{\{[^{}]*\}\}|[[\]{},:]|[^\s"[\]{},:]+/g;
  for (const { 0: token, index: start } of text.matchAll(tokens)) {
    if (closed) return null;
    const frame = stack[stack.length - 1] as Frame | undefined;
    const isKey = !!frame && !frame.isArray && frame.key === null;
    const path = (): Segment[] =>
      frame ? [...frame.path, frame.isArray ? { frame, index: frame.index } : frame.key!] : [];
    if (token === "[" || token === "{") {
      if (isKey) return null;
      stack.push({ isArray: token === "[", index: 0, key: null, path: path() });
    } else if (!frame) return null;
    else if (token === "]" || token === "}") {
      stack.pop();
      closed = stack.length === 0;
    } else if (token === ",") {
      frame.index++;
      frame.key = null;
    } else if (token === ":") continue;
    else if (isKey) frame.key = token;
    else {
      const quote = token[0] === '"' ? 1 : 0;
      leaves.push({ start: start! + quote, end: start! + token.length - quote, path: path() });
    }
  }
  return closed ? leaves : null;
}

/** The last word before a position: the name of the value there */
const nameBefore = (text: string) => text.slice(-120).match(/([\w-]+)[^\w]*$/)?.[1] ?? "";

/** Names the field that each of these parts of a text is in. */
function fieldsOf(text: string, parts: Span[]): string[] {
  const leaves = jsonLeaves(text);
  let masked = "";
  let at = 0;
  return parts.map(({ start, end, field }) => {
    masked += text.slice(at, start);
    // Marked, so that a value found by its name can't move to where it has none
    let name = field ?? `after ${nameBefore(masked)}`;
    masked += MASK;
    at = end;
    if (!leaves) return name;
    const leaf = leaves.find((l) => l.start <= start && end <= l.end);
    if (!leaf) return "a key";
    if (leaf.start === start && leaf.end === end) name = "";
    // With another number of items, an index can mean another item.
    const path = leaf.path.map((s) =>
      typeof s === "string" ? s : `${s.index}/${s.frame.index + 1}`,
    );
    return JSON.stringify([path, name]);
  });
}

function restore(text: string, saved: string, find: (text: string) => Span[]): string {
  if (!text.includes(MASK)) return text;
  const hidden = new Map<string, string[]>();
  const spans = find(saved);
  fieldsOf(saved, spans).forEach((field, i) => {
    const value = saved.slice(spans[i].start, spans[i].end);
    hidden.set(field, [...(hidden.get(field) ?? []), value]);
  });

  const found = find(text);
  const wanted: Span[] = [];
  for (let start = text.indexOf(MASK); start !== -1; ) {
    const end = start + MASK.length;
    const around = found.find((s) => s.start < end && start < s.end);
    if (around && (around.start !== start || around.end !== end)) throw new Error(LOST);
    wanted.push({ start, end, field: around?.field });
    start = text.indexOf(MASK, end);
  }
  const fields = fieldsOf(text, wanted);

  let result = "";
  let at = 0;
  const restored = wanted.map(({ start, end }, i) => {
    const values = hidden.get(fields[i]) ?? [];
    const count = fields.filter((f) => f === fields[i]).length;
    // With one more or one less of them, the values could end up in the wrong place.
    if (count > values.length || (count < values.length && new Set(values).size > 1)) {
      throw new Error(LOST);
    }
    result += text.slice(at, start);
    const from = result.length;
    result += values[fields.slice(0, i).filter((f) => f === fields[i]).length];
    at = end;
    return { start: from, end: result.length };
  });
  result += text.slice(at);

  // Whatever happened to the text, what was hidden has to stay hidden.
  const stillHidden = find(result);
  for (const { start, end } of restored) {
    if (!stillHidden.some((s) => s.start <= start && end <= s.end)) throw new Error(LOST);
  }
  return result;
}

/** Undo `maskText` in text that was edited since. Throws when it can't tell what goes where. */
export const unmaskText = (text: string, saved: string, known: readonly string[]): string =>
  restore(text, saved, (t) => textSpans(t, known));

export const unmaskValue = (
  name: string,
  value: string,
  saved: string,
  known: readonly string[],
): string => restore(value, saved, (t) => valueSpans(name, t, known));

// ─── Known secrets ───────────────────────────────────────────────────

/** Shorter ones are in too many other words. */
const SHORTEST_SECRET = 4;

export type SecretFields = Omit<CurlRequest, "method">;

/** The secret values of a request, and the variables it uses as a secret. */
function secretsOfRequest(request: SecretFields, withBody: boolean) {
  const isForm = isFormBody(parseBodyType(request.body_type));
  const rows = [
    ...parseRows(request.headers),
    ...parseRows(request.params),
    ...(withBody && isForm ? parseRows(request.body_content) : []),
  ];
  const texts = rows.filter((row) => isSecretName(row.key)).map((row) => row.value);
  const free = [request.url];
  if (withBody && !isForm && request.body_content) free.push(request.body_content);
  for (const text of free) {
    for (const { start, end } of textSpans(text, [])) {
      const value = text.slice(start, end);
      texts.push(value, asUsed(value));
    }
  }
  const auth = parseAuth(request);
  for (const [field, value] of Object.entries(auth ?? {})) {
    if (AUTH_SECRETS.includes(field) && value) texts.push(value);
  }
  const values: string[] = [];
  const names: string[] = [];
  for (const text of texts) {
    if (text.includes("{{")) {
      for (const { name } of splitVariables(text)) if (name) names.push(name);
    } else {
      values.push(text, text.replace(/^(bearer|basic|token)\s+/i, ""));
    }
  }
  if (auth?.type === "basic" && !`${auth.username}${auth.password}`.includes("{{")) {
    const bytes = new TextEncoder().encode(`${auth.username}:${auth.password}`);
    values.push(btoa(String.fromCharCode(...bytes)));
  }
  return { values, names };
}

/** A value from inside JSON or a URL as it is used */
function asUsed(value: string): string {
  try {
    return value.includes("\\") ? JSON.parse(`"${value}"`) : decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Whether something in a request has to stay between the user and the server. */
export function hasSecrets(
  request: SecretFields,
  variables: OwnedVariable[],
  isSecret: KnownSecrets["isSecret"],
): boolean {
  const { values, names } = secretsOfRequest(request, true);
  // Without authentication, the settings that were used before stay saved.
  let auth: Record<string, unknown> | null = null;
  try {
    auth = JSON.parse(request.auth_config ?? "null");
  } catch {
    // Not used either
  }
  if (values.some(Boolean) || names.length > 0 || AUTH_SECRETS.some((f) => auth?.[f])) return true;
  const secret = new Set(variables.filter(isSecret).map((v) => v.var_key));
  return splitVariables(textOfRequest(request)).some(
    ({ name }) => name && (name.startsWith("CRED:") || secret.has(name)),
  );
}

/** All text of a request that variables work in */
export const textOfRequest = (request: Omit<SecretFields, "body_type" | "auth_type">): string =>
  [request.url, request.headers, request.params, request.body_content, request.auth_config].join("\n");

export interface KnownSecrets {
  /** Values to hide wherever they are */
  values: string[];
  isSecret: (variable: OwnedVariable) => boolean;
}

/**
 * Everything in the API client that is known to be secret, except for linked
 * credentials. Secrets in a body only count for the requests in `current`:
 * example values such as "string" would hide too much elsewhere.
 */
export function collectSecrets(
  variables: OwnedVariable[],
  requests: SecretFields[],
  current: SecretFields[],
): KnownSecrets {
  const found = [
    ...requests.map((r) => secretsOfRequest(r, false)),
    ...current.map((r) => secretsOfRequest(r, true)),
  ];
  const names = new Set(found.flatMap((f) => f.names));
  const isSecret = (v: OwnedVariable) =>
    v.is_secret === 1 ||
    !!v.credential_field ||
    names.has(v.var_key) ||
    isSecretValue(v.var_key, v.plain_value ?? "");
  const values = new Set([
    ...found.flatMap((f) => f.values),
    ...variables.filter(isSecret).map((v) => v.plain_value ?? ""),
  ]);
  return { values: [...values].filter((v) => v.length >= SHORTEST_SECRET), isSecret };
}

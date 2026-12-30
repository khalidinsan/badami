// ─── cURL Command Generator ──────────────────────────────────────────

import {
  isFormBody,
  parseAuth,
  parseBodyType,
  parseRows,
} from "@/lib/apiRequest";
import { splitVariables } from "@/lib/apiVariables";
import type { ApiRequestRow } from "@/types/db";

export type CurlRequest = Pick<
  ApiRequestRow,
  | "method"
  | "url"
  | "headers"
  | "params"
  | "body_type"
  | "body_content"
  | "auth_type"
  | "auth_config"
>;

function shellEscape(s: string): string {
  if (s && !/[^a-zA-Z0-9_./:@%+=,-]/.test(s)) return s;
  return "'" + s.replace(/'/g, "'\\''") + "'";
}

/** Percent-encode text, except for the `{{NAME}}` parts the user has to fill in. */
function encode(s: string): string {
  return splitVariables(s)
    .map(({ text, name }) => (name ? text : encodeURIComponent(text)))
    .join("");
}

/** Add parameters to a URL that can have some already, and a fragment. */
export function appendQuery(url: string, rows: { key: string; value: string }[]): string {
  if (rows.length === 0) return url;
  const hashAt = url.indexOf("#");
  const base = hashAt === -1 ? url : url.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : url.slice(hashAt);
  const query = rows.map((r) => `${encode(r.key)}=${encode(r.value)}`).join("&");
  const separator = !base.includes("?") ? "?" : /[?&]$/.test(base) ? "" : "&";
  return base + separator + query + hash;
}

/**
 * Generate a cURL command that sends the same request as the app.
 * Variables stay as `{{NAME}}`. Linked credentials are masked as `***`.
 */
export function generateCurl(request: CurlRequest, insecure = false): string {
  const enabled = (json: string | null) => parseRows(json).filter((r) => r.enabled && r.key.trim());
  const bodyType = parseBodyType(request.body_type);
  const auth = parseAuth(request);
  const params = enabled(request.params);
  let headers = enabled(request.headers);

  const setHeader = (key: string, value: string) => {
    headers = headers.filter((h) => h.key.trim().toLowerCase() !== key.toLowerCase());
    headers.push({ key, value, enabled: true });
  };
  let user: string | null = null;
  switch (auth?.type) {
    case "bearer":
      if (auth.token) setHeader("Authorization", `Bearer ${auth.token}`);
      break;
    case "oauth2":
      if (auth.cached_token) setHeader("Authorization", `Bearer ${auth.cached_token}`);
      break;
    case "basic":
      if (!auth.username && !auth.password) break;
      user = `${auth.username}:${auth.password}`;
      headers = headers.filter((h) => h.key.trim().toLowerCase() !== "authorization");
      break;
    case "api_key":
      if (!auth.key) break;
      if (auth.add_to === "query") params.push({ key: auth.key, value: auth.value, enabled: true });
      else setHeader(auth.key, auth.value);
      break;
  }

  const body: string[] = [];
  const hasContentType = headers.some((h) => h.key.trim().toLowerCase() === "content-type");
  if (isFormBody(bodyType)) {
    for (const row of enabled(request.body_content)) {
      body.push(
        bodyType === "form_data"
          ? `--form-string ${shellEscape(`${row.key}=${row.value}`)}`
          : `--data-urlencode ${shellEscape(`${encode(row.key)}=${row.value}`)}`,
      );
    }
    // curl sets it, with the boundary of the parts.
    if (bodyType === "form_data") {
      headers = headers.filter((h) => h.key.trim().toLowerCase() !== "content-type");
    }
  } else if (bodyType !== "none" && request.body_content) {
    if (!hasContentType) {
      // An empty one stops curl from claiming that the body is a form.
      body.push(`-H ${bodyType === "json" ? "'Content-Type: application/json'" : "'Content-Type:'"}`);
    }
    body.push(`--data-raw ${shellEscape(request.body_content)}`);
  }

  const url = appendQuery(request.url, params);
  const parts = ["curl"];
  if (insecure) parts.push("-k");
  // Without it, curl reads brackets and braces in the URL as a pattern.
  if (/[[\]{}]/.test(url)) parts.push("-g");
  if (request.method === "HEAD" && body.length === 0) parts.push("-I");
  else if (request.method !== "GET" || body.length > 0) parts.push(`-X ${request.method}`);
  parts.push(shellEscape(url));
  if (user !== null) parts.push(`-u ${shellEscape(user)}`);
  for (const h of headers) parts.push(`-H ${shellEscape(`${h.key}: ${h.value}`)}`);
  parts.push(...body);
  return maskCredentials(parts.join(" \\\n  "));
}

function maskCredentials(s: string): string {
  return s.replace(/\{\{CRED:[^}]+\}\}/g, "***");
}

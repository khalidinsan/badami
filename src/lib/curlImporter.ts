import type { CurlRequest } from "@/lib/curlExporter";
import { HTTP_METHODS, type AuthConfig, type KeyValueEntry } from "@/types/api";

export interface ParsedCurl {
  request: CurlRequest;
  disableSslVerify: boolean;
  timeoutSeconds: number | null;
  /** What the command has that could not be imported */
  warnings: string[];
}

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", f: "\f", v: "\v", e: "\x1b" };

/** Split a command into its arguments, as a shell does. */
function splitArguments(command: string): string[] {
  const args: string[] = [];
  let current: string | null = null;
  let i = 0;
  const add = (text: string) => (current = (current ?? "") + text);
  const unclosed = () => new Error("The cURL command has a quote that is never closed.");

  while (i < command.length) {
    const char = command[i];
    if (/\s/.test(char)) {
      if (current !== null) args.push(current);
      current = null;
      i++;
    } else if (char === "\\") {
      const newline = command.slice(i + 1).match(/^\r?\n/);
      if (!newline) add(command[i + 1] ?? "");
      i += 1 + (newline?.[0].length ?? 1);
    } else if (char === "'") {
      const end = command.indexOf("'", i + 1);
      if (end === -1) throw unclosed();
      add(command.slice(i + 1, end));
      i = end + 1;
    } else if (command.startsWith("$'", i)) {
      const body = command.slice(i + 2).match(/^((?:[^'\\]|\\[^])*)'/)?.[1];
      if (body === undefined) throw unclosed();
      add(
        body.replace(
          /\\(?:x([\da-f]{1,2})|u([\da-f]{1,4})|([^]))/gi,
          (_, hex, unicode, char) =>
            hex || unicode
              ? String.fromCharCode(parseInt(hex ?? unicode, 16))
              : (ESCAPES[char] ?? char),
        ),
      );
      i += body.length + 3;
    } else if (char === '"') {
      add("");
      for (i++; command[i] !== '"'; i++) {
        if (i >= command.length) throw unclosed();
        if (command[i] === "\\" && /["\\$`\n]/.test(command[i + 1] ?? "")) {
          i++;
          if (command[i] === "\n") continue;
        }
        add(command[i]);
      }
      i++;
    } else {
      add(char);
      i++;
    }
  }
  if (current !== null) args.push(current);
  return args;
}

/** Short options that take a value, by the name used below */
const SHORT: Record<string, string> = {
  X: "request", H: "header", d: "data", F: "form", u: "user", A: "user-agent", e: "referer",
  b: "cookie", m: "max-time", o: "output", w: "write-out", x: "proxy", c: "cookie-jar",
  T: "upload-file", E: "cert", U: "proxy-user", r: "range", D: "dump-header", K: "config",
};
const LONG_WITH_VALUE = new Set([
  ...Object.values(SHORT),
  "url", "data-raw", "data-binary", "data-ascii", "data-urlencode", "json", "form-string",
  "oauth2-bearer", "connect-timeout", "retry", "retry-delay", "retry-max-time", "max-redirs",
  "resolve", "cacert", "capath", "key", "cert-type", "key-type", "ciphers", "interface", "noproxy",
  "limit-rate", "aws-sigv4", "unix-socket", "connect-to", "tls-max", "proto", "stderr", "trace",
]);
/** They change what is sent, so leaving them out is worth a warning. */
const UNSUPPORTED = new Set([
  "proxy", "upload-file", "cert", "key", "proxy-user", "range", "config", "resolve", "connect-to",
  "aws-sigv4", "unix-socket", "cacert", "digest", "ntlm", "negotiate",
]);

const decode = (text: string) => {
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return text;
  }
};

/** Read a cURL command, without sending or saving anything. Throws when it is not one. */
export function parseCurl(command: string): ParsedCurl {
  const args = splitArguments(command.trim());
  if (args[0] === "$") args.shift();
  if (!/^(.*\/)?curl(\.exe)?$/.test(args[0] ?? "")) {
    throw new Error("This is not a cURL command. It has to start with curl.");
  }

  let method = "";
  let url = "";
  let disableSslVerify = false;
  let timeoutSeconds: number | null = null;
  let auth: AuthConfig | null = null;
  let asQuery = false;
  let isJson = false;
  let headers: KeyValueEntry[] = [];
  const data: string[] = [];
  const form: KeyValueEntry[] = [];
  const warnings: string[] = [];
  const header = (key: string, value: string) => headers.push({ key, value, enabled: true });
  const headerValue = (key: string) =>
    headers.find((h) => h.key.toLowerCase() === key)?.value ?? null;

  const option = (name: string, value: string) => {
    if (UNSUPPORTED.has(name)) warnings.push(`--${name} isn't supported`);
    if (name === "json") isJson = true;
    switch (name) {
      case "request":
        method = value.toUpperCase();
        break;
      case "url":
        if (url) warnings.push("Only the first URL is imported");
        else url = value;
        break;
      case "header": {
        const colon = value.indexOf(":");
        // `X-Empty;` sends a header without a value.
        if (colon === -1) header(value.replace(/;$/, "").trim(), "");
        else header(value.slice(0, colon).trim(), value.slice(colon + 1).trim());
        break;
      }
      case "json":
      case "data":
      case "data-ascii":
      case "data-binary":
        if (value.startsWith("@")) warnings.push(`The body in the file ${value.slice(1)} isn't read`);
        else data.push(value);
        break;
      case "data-raw":
        data.push(value);
        break;
      case "data-urlencode": {
        const [, key, text] = value.match(/^([^=@]*)=([^]*)$/) ?? [null, null, value];
        if (key === null && value.includes("@")) {
          warnings.push(`The body in the file ${value.split("@")[1]} isn't read`);
        } else data.push((key ? `${key}=` : "") + encodeURIComponent(text));
        break;
      }
      case "form":
      case "form-string": {
        const equals = value.indexOf("=");
        const key = value.slice(0, equals);
        const text = value.slice(equals + 1);
        if (equals === -1) throw new Error(`The form field "${value}" has no "=".`);
        if (name === "form" && /^[@<]/.test(text)) {
          warnings.push(`The form field "${key}" is a file, and files aren't supported`);
        } else form.push({ key, value: text, enabled: true });
        break;
      }
      case "user": {
        const [username, ...password] = value.split(":");
        auth = { type: "basic", username, password: password.join(":") };
        break;
      }
      case "oauth2-bearer":
        auth = { type: "bearer", token: value };
        break;
      case "user-agent":
        header("User-Agent", value);
        break;
      case "referer":
        header("Referer", value);
        break;
      case "cookie":
        if (value.includes("=")) header("Cookie", value);
        else warnings.push(`The cookies in the file ${value} aren't read`);
        break;
      case "max-time":
        timeoutSeconds = Math.ceil(Number(value)) || null;
        break;
      case "insecure":
        disableSslVerify = true;
        break;
      case "head":
        method ||= "HEAD";
        break;
      case "get":
        asQuery = true;
        break;
    }
  };

  const FLAGS: Record<string, string> = { k: "insecure", I: "head", G: "get" };
  let onlyUrls = false;
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    const next = () => {
      if (++i >= args.length) throw new Error(`${arg} has no value.`);
      return args[i];
    };
    if (arg === "--") onlyUrls = true;
    else if (onlyUrls || !arg.startsWith("-") || arg === "-") option("url", arg);
    else if (arg.startsWith("--")) {
      const name = arg.slice(2);
      option(name, LONG_WITH_VALUE.has(name) ? next() : "");
    } else {
      for (let at = 1; at < arg.length; at++) {
        const name = SHORT[arg[at]];
        if (!name) option(FLAGS[arg[at]] ?? "", "");
        else {
          option(name, arg.slice(at + 1) || next());
          break;
        }
      }
    }
  }

  if (!url) throw new Error("The cURL command has no URL.");
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(url) && !url.startsWith("{{")) url = `http://${url}`;

  const authorization = headerValue("authorization");
  const bearer = authorization?.match(/^bearer\s+(\S+)$/i);
  if (bearer && !auth) {
    auth = { type: "bearer", token: bearer[1] };
    headers = headers.filter((h) => h.key.toLowerCase() !== "authorization");
  }

  const text = data.join(isJson ? "" : "&");
  let body: Pick<CurlRequest, "body_type" | "body_content"> = { body_type: "none", body_content: null };
  if (asQuery) {
    if (text) url += (url.includes("?") ? "&" : "?") + text;
  } else if (form.length > 0) {
    body = { body_type: "form_data", body_content: JSON.stringify(form) };
    // The one that is sent has the boundary of the parts.
    headers = headers.filter((h) => h.key.toLowerCase() !== "content-type");
  } else if (data.length > 0) {
    if (isJson && !headerValue("accept")) header("Accept", "application/json");
    body = readBody(text, isJson ? "application/json" : headerValue("content-type"));
    if (body.body_type === "raw" && !headerValue("content-type")) {
      header("Content-Type", "application/x-www-form-urlencoded");
    }
    if (body.body_type === "urlencoded") {
      headers = headers.filter((h) => h.key.toLowerCase() !== "content-type");
    }
  }
  // TypeScript doesn't see that `option` sets it.
  const settings = auth as AuthConfig | null;
  method ||= asQuery || body.body_type === "none" ? "GET" : "POST";
  if (!(HTTP_METHODS as string[]).includes(method)) {
    throw new Error(`The method ${method} isn't supported.`);
  }

  return {
    request: {
      method,
      url,
      headers: headers.length > 0 ? JSON.stringify(headers) : null,
      params: null,
      ...body,
      auth_type: settings?.type ?? "none",
      auth_config: settings && JSON.stringify(settings),
    },
    disableSslVerify,
    timeoutSeconds,
    warnings,
  };
}

function readBody(
  text: string,
  contentType: string | null,
): Pick<CurlRequest, "body_type" | "body_content"> {
  if (contentType ? /\bjson\b/i.test(contentType) : /^\s*[[{]/.test(text)) {
    return { body_type: "json", body_content: text };
  }
  const isForm = !contentType || /x-www-form-urlencoded/i.test(contentType);
  const parts = text.split("&").filter(Boolean);
  if (!isForm || parts.some((part) => !part.includes("="))) {
    return { body_type: "raw", body_content: text };
  }
  const rows = parts.map((part) => {
    const equals = part.indexOf("=");
    return { key: decode(part.slice(0, equals)), value: decode(part.slice(equals + 1)), enabled: true };
  });
  return { body_type: "urlencoded", body_content: JSON.stringify(rows) };
}

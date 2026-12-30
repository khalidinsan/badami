/**
 * Pure Local Dev helpers — no Tauri / DOM / Zustand imports.
 *
 * Kept in a dedicated file so unit tests can exercise them without pulling in
 * the full store (which requires the Tauri IPC bridge at import time).
 */

/**
 * Build the browser URL for a site.
 *
 * Mirrors the Local Dev site URL rules: port `80` is elided so a
 * privileged (Mode B) install shows `http://foo.test`, everything else keeps
 * the `:{port}` suffix (Mode A default is `:8080`).
 *
 * The `tld` is used verbatim — it must already be the TLD without a leading
 * dot ("test", not ".test"). No IDN / percent-encoding is applied because
 * Local Dev sites are always ASCII directory names on disk.
 */
export function siteUrl(name: string, tld: string, httpPort: number): string {
  const host = `${name}.${tld}`;
  if (httpPort === 80) return `http://${host}`;
  return `http://${host}:${httpPort}`;
}

/**
 * HTTPS variant used when a site has `BADAMI_SECURED=1` and both cert files
 * on disk. Port `443` is elided like `siteUrl` elides `:80`.
 */
export function siteHttpsUrl(name: string, tld: string, httpsPort: number): string {
  const host = `${name}.${tld}`;
  if (httpsPort === 443) return `https://${host}`;
  return `https://${host}:${httpsPort}`;
}

/** Port from a text field, or null when it is not a whole number from 1 to 65535. */
export function parsePort(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,5}$/.test(trimmed)) return null;
  const port = Number(trimmed);
  return port >= 1 && port <= 65535 ? port : null;
}

/**
 * Domain ending from a text field, without a leading dot, or null when Rust
 * (`validate_tld`) would refuse it.
 */
export function parseTld(text: string): string | null {
  const tld = text.trim().replace(/^\./, "").toLowerCase();
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(tld) ? tld : null;
}

/**
 * Prefix the Rust `open_site_url_at_with_probe` returns when the DNS probe
 * fails and the caller did not pass `force=true`. Must match exactly:
 * `src-tauri/src/commands/local_dev/sites.rs::DNS_UNHEALTHY_PREFIX`.
 */
export const DNS_UNHEALTHY_PREFIX = "DNS_UNHEALTHY:";

/**
 * Pull the human message out of a `DNS_UNHEALTHY: …` error string.
 *
 * Returns `null` when the input is not a DNS-unhealthy error, so the caller
 * can fall through to its generic error path. The returned detail has the
 * prefix and any surrounding whitespace stripped.
 */
export function parseDnsUnhealthyError(err: unknown): string | null {
  const text = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  if (!text) return null;
  if (!text.startsWith(DNS_UNHEALTHY_PREFIX)) return null;
  return text.slice(DNS_UNHEALTHY_PREFIX.length).trim();
}

/**
 * True when the given error carries the DNS-unhealthy prefix. Convenience
 * wrapper so callers can gate without discarding the detail message.
 */
export function isDnsUnhealthyError(err: unknown): boolean {
  return parseDnsUnhealthyError(err) !== null;
}

/** Another program holds the port or socket a service needs. */
export function isPortConflict(reason: string): boolean {
  return /occupied but not owned|address already in use/i.test(reason);
}

export function isMissingConfig(reason: string): boolean {
  return /requires_config missing/i.test(reason);
}

/**
 * Why a service failed, in words for the page and the Island. The supervisor
 * writes for logs; what it isn't known to say is passed on as it is.
 */
export function plainReason(reason: string, port: number | null): string {
  if (isPortConflict(reason)) {
    return port === null
      ? "Another program uses its socket."
      : `Port ${port} is used by another program.`;
  }
  if (isMissingConfig(reason)) return "Its config file is missing.";
  if (/binary missing/i.test(reason)) return "It isn't installed yet.";
  if (/no PHP-FPM available|PHP-FPM socket missing|required PHP-FPM not running/i.test(reason)) {
    return "It needs PHP, and no PHP version is running.";
  }
  if (/privileged port/i.test(reason)) {
    return `Port ${port ?? 80} needs your Mac password, and it wasn't entered.`;
  }
  if (/failed health checks/i.test(reason)) return "It started but didn't answer in time.";
  if (/datadir already in use|possible datadir lock/i.test(reason)) {
    return "Another MariaDB already uses the same database files.";
  }
  const output = /failed to start: ([\s\S]+?) \(startup output from [^)]*\)$/.exec(reason);
  return output ? output[1] : reason;
}

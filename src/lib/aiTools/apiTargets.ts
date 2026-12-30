import type { OwnedVariable } from "@/db/queries/api";
import { parseAuth } from "@/lib/apiRequest";
import { hasSecrets, maskText, type KnownSecrets } from "@/lib/apiSecrets";
import { splitVariables } from "@/lib/apiVariables";
import { hasParkedAuth } from "@/stores/apiStore";
import type { ApiRequestRow } from "@/types/db";
import { plural, type Secrets, store } from "./apiShared";
import type { Approval } from "./types";

/**
 * The scheme and host of a URL. Secret variables stay as `{{NAME}}` when they
 * are only shown, and count with their value when two are compared.
 */
function targetOf(
  url: string,
  variables: OwnedVariable[],
  isSecret: KnownSecrets["isSecret"],
  hide: boolean,
): string {
  const filled = splitVariables(url)
    .map(({ text, name }) => {
      const variable = variables.find((v) => v.var_key === name);
      if (!name || !variable) return text;
      if (variable.credential_field) {
        return hide ? text : `{{CRED:${variable.credential_id}:${variable.credential_field}}}`;
      }
      return hide && isSecret(variable) ? text : (variable.plain_value ?? "");
    })
    .join("")
    .trim();
  const [, scheme = "", authority] = filled.match(/^(https?:\/\/)?((?:\{\{[^}]*\}\}|[^/?#\\])*)/i)!;
  return (scheme + authority.slice(authority.lastIndexOf("@") + 1)).toLowerCase();
}

/** Variables a request can use in an environment. The first one with a name counts. */
function visible(variables: OwnedVariable[], collectionId: string, environmentId: string | null) {
  const own = variables.filter((v) => v.collection_id === collectionId && v.enabled === 1);
  return [
    ...own.filter((v) => v.environment_id && v.environment_id === environmentId),
    ...own.filter((v) => !v.environment_id),
  ];
}

const urlsOf = (request: ApiRequestRow) => {
  const auth = parseAuth(request);
  return { url: request.url, token_url: auth?.type === "oauth2" ? auth.token_url : "" };
};

export interface Edited {
  before: ApiRequestRow;
  after: ApiRequestRow;
}

/**
 * What to ask when saved secrets would go to another host after an edit of
 * requests or variables. Null when they don't.
 */
export function askNewTarget(
  requests: Edited[],
  environmentIds: (string | null)[],
  secrets: Secrets,
  variablesAfter = secrets.variables,
): Approval | null {
  const { isSecret, values } = secrets;
  const moves = new Set<string>();
  const moved = new Set<string>();
  for (const { before, after } of requests) {
    const mine = secrets.variables.filter((v) => v.collection_id === before.collection_id);
    if (!hasSecrets(before, mine, isSecret) && !hasParkedAuth(before.id)) continue;
    for (const environmentId of environmentIds) {
      const old = visible(secrets.variables, before.collection_id, environmentId);
      const next = visible(variablesAfter, before.collection_id, environmentId);
      const [oldUrls, newUrls] = [urlsOf(before), urlsOf(after)];
      for (const kind of ["url", "token_url"] as const) {
        if (!newUrls[kind].trim()) continue;
        if (
          targetOf(oldUrls[kind], old, isSecret, false) ===
          targetOf(newUrls[kind], next, isSecret, false)
        ) {
          continue;
        }
        const from = maskText(targetOf(oldUrls[kind], old, isSecret, true), values);
        moves.add(`${from || "(no address)"} → ${maskText(targetOf(newUrls[kind], next, isSecret, true), values)}`);
        moved.add(before.id);
      }
    }
  }
  if (moves.size === 0) return null;
  const name = store().collections.find((c) => c.id === requests[0].before.collection_id)?.name;
  const what = moved.size === 1 ? `"${requests.find((r) => moved.has(r.before.id))!.after.name}"` : plural(moved.size, "request");
  return {
    title: `Send the secrets of ${what} to another address?`,
    description: `Saved in "${name}". Nothing is sent now, but from the next time on, the authentication and other secrets go to the new address.`,
    code: [...moves].join("\n"),
    confirmLabel: "Change address",
  };
}

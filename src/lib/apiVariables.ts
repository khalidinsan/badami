import * as apiQueries from "@/db/queries/api";
import { resolveCredentialField } from "@/lib/credentialSecret";

const VAR_PATTERN = /\{\{([^}]+)\}\}/g;
const CRED_PATTERN = /^CRED:([^:]+):(.+)$/;

/** Values are read on use, so an unused secret never needs an unlocked vault. */
export type ApiVariables = Map<string, () => Promise<string>>;

function addVariables(rows: apiQueries.ApiVariable[], variables: ApiVariables) {
  for (const { enabled, var_key, plain_value, credential_id, credential_field } of rows) {
    // Skip keys already set (env vars take priority over collection vars)
    if (!enabled || !var_key || variables.has(var_key)) continue;
    variables.set(
      var_key,
      async () => {
        if (!credential_field) return plain_value ?? "";
        // Deleting a credential clears the id, but not the field.
        if (!credential_id) throw new Error(`The credential linked to ${var_key} was deleted.`);
        return resolveCredentialField(credential_id, credential_field);
      },
    );
  }
}

/** Variables visible to a request: the environment's, then the collection's. */
export async function loadApiVariables(
  collectionId: string,
  environmentId: string | null,
): Promise<ApiVariables> {
  const variables: ApiVariables = new Map();
  if (environmentId) {
    addVariables(await apiQueries.getEnvVariablesByEnvironment(environmentId), variables);
  }
  addVariables(await apiQueries.getCollectionVariables(collectionId), variables);
  return variables;
}

/** The credential field a value stands for, when it is `{{CRED:id:field}}`. */
export function parseCredentialLink(value: string): { id: string; field: string } | null {
  const match = value.match(/^\{\{CRED:([^:}]+):([^}]+)\}\}$/);
  return match && { id: match[1], field: match[2] };
}

/** Split text into plain parts and `{{NAME}}` parts, for highlighting. */
export function splitVariables(text: string): { text: string; name?: string }[] {
  const parts: { text: string; name?: string }[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(VAR_PATTERN)) {
    if (match.index > lastIndex) parts.push({ text: text.slice(lastIndex, match.index) });
    parts.push({ text: match[0], name: match[1].trim() });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) parts.push({ text: text.slice(lastIndex) });
  return parts;
}

/** Names used in these texts that have no value. */
export function findUnresolved(texts: string[], variables: ApiVariables): string[] {
  const names = new Set<string>();
  for (const text of texts) {
    for (const { name } of splitVariables(text)) {
      if (name && !CRED_PATTERN.test(name) && !variables.has(name)) names.add(name);
    }
  }
  return [...names];
}

/** Replace `{{NAME}}` and `{{CRED:id:field}}`. Unknown names are left as-is. */
export async function resolveApiString(s: string, variables: ApiVariables): Promise<string> {
  const parts = splitVariables(s).map(({ text, name }) => {
    if (!name) return text;
    const cred = name.match(CRED_PATTERN);
    if (cred) return resolveCredentialField(cred[1], cred[2]);
    return variables.get(name)?.() ?? text;
  });
  return (await Promise.all(parts)).join("");
}

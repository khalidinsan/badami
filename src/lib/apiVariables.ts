import * as apiQueries from "@/db/queries/api";
import { resolveCredentialField } from "@/lib/credentialSecret";
import type { ApiEnvVariableRow, ApiCollectionVariableRow } from "@/types/db";

const VAR_PATTERN = /\{\{([^}]+)\}\}/g;
const CRED_PATTERN = /^CRED:([^:]+):(.+)$/;

/** Values are read on use, so an unused secret never needs an unlocked vault. */
export type ApiVariables = Map<string, () => Promise<string>>;

function addVariables(
  rows: (ApiEnvVariableRow | ApiCollectionVariableRow)[],
  variables: ApiVariables,
) {
  for (const { enabled, var_key, plain_value, credential_id, credential_field } of rows) {
    // Skip keys already set (env vars take priority over collection vars)
    if (!enabled || !var_key || variables.has(var_key)) continue;
    variables.set(
      var_key,
      credential_id && credential_field
        ? () => resolveCredentialField(credential_id, credential_field)
        : async () => plain_value ?? "",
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

/** Replace `{{NAME}}` and `{{CRED:id:field}}`. Unknown names are left as-is. */
export async function resolveApiString(s: string, variables: ApiVariables): Promise<string> {
  const parts: (string | Promise<string>)[] = [];
  let lastIndex = 0;
  for (const match of s.matchAll(VAR_PATTERN)) {
    const [placeholder, inner] = match;
    const cred = inner.match(CRED_PATTERN);
    parts.push(
      s.slice(lastIndex, match.index),
      cred
        ? resolveCredentialField(cred[1], cred[2])
        : (variables.get(inner)?.() ?? placeholder),
    );
    lastIndex = match.index + placeholder.length;
  }
  parts.push(s.slice(lastIndex));
  return (await Promise.all(parts)).join("");
}

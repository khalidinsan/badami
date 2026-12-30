import { getProjectById } from "@/db/queries/projects";
import { decryptStored } from "@/lib/credentialSecret";
import { CREDENTIAL_FIELD_SCHEMAS, mappedColumns } from "@/lib/credentialTypes";
import { readCredential, type StoredCredential } from "@/lib/vaultItems";
import { useCredentialStore, type CredentialInput, type TotpInput } from "@/stores/credentialStore";
import type { CredentialType, ItemUrl } from "@/types/credential";
import type {
  CredentialEnvVarRow,
  CredentialFieldRow,
  CredentialRow,
  CredentialTotpRow,
} from "@/types/db";

export type CredentialMeta = Pick<
  CredentialInput,
  "name" | "project_id" | "environment" | "tags" | "expires_at" | "notes"
>;

/** Changes to a credential. Everything that is not listed stays as it is. */
export interface CredentialPatch {
  meta: Partial<CredentialMeta>;
  /** By field key. Null removes the field. */
  fields: Map<string, { label: string; sensitive: boolean; value: string } | null>;
  /** By variable id. Null removes the variable, and leaving out the value keeps it. */
  envVars: Map<string, { key: string; value?: string } | null>;
  /** Null removes the TOTP secret */
  totp?: TotpInput | null;
  /** All addresses. Changing only the address field replaces the first one. */
  urls?: ItemUrl[];
}

export const emptyPatch = (): CredentialPatch => ({
  meta: {},
  fields: new Map(),
  envVars: new Map(),
});

export function metaOf(credential: CredentialRow): CredentialMeta {
  const { name, project_id, environment, tags, expires_at, notes } = credential;
  return {
    name,
    project_id,
    environment: environment ?? "none",
    tags: tags ? (JSON.parse(tags) as string[]) : [],
    expires_at,
    notes,
  };
}

/** Null when it can't be decrypted. */
export async function readField(field: CredentialFieldRow): Promise<string | null> {
  if (field.secret !== null) return decryptStored(field.secret);
  return field.plain_value ?? "";
}

/**
 * What to save for changes to a stored credential, or a new one of this type.
 * Secrets that are not in the patch are never read or written.
 */
export function patchInput(
  stored: StoredCredential | null,
  type: CredentialType,
  patch: CredentialPatch,
  /** Ids of the variables in their order, when it isn't the current one */
  varOrder?: string[],
): CredentialInput {
  const schema = CREDENTIAL_FIELD_SCHEMAS[type];
  const rows = new Map(stored?.fields.map((f) => [f.field_key, f]));
  const fields: CredentialInput["fields"] = schema.map(({ key, label, sensitive }) => ({
    key,
    label,
    sensitive,
    value: stored ? null : "",
  }));
  for (const { field_key: key, field_label: label, is_sensitive } of rows.values()) {
    if (!schema.some((f) => f.key === key)) {
      fields.push({ key, label, sensitive: is_sensitive === 1, value: null });
    }
  }
  for (const [key, change] of patch.fields) {
    // Saving an empty field that isn't sensitive deletes it
    const field = { key, ...(change ?? { label: key, sensitive: false, value: "" }) };
    const index = fields.findIndex((f) => f.key === key);
    if (index < 0) fields.push(field);
    else fields[index] = field;
  }

  const values: Record<string, string> = {};
  for (const { key, mapTo } of schema) {
    if (!mapTo) continue;
    values[key] =
      (patch.fields.has(key)
        ? patch.fields.get(key)?.value
        : (rows.get(key)?.plain_value ?? stored?.credential[mapTo])) ?? "";
  }

  const envVars = new Map<string, { key: string; value: string | null }>(
    stored?.envVars.map((v) => [v.id, { key: v.var_key, value: null }]),
  );
  for (const [id, change] of patch.envVars) {
    if (change) envVars.set(id, { key: change.key, value: change.value ?? null });
    else envVars.delete(id);
  }
  const order = varOrder ?? [...envVars.keys()];
  const position = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);

  const storedUrl = stored?.credential.url ?? null;
  const columns = mappedColumns(type, values, storedUrl);
  const urlChanges = schema.some((f) => f.mapTo === "url" && patch.fields.has(f.key));
  if (stored && !urlChanges) columns.url = storedUrl;
  let urls = patch.urls;
  if (!urls && columns.url !== storedUrl) {
    const [first, ...others] = stored?.credential.urls ?? [];
    urls = columns.url ? [{ url: columns.url, match: first?.match ?? "domain" }, ...others] : others;
  }

  const meta = stored
    ? metaOf(stored.credential)
    : { project_id: null, environment: "none", tags: [], expires_at: null, notes: null };
  return {
    id: stored?.credential.id ?? null,
    type,
    ...(meta as CredentialMeta),
    ...patch.meta,
    ...columns,
    ...(urls && { urls }),
    fields,
    env_vars: [...envVars]
      .map(([id, v]) => ({ id, ...v }))
      .sort((a, b) => position(a.id) - position(b.id)),
    removed_env_vars: [...patch.envVars].flatMap(([id, change]) => (change ? [] : [id])),
    ...(patch.totp !== undefined && { totp: patch.totp }),
  };
}

/** Save changes to a stored credential, or add one. Returns its id. */
export function savePatch(...args: Parameters<typeof patchInput>): Promise<string> {
  return useCredentialStore.getState().saveCredential(patchInput(...args));
}

type Secret = { secret: string | null } | { plain: string | null };

async function sameSecret(a: Secret, b: Secret): Promise<boolean> {
  if (JSON.stringify(a) === JSON.stringify(b)) return true;
  if (!("secret" in a) || !("secret" in b)) return false;
  // Saving the same value again encrypts it differently
  const [left, right] = await Promise.all([a, b].map((s) => decryptStored(s.secret)));
  return left !== null && left === right;
}

const fieldSecret = (f: CredentialFieldRow): Secret =>
  f.secret !== null ? { secret: f.secret } : { plain: f.plain_value };

const sameField = async (a?: CredentialFieldRow, b?: CredentialFieldRow) =>
  a && b ? sameSecret(fieldSecret(a), fieldSecret(b)) : a === b;

const sameVar = async (a?: CredentialEnvVarRow, b?: CredentialEnvVarRow) =>
  a && b
    ? a.var_key === b.var_key &&
      (await sameSecret({ secret: a.secret }, { secret: b.secret }))
    : a === b;

const sameTotp = async (a?: CredentialTotpRow, b?: CredentialTotpRow) =>
  a && b
    ? a.digits === b.digits &&
      a.period_seconds === b.period_seconds &&
      a.algorithm === b.algorithm &&
      (await sameSecret({ secret: a.secret }, { secret: b.secret }))
    : a === b;

/** Drop the secrets from a saved patch, so undo doesn't keep them in memory while the vault is locked. */
export function forgetValues(patch: CredentialPatch): CredentialPatch {
  return {
    meta: patch.meta,
    fields: new Map([...patch.fields].map(([key, f]) => [key, f && { ...f, value: "" }])),
    envVars: new Map(
      [...patch.envVars].map(([id, v]) => [
        id,
        v && { key: v.key, value: v.value === undefined ? undefined : "" },
      ]),
    ),
    totp: patch.totp && { ...patch.totp, secret: "" },
  };
}

/** Put back what a patch changed. Rejects when one of those things was changed since. */
export async function undoPatch(
  before: StoredCredential,
  after: StoredCredential,
  patch: CredentialPatch,
): Promise<void> {
  const { id, name } = before.credential;
  const current = await readCredential(id);
  if (!current) throw new Error(`"${name}" was deleted, so this change can't be undone.`);
  const mustMatch = (same: boolean) => {
    if (!same) throw new Error(`"${name}" was changed since then, so this change can't be undone.`);
  };
  const restored = (value: string | null) => {
    if (value === null) {
      throw new Error(`The old secrets of "${name}" can't be decrypted any more, so this change can't be undone.`);
    }
    return value;
  };
  const inverse = emptyPatch();

  const [oldMeta, savedMeta, currentMeta] = [before, after, current].map((s) => metaOf(s.credential));
  for (const key of Object.keys(patch.meta) as (keyof CredentialMeta)[]) {
    mustMatch(JSON.stringify(currentMeta[key]) === JSON.stringify(savedMeta[key]));
    Object.assign(inverse.meta, { [key]: oldMeta[key] });
  }
  if (inverse.meta.project_id && !(await getProjectById(inverse.meta.project_id))) {
    throw new Error(`The previous project of "${name}" was deleted, so this change can't be undone.`);
  }

  for (const key of patch.fields.keys()) {
    const [old, saved, now] = [before, after, current].map((s) =>
      s.fields.find((f) => f.field_key === key),
    );
    mustMatch(await sameField(now, saved));
    inverse.fields.set(
      key,
      old
        ? {
            label: old.field_label,
            sensitive: old.is_sensitive === 1,
            value: restored(await readField(old)),
          }
        : null,
    );
  }

  for (const [varId, change] of patch.envVars) {
    const [old, saved, now] = [before, after, current].map((s) =>
      s.envVars.find((v) => v.id === varId),
    );
    mustMatch(await sameVar(now, saved));
    const keepsValue = change !== null && change.value === undefined;
    inverse.envVars.set(
      varId,
      old
        ? {
            key: old.var_key,
            value: keepsValue
              ? undefined
              : restored(await decryptStored(old.secret)),
          }
        : null,
    );
  }
  const names = new Map(current.envVars.map((v) => [v.id, v.var_key]));
  for (const [varId, v] of inverse.envVars) {
    if (v) names.set(varId, v.key);
    else names.delete(varId);
  }
  // Another variable can have taken an old name
  if (inverse.envVars.size > 0) mustMatch(new Set(names.values()).size === names.size);

  if (patch.totp !== undefined) {
    mustMatch(await sameTotp(current.totp, after.totp));
    inverse.totp = before.totp
      ? {
          secret: restored(await decryptStored(before.totp.secret)),
          digits: before.totp.digits ?? 6,
          period: before.totp.period_seconds ?? 30,
          algorithm: before.totp.algorithm ?? "SHA1",
        }
      : null;
  }
  await savePatch(
    current,
    current.credential.type as CredentialType,
    inverse,
    before.envVars.map((v) => v.id),
  );
}

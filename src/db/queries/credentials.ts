import { sql } from "kysely";
import { db } from "@/db/client";
import { v4 as uuidv4 } from "uuid";
import { now } from "@/lib/dateUtils";
import type {
  CredentialRow,
  CredentialFieldRow,
  CredentialTotpRow,
  CredentialEnvVarRow,
  VaultConfigRow,
} from "@/types/db";

// Secrets are written by the Rust command `credential_save`, which encrypts them.

// ─── Credentials ────────────────────────────────────────────────────

export async function getAllCredentials(): Promise<CredentialRow[]> {
  return await db
    .selectFrom("credentials")
    .selectAll()
    .orderBy("sort_order", "asc")
    .orderBy("created_at", "desc")
    .execute();
}

export async function getCredentialById(
  id: string,
): Promise<CredentialRow | undefined> {
  return await db
    .selectFrom("credentials")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
}

export async function deleteCredential(id: string): Promise<void> {
  await db.deleteFrom("credentials").where("id", "=", id).execute();
}

// ─── Credential Fields ──────────────────────────────────────────────

export async function getFieldsByCredential(
  credentialId: string,
): Promise<CredentialFieldRow[]> {
  return await db
    .selectFrom("credential_fields")
    .selectAll()
    .where("credential_id", "=", credentialId)
    .orderBy("field_order", "asc")
    .execute();
}

// ─── Credential TOTP ────────────────────────────────────────────────

export async function getTotpByCredential(
  credentialId: string,
): Promise<CredentialTotpRow | undefined> {
  return await db
    .selectFrom("credential_totp")
    .selectAll()
    .where("credential_id", "=", credentialId)
    .executeTakeFirst();
}

// Keys of other fields never have a colon, so this can't be one of the user's fields
const TOTP_SCRATCH = "totp-scratch:";

export const newTotpScratchKey = () => TOTP_SCRATCH + uuidv4();

/** Also removes one that a crash left behind. */
export async function deleteTotpScratch(credentialId: string): Promise<void> {
  await db
    .deleteFrom("credential_fields")
    .where("credential_id", "=", credentialId)
    .where("field_key", "like", `${TOTP_SCRATCH}%`)
    .execute();
}

/** Turn a saved secret field into the TOTP secret, replacing the one there is. */
export async function moveFieldToTotp(
  credentialId: string,
  fieldKey: string,
  { digits, period, algorithm }: { digits: number; period: number; algorithm: string },
): Promise<void> {
  try {
    const { numAffectedRows } = await sql`
      INSERT INTO credential_totp
        (id, credential_id, encrypted_secret, iv, digits, period_seconds, algorithm)
      SELECT ${uuidv4()}, credential_id, encrypted_value, iv, ${digits}, ${period}, ${algorithm}
      FROM credential_fields
      WHERE credential_id = ${credentialId} AND field_key = ${fieldKey}
      ON CONFLICT (credential_id) DO UPDATE SET
        encrypted_secret = excluded.encrypted_secret, iv = excluded.iv, digits = excluded.digits,
        period_seconds = excluded.period_seconds, algorithm = excluded.algorithm
    `.execute(db);
    if (!numAffectedRows) throw new Error("Another change got in between. Try again.");
    await setHasTotp(credentialId, 1);
  } finally {
    await deleteTotpScratch(credentialId);
  }
}

export async function deleteTotp(credentialId: string): Promise<void> {
  await deleteTotpScratch(credentialId);
  await db.deleteFrom("credential_totp").where("credential_id", "=", credentialId).execute();
  await setHasTotp(credentialId, 0);
}

async function setHasTotp(credentialId: string, has_totp: number): Promise<void> {
  await db.updateTable("credentials").set({ has_totp }).where("id", "=", credentialId).execute();
}

// ─── Usage ──────────────────────────────────────────────────────────

/** What reads its secrets from a credential. */
export async function getCredentialUsage(id: string) {
  const linkedServers = db
    .selectFrom("server_credentials")
    .select(["id", "name"])
    .where("credential_id", "=", id);
  const linkedConnections = db
    .selectFrom("db_connections")
    .select(["id", "name"])
    .where("credential_id", "=", id);
  // Requests and variables can also name a field in their text, as {{CRED:id:field}}
  const link = `{{CRED:${id}:`;
  const linkedRequests = db
    .selectFrom("api_requests")
    .select(["id", "name"])
    .where(
      sql<number>`instr(url || COALESCE(headers, '') || COALESCE(params, '')
        || COALESCE(body_content, '') || COALESCE(auth_config, ''), ${link})`,
      ">",
      0,
    );
  const variablesOf = (table: "api_env_variables" | "api_collection_variables") =>
    db
      .selectFrom(table)
      .select(["id", "var_key as name"])
      .where((eb) =>
        eb.or([
          eb("credential_id", "=", id),
          eb(sql<number>`instr(COALESCE(plain_value, ''), ${link})`, ">", 0),
        ]),
      );
  const [servers, connections, requests, envVariables, collectionVariables] = await Promise.all([
    linkedServers.execute(),
    linkedConnections.execute(),
    linkedRequests.execute(),
    variablesOf("api_env_variables").execute(),
    variablesOf("api_collection_variables").execute(),
  ]);
  return { servers, connections, requests, variables: [...envVariables, ...collectionVariables] };
}

export type CredentialUsage = Awaited<ReturnType<typeof getCredentialUsage>>;

// ─── Environment Variables ──────────────────────────────────────────

export async function getEnvVarsByCredential(
  credentialId: string,
): Promise<CredentialEnvVarRow[]> {
  return await db
    .selectFrom("credential_env_vars")
    .selectAll()
    .where("credential_id", "=", credentialId)
    .orderBy("var_order", "asc")
    .execute();
}

// ─── Vault Config ───────────────────────────────────────────────────

export async function getVaultConfig(): Promise<VaultConfigRow | undefined> {
  return await db
    .selectFrom("vault_config")
    .selectAll()
    .where("id", "=", "singleton")
    .executeTakeFirst();
}

export async function updateAutoLockMinutes(minutes: number): Promise<void> {
  await db
    .updateTable("vault_config")
    .set({ auto_lock_minutes: minutes, updated_at: now() })
    .where("id", "=", "singleton")
    .execute();
}

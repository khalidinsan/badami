import { db } from "@/db/client";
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

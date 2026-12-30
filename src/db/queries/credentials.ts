import { sql } from "kysely";
import { db } from "@/db/client";
import { now } from "@/lib/dateUtils";
import type { VaultConfigRow } from "@/types/db";

// Items are read and written by the vault commands, because most of their columns can
// be encrypted. See `lib/vaultItems.ts`. Only what is always plain is used here.

const isIn = (ids: string[]) =>
  sql<boolean>`id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`;

/** What can be told about the items while the vault is locked. */
export async function getVaultOutline(): Promise<{ count: number; expiryDates: string[] }> {
  const rows = await db
    .selectFrom("credentials")
    .select("expires_at")
    .where("deleted_at", "is", null)
    .execute();
  return { count: rows.length, expiryDates: rows.flatMap((r) => r.expires_at ?? []) };
}

export async function setProject(ids: string[], project_id: string | null): Promise<void> {
  await db
    .updateTable("credentials")
    .set({ project_id, updated_at: now() })
    .where(isIn(ids))
    .execute();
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

// ─── Vault config ───────────────────────────────────────────────────

export async function getVaultConfig(): Promise<VaultConfigRow | undefined> {
  return await db
    .selectFrom("vault_config")
    .selectAll()
    .where("id", "=", "singleton")
    .executeTakeFirst();
}

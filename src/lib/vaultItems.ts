import { invoke } from "@tauri-apps/api/core";
import { useCredentialStore } from "@/stores/credentialStore";
import type {
  CredentialEnvVarRow,
  CredentialFieldRow,
  CredentialRow,
  CredentialTotpRow,
} from "@/types/db";

// Names, addresses, and plain fields are encrypted while a master password is set.
// Everything that shows an item reads it here, and rejects with a locked error.

/** An item as it is stored, with its secrets still encrypted. */
export interface StoredCredential {
  credential: CredentialRow;
  fields: CredentialFieldRow[];
  envVars: CredentialEnvVarRow[];
  totp: CredentialTotpRow | undefined;
}

/** Closed to everybody: locked, or a change of the whole vault has to be checked first. */
export const isVaultLocked = (err: unknown) => {
  const text = err instanceof Error ? err.message : String(err);
  return text === "VAULT_LOCKED" || text === "VAULT_PENDING" || /^(?:the )?vault is locked/i.test(text);
};

/** Opening the vault can take a while when the keychain asks for permission. */
async function opened() {
  const { vaultStatus, initVault } = useCredentialStore.getState();
  if (vaultStatus === "unknown") await initVault();
}

/** All items, without the ones in the trash. */
export async function listItems(): Promise<CredentialRow[]> {
  await opened();
  return (await invoke<CredentialRow[]>("vault_list")).filter((c) => !c.deleted_at);
}

/** One item, also from the trash. Null when it doesn't exist. */
export async function readCredential(id: string): Promise<StoredCredential | null> {
  await opened();
  const item = await invoke<{
    credential: CredentialRow;
    fields: CredentialFieldRow[];
    env_vars: CredentialEnvVarRow[];
    totp: CredentialTotpRow | null;
  } | null>("credential_get", { id });
  return (
    item && {
      credential: item.credential,
      fields: item.fields,
      envVars: item.env_vars,
      totp: item.totp ?? undefined,
    }
  );
}

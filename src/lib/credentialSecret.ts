import { invoke } from "@tauri-apps/api/core";
import * as credentialQueries from "@/db/queries/credentials";
import { toByteArray } from "@/hooks/useCredentials";
import { useCredentialStore } from "@/stores/credentialStore";

/** Read one field of a saved credential, decrypting it when needed. */
export async function resolveCredentialField(
  credentialId: string,
  fieldKey: string,
): Promise<string> {
  const fields = await credentialQueries.getFieldsByCredential(credentialId);
  const field = fields.find((f) => f.field_key === fieldKey);
  if (field?.encrypted_value && field.iv) {
    // Until initialised, the backend assumes there is no master password and
    // would fail to decrypt instead of reporting a locked vault.
    const vault = await invoke<{ has_master_password: boolean }>("vault_get_status");
    if (!vault.has_master_password) await useCredentialStore.getState().initVault();
    return invoke<string>("credential_decrypt_field", {
      encryptedValue: toByteArray(field.encrypted_value),
      iv: toByteArray(field.iv),
    });
  }
  if (!field?.plain_value) {
    throw new Error(`The linked credential has no "${fieldKey}" value.`);
  }
  return field.plain_value;
}

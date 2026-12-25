import { invoke } from "@tauri-apps/api/core";
import * as credentialQueries from "@/db/queries/credentials";
import { toByteArray } from "@/hooks/useCredentials";
import { errorText } from "@/lib/errors";
import { useCredentialStore } from "@/stores/credentialStore";

async function decrypt(encryptedValue: unknown, iv: unknown): Promise<string> {
  // Opening the vault can take a while when the keychain asks for permission
  const { vaultStatus, initVault } = useCredentialStore.getState();
  if (vaultStatus === "unknown") await initVault();
  return invoke<string>("credential_decrypt_field", {
    encryptedValue: toByteArray(encryptedValue),
    iv: toByteArray(iv),
  });
}

/**
 * Decrypt a stored value. Null when it was encrypted with another key, which
 * must be shown as unreadable, never as an empty value. Rejects when the vault
 * is locked.
 */
export async function decryptStored(encryptedValue: unknown, iv: unknown): Promise<string | null> {
  try {
    return await decrypt(encryptedValue, iv);
  } catch (err) {
    if (errorText(err).startsWith("This value can't be decrypted")) return null;
    throw err;
  }
}

/** Copy text. The clipboard is cleared after 30 seconds. */
export function copyText(value: string): Promise<void> {
  return invoke("credential_copy_plain_to_clipboard", { value });
}

/** Read one field of a saved credential, decrypting it when needed. */
export async function resolveCredentialField(
  credentialId: string,
  fieldKey: string,
): Promise<string> {
  const fields = await credentialQueries.getFieldsByCredential(credentialId);
  const field = fields.find((f) => f.field_key === fieldKey);
  if (field?.encrypted_value && field.iv) return decrypt(field.encrypted_value, field.iv);
  if (!field?.plain_value) {
    throw new Error(`The linked credential has no "${fieldKey}" value.`);
  }
  return field.plain_value;
}

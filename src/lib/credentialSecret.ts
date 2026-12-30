import { invoke } from "@tauri-apps/api/core";
import * as credentialQueries from "@/db/queries/credentials";
import { toByteArray } from "@/hooks/useCredentials";
import { formatEnvFile } from "@/lib/envFile";
import { errorText } from "@/lib/errors";
import { useCredentialStore } from "@/stores/credentialStore";
import type { CredentialEnvVarRow } from "@/types/db";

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

export interface TotpCode {
  code: string;
  remaining_seconds: number;
  period: number;
}

/** The current code of a stored TOTP secret. */
export function generateTotpCode(totp: {
  encryptedSecret: unknown;
  iv: unknown;
  digits: number;
  period: number;
  algorithm: string;
}): Promise<TotpCode> {
  return invoke("totp_generate_code", {
    ...totp,
    encryptedSecret: toByteArray(totp.encryptedSecret),
    iv: toByteArray(totp.iv),
  });
}

/** Variables as .env text. Rejects when a value can't be decrypted, so no file ends up with blanks. */
export async function envFileText(envVars: CredentialEnvVarRow[]): Promise<string> {
  const variables = await Promise.all(
    envVars.map(async (v) => ({
      key: v.var_key,
      value: await decryptStored(v.encrypted_value, v.iv),
    })),
  );
  const broken = variables.filter((v) => v.value === null).map((v) => v.key);
  if (broken.length > 0) throw new Error(`These values can't be decrypted: ${broken.join(", ")}`);
  return formatEnvFile(variables as { key: string; value: string }[]);
}

export interface PasswordOptions {
  length: number;
  uppercase: boolean;
  lowercase: boolean;
  numbers: boolean;
  symbols: boolean;
  excludeAmbiguous: boolean;
}

export interface GeneratedPassword {
  password: string;
  strength: string;
}

export const DEFAULT_PASSWORD_OPTIONS: PasswordOptions = {
  length: 20,
  uppercase: true,
  lowercase: true,
  numbers: true,
  symbols: true,
  excludeAmbiguous: false,
};

export function generatePassword({
  excludeAmbiguous,
  ...options
}: PasswordOptions): Promise<GeneratedPassword> {
  return invoke("generate_password", {
    options: { ...options, exclude_ambiguous: excludeAmbiguous },
  });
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

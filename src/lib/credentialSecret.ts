import { invoke } from "@tauri-apps/api/core";
import { formatEnvFile } from "@/lib/envFile";
import { errorText } from "@/lib/errors";
import { isVaultLocked, readCredential } from "@/lib/vaultItems";
import { askUnlock } from "@/lib/vaultUnlock";
import { useCredentialStore } from "@/stores/credentialStore";
import type { CredentialEnvVarRow, CredentialTotpRow } from "@/types/db";

async function decrypt(secret: string): Promise<string> {
  // Opening the vault can take a while when the keychain asks for permission
  const { vaultStatus, initVault } = useCredentialStore.getState();
  if (vaultStatus === "unknown") await initVault();
  return invoke<string>("credential_decrypt_field", { secret });
}

/**
 * Decrypt a stored value. Null when it was encrypted with another key, which
 * must be shown as unreadable, never as an empty value. Rejects when the vault
 * is locked.
 */
export async function decryptStored(secret: string | null): Promise<string | null> {
  if (secret === null) return null;
  try {
    return await decrypt(secret);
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
export async function generateTotpCode(totp: CredentialTotpRow): Promise<TotpCode> {
  if (totp.secret === null) throw new Error("The one-time code key can't be decrypted.");
  return invoke<TotpCode>("totp_generate_code", {
    secret: totp.secret,
    digits: totp.digits ?? 6,
    period: totp.period_seconds ?? 30,
    algorithm: totp.algorithm ?? "SHA1",
  });
}

/** Variables as .env text. Rejects when a value can't be decrypted, so no file ends up with blanks. */
export async function envFileText(envVars: CredentialEnvVarRow[]): Promise<string> {
  const variables = await Promise.all(
    envVars.map(async (v) => ({
      key: v.var_key,
      value: await decryptStored(v.secret),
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

export interface PassphraseOptions {
  words: number;
  separator: string;
  capitalize: boolean;
  number: boolean;
}

export interface GeneratedPassword {
  password: string;
  strength: string;
  /** How many bits of chance are in it, from the way it was made */
  entropy_bits: number;
}

/** How hard a password is to guess. */
export interface PasswordStrength {
  /** 0 to 4. Under 3 is weak. */
  score: number;
  entropy_bits: number;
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

export const DEFAULT_PASSPHRASE_OPTIONS: PassphraseOptions = {
  words: 5,
  separator: "-",
  capitalize: false,
  number: false,
};

export function generatePassphrase(options: PassphraseOptions): Promise<GeneratedPassword> {
  return invoke("generate_passphrase", { options });
}

export function passwordStrength(password: string): Promise<PasswordStrength> {
  return invoke("password_strength", { password });
}

/** Copy text. The clipboard is cleared after 30 seconds. */
export function copyText(value: string): Promise<void> {
  return invoke("credential_copy_plain_to_clipboard", { value });
}

/** Read one field of a saved credential for a link to it. Asks to unlock the vault when needed. */
export async function resolveCredentialField(
  credentialId: string,
  fieldKey: string,
): Promise<string> {
  const read = () => readCredential(credentialId);
  const item = await read().catch(async (err) => {
    if (!isVaultLocked(err) || !(await askUnlock("This needs a value from the vault."))) throw err;
    return read();
  });
  if (!item) throw new Error("The linked item no longer exists in Credentials.");
  if (item.credential.damaged) {
    throw new Error("The linked item is damaged, so its value isn't used. See Credentials to restore it.");
  }
  const field = item.fields.find((f) => f.field_key === fieldKey);
  if (field?.secret) return decrypt(field.secret);
  if (!field?.plain_value) {
    throw new Error(`The linked credential has no "${fieldKey}" value.`);
  }
  return field.plain_value;
}

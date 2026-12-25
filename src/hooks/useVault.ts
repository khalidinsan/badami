import { useCredentialStore } from "@/stores/credentialStore";
import { errorText } from "@/lib/errors";

export function useVault() {
  const vaultStatus = useCredentialStore((s) => s.vaultStatus);
  const vaultConfig = useCredentialStore((s) => s.vaultConfig);
  return {
    vaultStatus,
    vaultConfig,
    hasMasterPassword: vaultConfig?.has_master_password === 1,
  };
}

/** Text for a failed unlock or master password change. */
export function vaultErrorText(err: unknown): string {
  const text = errorText(err);
  return text === "WRONG_PASSWORD" ? "Wrong password. Try again." : text;
}

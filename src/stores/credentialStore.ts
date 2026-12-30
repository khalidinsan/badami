import { create } from "zustand";
import { toast } from "sonner";
import { invoke } from "@tauri-apps/api/core";
import type { CredentialRow, VaultConfigRow } from "@/types/db";
import * as credentialQueries from "@/db/queries/credentials";
import { emitDataChanged, onDataChanged } from "@/lib/dataEvents";
import { errorText, toastError } from "@/lib/errors";

/** "unknown" until the vault opened or failed to */
export type VaultStatus = "unknown" | "locked" | "unlocked" | "error";

/** What the vault commands report */
interface VaultReport {
  is_locked: boolean;
  /** Stored secrets that no known key can decrypt */
  unreadable: number;
  /** A master password that never encrypted anything was turned off */
  password_dropped: boolean;
}

export interface CredentialInput {
  /** Null adds a credential */
  id: string | null;
  project_id: string | null;
  type: string;
  name: string;
  username: string | null;
  url: string | null;
  service_name: string | null;
  environment: string;
  tags: string[];
  expires_at: string | null;
  notes: string | null;
  /** A null value keeps the stored one, as does leaving out the field */
  fields: { key: string; label: string; sensitive: boolean; value: string | null }[];
  env_vars: { id: string | null; key: string; value: string | null }[];
  removed_env_vars: string[];
}

export interface TotpInput {
  /** Base32 */
  secret: string;
  digits: number;
  period: number;
  algorithm: string;
}

interface CredentialState {
  /** All credentials. Project views filter them. */
  credentials: CredentialRow[];
  loaded: boolean;
  /** Why the first load failed */
  error: unknown;

  vaultStatus: VaultStatus;
  vaultConfig: VaultConfigRow | null;
  /** Why the vault didn't open, while `vaultStatus` is "error" */
  vaultError: unknown;
  unreadableCount: number;
  passwordDropped: boolean;

  loadAllCredentials: () => Promise<void>;
  /**
   * Add or update a credential with its secrets, all or nothing, and return its
   * id. Null removes the TOTP secret, leaving it out keeps it. Rejects on failure.
   */
  saveCredential: (input: CredentialInput, totp?: TotpInput | null) => Promise<string>;
  deleteCredential: (id: string) => Promise<void>;

  /** Open the vault. Never rejects, and is safe to call again. */
  initVault: () => Promise<void>;
  lockVault: () => Promise<void>;
  /** Rejects with "WRONG_PASSWORD" or the cause. */
  unlockVault: (password: string) => Promise<void>;
  /** Set, change, or (with a null `newPassword`) remove the master password. */
  rekeyVault: (args: {
    currentPassword: string | null;
    newPassword: string | null;
    hint: string | null;
  }) => Promise<void>;
  /** Continue without the secrets that need a lost device key. */
  replaceDeviceKey: () => Promise<void>;
  setAutoLockMinutes: (minutes: number) => Promise<void>;
}

let latestLoad = 0;

function applyReport(report: VaultReport): Partial<CredentialState> {
  return {
    vaultStatus: report.is_locked ? "locked" : "unlocked",
    vaultError: null,
    unreadableCount: report.unreadable,
    passwordDropped: report.password_dropped,
  };
}

/**
 * Run a command that the backend refuses, and locks the vault for, when the
 * master password was changed on another device.
 */
async function guardedWrite<T>(command: string, args: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (err) {
    if (errorText(err).startsWith("The master password was changed")) {
      await useCredentialStore.getState().initVault();
    }
    throw err;
  }
}

export const useCredentialStore = create<CredentialState>((set, get) => ({
  credentials: [],
  loaded: false,
  error: null,
  vaultStatus: "unknown",
  vaultConfig: null,
  vaultError: null,
  unreadableCount: 0,
  passwordDropped: false,

  loadAllCredentials: async () => {
    const load = ++latestLoad;
    try {
      const credentials = await credentialQueries.getAllCredentials();
      if (load === latestLoad) set({ credentials, loaded: true, error: null });
    } catch (error) {
      if (load !== latestLoad) return;
      // Screens show the error themselves until there is a list
      if (get().loaded) toastError("Couldn't refresh credentials", error, get().loadAllCredentials);
      else set({ error });
    }
  },

  saveCredential: async (input, totp) => {
    // The backend only encrypts fields, so a TOTP secret is saved as one and then moved
    const scratchKey = credentialQueries.newTotpScratchKey();
    const credential = totp
      ? {
          ...input,
          fields: [
            ...input.fields,
            { key: scratchKey, label: "TOTP secret", sensitive: true, value: totp.secret },
          ],
        }
      : input;
    const id = await guardedWrite<string>("credential_save", { credential });
    try {
      if (totp) await credentialQueries.moveFieldToTotp(id, scratchKey, totp);
      else if (totp === null) await credentialQueries.deleteTotp(id);
      else await credentialQueries.deleteTotpScratch(id);
    } catch (err) {
      throw new Error(
        `The credential was saved, but its TOTP secret couldn't be updated. ${errorText(err)}`,
      );
    } finally {
      emitDataChanged("credentials", id);
    }
    return id;
  },

  deleteCredential: async (id) => {
    const deleted = get().credentials.find((c) => c.id === id);
    set((s) => ({ credentials: s.credentials.filter((c) => c.id !== id) }));
    try {
      await credentialQueries.deleteCredential(id);
      emitDataChanged("credentials", id);
      toast.success("Credential deleted");
    } catch (err) {
      if (deleted) {
        set((s) => ({
          credentials: [...s.credentials.filter((c) => c.id !== id), deleted],
        }));
      }
      toastError("Couldn't delete the credential", err);
    }
  },

  initVault: async () => {
    try {
      const report = await invoke<VaultReport>("vault_init");
      const config = await credentialQueries.getVaultConfig();
      set({ ...applyReport(report), vaultConfig: config ?? null });
    } catch (vaultError) {
      console.error(vaultError);
      set({ vaultStatus: "error", vaultError });
    }
  },

  lockVault: async () => {
    try {
      await invoke("vault_lock");
      set({ vaultStatus: "locked" });
    } catch (err) {
      toastError("Couldn't lock the vault", err);
    }
  },

  unlockVault: async (password) => {
    set(applyReport(await invoke<VaultReport>("vault_unlock", { password })));
  },

  rekeyVault: async (args) => {
    const report = await guardedWrite<VaultReport>("vault_rekey", args);
    set((s) => ({
      ...applyReport(report),
      vaultConfig: s.vaultConfig && {
        ...s.vaultConfig,
        has_master_password: args.newPassword === null ? 0 : 1,
        password_hint: args.hint,
      },
    }));
    // Open views still hold values encrypted with the old key
    emitDataChanged("credentials");
  },

  replaceDeviceKey: async () => {
    set(applyReport(await invoke<VaultReport>("vault_replace_device_key")));
  },

  setAutoLockMinutes: async (minutes) => {
    await credentialQueries.updateAutoLockMinutes(minutes);
    set((s) => ({
      vaultConfig: s.vaultConfig && { ...s.vaultConfig, auto_lock_minutes: minutes },
    }));
  },
}));

// Deleting a project changes the project of its credentials
onDataChanged(["credentials", "projects"], ({ kind }) => {
  const { loadAllCredentials, initVault } = useCredentialStore.getState();
  loadAllCredentials();
  // A sync can bring in another master password
  if (kind === "all") initVault();
});

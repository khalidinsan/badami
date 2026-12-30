import { create } from "zustand";
import { toast } from "sonner";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { CredentialRow, VaultConfigRow } from "@/types/db";
import type { ItemUrl } from "@/types/credential";
import * as credentialQueries from "@/db/queries/credentials";
import { emitDataChanged, onDataChanged } from "@/lib/dataEvents";
import { useActivityStore } from "@/stores/activityStore";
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
  /** 1: names are readable, as in older versions. 2: everything is encrypted. */
  format: 1 | 2;
  /** While false, nothing leads to format 2 */
  upgrade_available: boolean;
  /** Items whose stored data isn't what this vault wrote */
  damaged: number;
  /** A change of the whole vault isn't checked yet. Nothing can be read until then. */
  pending: boolean;
  /** Old text of the vault is still in a file on this computer */
  cleanup_pending: boolean;
}

/** A recovery copy of the whole vault on this computer */
export interface VaultBackup {
  id: string;
  created_at: string;
  /** What it was made before */
  reason: "upgrade" | "password" | "restore";
  items: number;
  size: number;
  password_hint: string | null;
  /** Which master password opens it. Null when none is set now. */
  opens_with: "current" | "older" | null;
  /** Made while a change wasn't checked, so its vault may need another password */
  is_unopened: boolean;
}

/** Something that isn't what it was before a change */
export interface VaultDifference {
  what: "missing" | "changed" | "edited" | "link";
  id: string;
  name: string | null;
}

/**
 * How a change of the whole vault ended. Done is "verified", and "saved" for a change of
 * the password in format 1, which isn't compared. "rejected" and "incomplete" changed
 * nothing: for the last one the user first has to accept what a copy can't bring back.
 * The others keep the vault closed.
 */
export interface VaultChange {
  state:
    | "saved"
    | "verified"
    | "rejected"
    | "incomplete"
    | "uncertain"
    | "not_downloaded"
    | "needs_password"
    | "not_verified";
  reason: string | null;
  differs: VaultDifference[];
  backup: VaultBackup | null;
  missing: string[];
}

export interface VaultProgress {
  step: "pull" | "copy" | "convert" | "verify";
  /** Over 1 when the vault changed meanwhile and it started again */
  attempt: number;
}

export interface TotpInput {
  /** Base32 */
  secret: string;
  digits: number;
  period: number;
  algorithm: string;
}

export interface CredentialInput {
  /** Null adds a credential */
  id: string | null;
  project_id: string | null;
  type: string;
  name: string;
  username: string | null;
  /** The first of `urls`, for types with an address */
  url: string | null;
  /** Leaving it out keeps the stored ones */
  urls?: ItemUrl[];
  service_name: string | null;
  environment: string;
  tags: string[];
  expires_at: string | null;
  notes: string | null;
  /** Leaving it out keeps it */
  favorite?: boolean;
  /** A null value keeps the stored one, as does leaving out the field */
  fields: { key: string; label: string; sensitive: boolean; value: string | null }[];
  env_vars: { id: string | null; key: string; value: string | null }[];
  removed_env_vars: string[];
  /** Null removes the TOTP secret, leaving it out keeps it */
  totp?: TotpInput | null;
}

export interface ImportResult {
  added: number;
  updated: number;
  skipped: number;
  /** What happens to each item, in the same order */
  results: ("added" | "updated" | "skipped")[];
}

/** Unlocking with Touch ID */
interface Biometric {
  supported: boolean;
  /** False without a finger enrolled, or while the lid is closed */
  available: boolean;
  enabled: boolean;
}
const NO_BIOMETRIC: Biometric = { supported: false, available: false, enabled: false };

interface CredentialState {
  /** All items but those in the trash. Project views filter them. Empty while the vault is locked. */
  credentials: CredentialRow[];
  trash: CredentialRow[];
  loaded: boolean;
  /** Why the first load failed. Never because the vault is locked. */
  error: unknown;
  /** Known while the vault is locked too */
  itemCount: number | null;
  expiryDates: string[];

  vaultStatus: VaultStatus;
  vaultConfig: VaultConfigRow | null;
  /** Why the vault didn't open, while `vaultStatus` is "error" */
  vaultError: unknown;
  biometric: Biometric;
  unreadableCount: number;
  passwordDropped: boolean;
  format: 1 | 2;
  upgradeAvailable: boolean;
  damagedCount: number;
  cleanupPending: boolean;
  /** A change of the whole vault whose end isn't known or checked yet. The vault is closed until then. */
  pendingChange: VaultChange | null;
  /** While a change of the whole vault runs */
  progress: VaultProgress | null;

  loadAllCredentials: () => Promise<void>;
  /** Add or update an item, all or nothing, and return its id. Rejects on failure. */
  saveCredential: (input: CredentialInput) => Promise<string>;
  /**
   * Add many items and merge them with the stored ones, all or nothing. A dry run only
   * tells what would happen. Rejects on failure.
   */
  importCredentials: (items: CredentialInput[], dryRun: boolean) => Promise<ImportResult>;
  /** The rest tell the user what happened, and never reject. */
  trashCredentials: (ids: string[]) => Promise<void>;
  restoreCredentials: (ids: string[]) => Promise<void>;
  /** Rejects when they are still there */
  purgeCredentials: (ids: string[]) => Promise<void>;
  setFavorite: (ids: string[], favorite: boolean) => Promise<void>;
  /** Rejects when nothing was moved */
  moveToProject: (ids: string[], projectId: string | null, projectName: string) => Promise<void>;

  /** Open the vault. Never rejects, and is safe to call again. */
  initVault: () => Promise<void>;
  lockVault: () => Promise<void>;
  /** Rejects with "WRONG_PASSWORD" or the cause. */
  unlockVault: (password: string) => Promise<void>;
  /** Rejects with "CANCELLED", "TOUCH_ID_OFF" when only the password works, or the cause. */
  unlockWithTouchId: () => Promise<void>;
  setTouchId: (enabled: boolean) => Promise<void>;
  /**
   * The next three change the whole vault. They reject only when nothing was changed,
   * and otherwise tell how it ended.
   */
  upgradeVault: (password: string) => Promise<VaultChange>;
  /**
   * `accepted` is the `missing` that the user agreed to, and `newDeviceKey` the consent to
   * go on without a lost key of this computer.
   */
  restoreVault: (
    id: string,
    password: string,
    accepted?: string[],
    newDeviceKey?: boolean,
  ) => Promise<VaultChange>;
  /** Set, change, or (with a null `newPassword`) remove the master password. */
  rekeyVault: (args: {
    currentPassword: string | null;
    newPassword: string | null;
    hint: string | null;
  }) => Promise<VaultChange>;
  /** Look again how a pending change ended. Changes nothing. */
  checkPendingChange: () => Promise<VaultChange>;
  /** Use the vault as it is, though the check found differences. */
  acceptChange: () => Promise<void>;
  /** Take the vault of the server, though this computer knows a newer format. */
  acceptDowngrade: () => Promise<void>;
  /** Continue without the secrets that need a lost device key. */
  replaceDeviceKey: () => Promise<void>;
  setVaultOptions: (options: { autoLockMinutes: number; lockOnSleep: boolean }) => Promise<void>;
}

let latestLoad = 0;

/** Names and addresses are secret too, so nothing of them stays in memory. */
const LOCKED: Partial<CredentialState> = {
  vaultStatus: "locked",
  credentials: [],
  trash: [],
  loaded: false,
  error: null,
};

function applyReport(report: VaultReport): Partial<CredentialState> {
  return {
    ...(report.is_locked ? LOCKED : { vaultStatus: "unlocked" }),
    vaultError: null,
    unreadableCount: report.unreadable,
    passwordDropped: report.password_dropped,
    format: report.format,
    upgradeAvailable: report.upgrade_available,
    damagedCount: report.damaged,
    cleanupPending: report.cleanup_pending,
    ...(!report.pending && { pendingChange: null }),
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

/** Run a change of the whole vault, and keep in mind how it ended until that is verified. */
async function changeVault(command: string, args: Record<string, unknown> = {}): Promise<VaultChange> {
  const { setState } = useCredentialStore;
  try {
    const change = await guardedWrite<VaultChange>(command, args);
    setState({ pendingChange: isSettled(change) ? null : change });
    // Reads the vault as it is now. Open views still hold values of the old key.
    await useCredentialStore.getState().initVault();
    if (change.state !== "rejected" && change.state !== "incomplete") {
      emitDataChanged("credentials");
      emitDataChanged("notifications");
    }
    return change;
  } finally {
    setState({ progress: null });
  }
}

const isSettled = ({ state }: VaultChange) =>
  state === "saved" || state === "verified" || state === "rejected" || state === "incomplete";

/** The password or a finger can be what the check of the last change waited for. */
async function unlock(command: string, args: Record<string, unknown> = {}): Promise<void> {
  const { getState, setState } = useCredentialStore;
  const wasPending = getState().pendingChange !== null;
  const report = await invoke<VaultReport>(command, args);
  setState(applyReport(report));
  if (report.pending) return getState().initVault();
  if (wasPending && !report.is_locked) {
    useActivityStore.getState().finishActivity("vault", {
      title: "The vault change worked",
      detail: "Every item was checked",
    });
  }
  await getState().loadAllCredentials();
}

const items = (count: number) => (count === 1 ? "Item" : `${count} items`);

/** Tell what went wrong, and show the list as it is stored again. */
async function change(action: () => Promise<unknown>, failed: string): Promise<boolean> {
  try {
    await action();
    emitDataChanged("credentials");
    return true;
  } catch (err) {
    toastError(failed, err);
    await useCredentialStore.getState().loadAllCredentials();
    return false;
  }
}

export const useCredentialStore = create<CredentialState>((set, get) => ({
  credentials: [],
  trash: [],
  loaded: false,
  error: null,
  itemCount: null,
  expiryDates: [],
  vaultStatus: "unknown",
  vaultConfig: null,
  vaultError: null,
  biometric: NO_BIOMETRIC,
  unreadableCount: 0,
  passwordDropped: false,
  format: 1,
  upgradeAvailable: false,
  damagedCount: 0,
  cleanupPending: false,
  pendingChange: null,
  progress: null,

  loadAllCredentials: async () => {
    if (get().vaultStatus === "unknown") return get().initVault();
    const load = ++latestLoad;
    const [outline, list] = await Promise.allSettled([
      credentialQueries.getVaultOutline(),
      invoke<CredentialRow[]>("vault_list"),
    ]);
    if (load !== latestLoad) return;
    if (outline.status === "fulfilled") {
      set({ itemCount: outline.value.count, expiryDates: outline.value.expiryDates });
    }
    if (list.status === "fulfilled") {
      set({
        credentials: list.value.filter((c) => !c.deleted_at),
        trash: list.value.filter((c) => c.deleted_at),
        loaded: true,
        error: null,
        vaultStatus: "unlocked",
      });
      return;
    }
    const error: unknown = list.reason;
    if (error === "VAULT_LOCKED") {
      // A vault that didn't open keeps its own screen, with the ways out
      if (get().vaultStatus !== "error") set(LOCKED);
    } else if (error === "VAULT_PENDING") {
      set({ credentials: [], trash: [], loaded: false, error });
    } else if (get().loaded) {
      // Screens show the error themselves until there is a list
      toastError("Couldn't refresh the items", error, get().loadAllCredentials);
    } else set({ error });
  },

  saveCredential: async (credential) => {
    const id = await guardedWrite<string>("credential_save", { credential });
    emitDataChanged("credentials", id);
    return id;
  },

  importCredentials: async (list, dryRun) => {
    const result = await guardedWrite<ImportResult>("credential_import", { items: list, dryRun });
    if (!dryRun) emitDataChanged("credentials");
    return result;
  },

  trashCredentials: async (ids) => {
    const gone = new Set(ids);
    set((s) => ({ credentials: s.credentials.filter((c) => !gone.has(c.id)) }));
    if (await change(() => guardedWrite("credential_trash", { ids }), "Couldn't move it to the trash")) {
      toast.success(`${items(ids.length)} moved to the trash`, {
        action: { label: "Undo", onClick: () => void get().restoreCredentials(ids) },
      });
    }
  },

  restoreCredentials: async (ids) => {
    await change(() => guardedWrite("credential_restore", { ids }), "Couldn't restore it");
  },

  purgeCredentials: async (ids) => {
    await guardedWrite("credential_purge", { ids });
    emitDataChanged("credentials");
  },

  setFavorite: async (ids, on) => {
    const changing = new Set(ids);
    set((s) => ({
      credentials: s.credentials.map((c) => (changing.has(c.id) ? { ...c, favorite: on ? 1 : 0 } : c)),
    }));
    await change(
      () => Promise.all(ids.map((id) => guardedWrite("credential_favorite", { id, on }))),
      "Couldn't change the favorites",
    );
  },

  moveToProject: async (ids, projectId, projectName) => {
    await guardedWrite("credential_set_project", { ids, projectId });
    emitDataChanged("credentials");
    toast.success(
      projectId ? `${items(ids.length)} moved to ${projectName}` : `${items(ids.length)} taken out of the project`,
    );
  },

  initVault: async () => {
    try {
      const report = await invoke<VaultReport>("vault_init");
      const [config, pendingChange] = await Promise.all([
        credentialQueries.getVaultConfig(),
        invoke<VaultChange | null>("vault_pending_change"),
      ]);
      set({ ...applyReport(report), vaultConfig: config ?? null, pendingChange });
    } catch (vaultError) {
      console.error(vaultError);
      set({ ...LOCKED, vaultStatus: "error", vaultError, pendingChange: null });
    }
    // Only an extra way in, so without an answer the password is asked for
    void invoke<Biometric>("vault_biometric_status").then(
      (biometric) => set({ biometric }),
      () => set({ biometric: NO_BIOMETRIC }),
    );
    await get().loadAllCredentials();
  },

  lockVault: async () => {
    try {
      await invoke("vault_lock");
      latestLoad++;
      set(LOCKED);
    } catch (err) {
      console.error("Couldn't lock the vault", err);
      useActivityStore.getState().failActivity("vault", {
        title: "Couldn't lock the vault",
        detail: errorText(err),
        action: { label: "Try again", run: () => void get().lockVault() },
      });
    }
  },

  unlockVault: (password) => unlock("vault_unlock", { password }),

  unlockWithTouchId: async () => {
    try {
      await unlock("vault_biometric_unlock");
    } catch (err) {
      if (err === "TOUCH_ID_OFF") set((s) => ({ biometric: { ...s.biometric, enabled: false } }));
      throw err;
    }
  },

  setTouchId: async (enabled) => {
    await invoke(enabled ? "vault_biometric_enable" : "vault_biometric_disable");
    set((s) => ({ biometric: { ...s.biometric, enabled } }));
  },

  rekeyVault: (args) => changeVault("vault_rekey", args),
  upgradeVault: (password) => changeVault("vault_upgrade", { password }),
  restoreVault: (id, password, accepted = [], newDeviceKey = false) =>
    changeVault("vault_restore", { id, password, accepted, newDeviceKey }),
  checkPendingChange: () => changeVault("vault_check_change"),

  acceptChange: async () => {
    try {
      await invoke("vault_accept_change");
    } catch (err) {
      await get().initVault();
      // Accepted, and the vault has a problem of its own, which its screen shows
      if (!get().pendingChange) return;
      throw err;
    }
    await get().initVault();
    emitDataChanged("credentials");
  },

  acceptDowngrade: async () => {
    await invoke("vault_accept_downgrade");
    await get().initVault();
  },

  replaceDeviceKey: async () => {
    set(applyReport(await invoke<VaultReport>("vault_replace_device_key")));
    await get().loadAllCredentials();
  },

  setVaultOptions: async ({ autoLockMinutes, lockOnSleep }) => {
    await invoke("vault_set_options", { autoLockMinutes, lockOnSleep });
    set((s) => ({
      vaultConfig: s.vaultConfig && {
        ...s.vaultConfig,
        auto_lock_minutes: autoLockMinutes,
        lock_on_sleep: lockOnSleep ? 1 : 0,
      },
    }));
  },
}));

// Deleting a project changes the project of its credentials
onDataChanged(["credentials", "projects"], ({ kind }) => {
  const { loadAllCredentials, initVault } = useCredentialStore.getState();
  // A sync can bring in another master password
  if (kind === "all") void initVault();
  else void loadAllCredentials();
});

listen<VaultProgress>("vault-progress", ({ payload }) => {
  useCredentialStore.setState({ progress: payload });
}).catch((err) => console.error("Couldn't follow the vault", err));

// The browser, Quick Access, another window, or sleep changed the items or locked the vault
listen("vault-changed", () => {
  const { vaultStatus, initVault } = useCredentialStore.getState();
  if (vaultStatus !== "unknown") void initVault();
}).catch((err) => console.error("Couldn't listen to the vault", err));

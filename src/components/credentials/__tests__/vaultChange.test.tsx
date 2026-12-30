// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { VaultChange } from "@/stores/credentialStore";

let answers: Record<string, unknown>;
const calls: [string, any][] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: any) => {
    calls.push([command, args]);
    const answer = answers[command];
    if (answer instanceof Error) throw answer.message;
    return answer ?? null;
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/db/queries/credentials", () => ({
  getVaultOutline: async () => ({ count: 1, expiryDates: [] }),
  getVaultConfig: async () => ({ has_master_password: 1 }),
}));

const { useCredentialStore } = await import("@/stores/credentialStore");
const { useSyncStore } = await import("@/stores/syncStore");
const { VaultDialogs } = await import("../VaultDialogs");
const { openVaultDialog, useVaultDialog } = await import("../credentialsView");
const { useConfirmStore } = await import("@/lib/confirm");
const { VaultGate, VaultProblem } = await import("../VaultGate");
const { useSettingsStore } = await import("@/stores/settingsStore");
const { VaultSettings } = await import("../VaultSettings");
const { resolveCredentialField } = await import("@/lib/credentialSecret");

let root: Root;
let host: HTMLElement;
const page = () => document.body.textContent ?? "";
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === name)!;
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
const click = async (name: string) => {
  await act(async () => button(name).click());
  await settle();
};
async function typePassword(value: string) {
  const input = document.querySelector<HTMLInputElement>("input[type=password]")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const ended = (state: VaultChange["state"], reason: string | null = null): VaultChange => ({ state, reason, differs: [], backup: null });
const report = { is_locked: false, unreadable: 0, password_dropped: false, format: 1, upgrade_available: true, damaged: 0, cleanup_pending: false };

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  answers = { vault_init: report, vault_list: [], vault_backups: [], vault_old_copies: [] };
  useSyncStore.setState({ enabled: true });
  await useCredentialStore.getState().initVault();
  calls.length = 0;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  openVaultDialog("upgrade");
  await act(async () => root.render(<VaultDialogs />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useVaultDialog.setState({ open: null });
  vi.unstubAllGlobals();
});

async function upgrade() {
  await typePassword("pw");
  await act(async () => document.querySelector<HTMLElement>("[role=checkbox]")?.click());
  await click("Encrypt them");
}

it("starts only with the password and the other computers confirmed", async () => {
  expect(button("Encrypt them").disabled).toBe(true);
  await typePassword("pw");
  expect(button("Encrypt them").disabled).toBe(true);
  await upgrade();
  expect(calls).toContainEqual(["vault_upgrade", { password: "pw" }]);
});

it.each(["uncertain", "not_downloaded"] as const)("never says done when the end is %s", async (state) => {
  answers.vault_upgrade = ended(state);
  answers.vault_pending_change = ended(state);
  await upgrade();
  expect(page()).not.toMatch(/Done|are encrypted now/);
  expect(useCredentialStore.getState().pendingChange?.state).toBe(state);

  // Still unknown after a failed look
  answers.vault_check_change = new Error("offline");
  await click("Check again");
  expect(page()).toContain("Couldn't look. offline");
  expect(page()).not.toContain("Done and checked");

  answers.vault_check_change = ended("verified");
  answers.vault_pending_change = null;
  await click("Check again");
  expect(page()).toContain("Done and checked");
  expect(useCredentialStore.getState().pendingChange).toBeNull();
});

it("says that nothing changed when it was refused, before or after the server was asked", async () => {
  answers.vault_upgrade = new Error("WRONG_PASSWORD");
  await upgrade();
  expect(page()).toMatch(/Nothing was changed.*Wrong password/);
  answers.vault_upgrade = ended("rejected", "The vault is too big for one change.");
  await typePassword("pw");
  await click("Encrypt them");
  expect(page()).toMatch(/Nothing was changed.*too big/);
  expect(button("Encrypt them")).toBeDefined();
});

it("shows a change that altered items as a problem, with the copies", async () => {
  answers.vault_list = [{ id: "c", name: "Bank" }];
  answers.vault_upgrade = { ...ended("not_verified"), differs: ["c"] };
  await upgrade();
  expect(page()).toMatch(/not everything is as it was.*1 item differs: Bank/);
  expect(page()).not.toMatch(/Done|are encrypted now/);
  await click("Recovery copies");
  expect(useVaultDialog.getState().open).toBe("backups");
});

it("knows after a restart that a change isn't checked", async () => {
  answers.vault_pending_change = ended("uncertain");
  await useCredentialStore.getState().initVault();
  expect(useCredentialStore.getState().pendingChange?.state).toBe("uncertain");
});

it("shows a downgraded vault as closed, with the copies as the way out", async () => {
  answers.vault_init = new Error("VAULT_DOWNGRADED");
  answers.vault_list = new Error("VAULT_LOCKED");
  await useCredentialStore.getState().initVault();
  useVaultDialog.setState({ open: null });
  await act(async () => root.render(<VaultProblem />));
  expect(useCredentialStore.getState().vaultStatus).toBe("error");
  expect(page()).toContain("older kind of vault");
  expect(page()).not.toContain("VAULT_");
  await click("Recovery copies");
  expect(useVaultDialog.getState().open).toBe("backups");
});

it("never uses a value of a damaged item", async () => {
  answers.credential_get = {
    credential: { id: "c", name: "", damaged: true },
    fields: [{ field_key: "password", plain_value: "forged" }],
    env_vars: [],
    totp: null,
  };
  await expect(resolveCredentialField("c", "password")).rejects.toThrow("is damaged");
});

it("accepts a downgraded vault only after a clear question", async () => {
  answers.vault_init = new Error("VAULT_DOWNGRADED");
  answers.vault_list = new Error("VAULT_DOWNGRADED");
  await useCredentialStore.getState().initVault();
  useVaultDialog.setState({ open: null });
  await act(async () => root.render(<VaultProblem />));
  await click("I restored it myself");
  const [question] = useConfirmStore.getState().queue;
  expect(question.description).toContain("someone else may have changed");
  expect(calls.map(([c]) => c)).not.toContain("vault_accept_downgrade");
  await act(async () => question.resolve("cancel"));
  expect(calls.map(([c]) => c)).not.toContain("vault_accept_downgrade");
  await click("I restored it myself");
  await act(async () => useConfirmStore.getState().queue[0].resolve("confirm"));
  expect(calls.map(([c]) => c)).toContain("vault_accept_downgrade");
});

it("offers nothing of the new format while the backend has it off", async () => {
  useVaultDialog.setState({ open: null });
  useSettingsStore.setState({ loaded: true, settings: {} });
  answers.vault_biometric_status = { supported: false, available: false, enabled: false };
  for (const available of [true, false]) {
    answers.vault_init = { ...report, upgrade_available: available };
    await act(async () => useCredentialStore.getState().initVault());
    await act(async () => root.render(<VaultSettings key={String(available)} />));
    expect(page().includes("Encrypt them")).toBe(available);
    expect(page().includes("Recovery copies")).toBe(available);
    await act(async () => root.render(<VaultGate key={String(available)}>items</VaultGate>));
    expect(/upgrade|encrypt/i.test(page())).toBe(available);
  }
});

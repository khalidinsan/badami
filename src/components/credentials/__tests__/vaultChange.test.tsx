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
const { TooltipProvider } = await import("@/components/ui/tooltip");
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
const ended = (state: VaultChange["state"], reason: string | null = null): VaultChange => ({ state, reason, differs: [], backup: null, missing: [] });
const report = { is_locked: false, unreadable: 0, password_dropped: false, format: 1, upgrade_available: true, damaged: 0, pending: false, cleanup_pending: false };

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  answers = { vault_biometric_status: { supported: false, available: false, enabled: false }, vault_init: report, vault_list: [], vault_backups: [], vault_old_copies: [] };
  useSyncStore.setState({ enabled: true });
  await useCredentialStore.getState().initVault();
  calls.length = 0;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  openVaultDialog("upgrade");
  await act(async () => root.render(<TooltipProvider><VaultDialogs /></TooltipProvider>));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useVaultDialog.setState({ open: null });
  vi.unstubAllGlobals();
});

async function upgrade() {
  await typePassword("pw");
  await click("Encrypt names");
}

it("asks only for the password", async () => {
  expect(document.querySelector("[role=checkbox]")).toBeNull();
  await click("Encrypt names");
  expect(page()).toContain("Enter your master password");
  expect(calls.map(([c]) => c)).not.toContain("vault_upgrade");
  expect(page()).toContain("Badami 1.20.0 and older can't open the vault afterwards");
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
  await click("Encrypt names");
  expect(page()).toMatch(/Nothing was changed.*too big/);
  expect(button("Encrypt names")).toBeDefined();
});

it("shows a change that altered items as a problem, with the copies", async () => {
  const change = {
    ...ended("not_verified"),
    differs: [
      { what: "changed", id: "c", name: "Bank" },
      { what: "missing", id: "d", name: null },
      { what: "missing", id: "e", name: null },
    ],
  };
  answers.vault_upgrade = change;
  answers.vault_pending_change = change;
  await upgrade();
  expect(page()).toMatch(/isn't what it should be.*2 items are missing\..*1 item isn't what it was: Bank\./);
  expect(page()).not.toMatch(/Done|are encrypted now/);
  // Looking at the copies decides nothing
  await click("Restore the copy");
  expect(calls.map(([c]) => c)).not.toContain("vault_accept_change");
  expect(useCredentialStore.getState().pendingChange?.state).toBe("not_verified");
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
  for (const available of [true, false]) {
    answers.vault_init = { ...report, upgrade_available: available };
    await act(async () => useCredentialStore.getState().initVault());
    await act(async () => root.render(<VaultSettings key={String(available)} />));
    expect(page().includes("Encrypt names")).toBe(available);
    expect(page().includes("Recovery copies")).toBe(available);
    await act(async () => root.render(<VaultGate key={String(available)}>items</VaultGate>));
    expect(/upgrade|encrypt/i.test(page())).toBe(available);
  }
});

const locked = { ...report, is_locked: true, pending: true, format: 2 };

it("asks for the password after a restart, and checks the change with it", async () => {
  useVaultDialog.setState({ open: null });
  answers.vault_init = locked;
  answers.vault_list = new Error("VAULT_PENDING");
  answers.vault_pending_change = ended("needs_password");
  await act(async () => useCredentialStore.getState().initVault());
  await act(async () => root.render(<VaultGate>items</VaultGate>));
  expect(page()).toContain("Badami checks every item");

  answers.vault_unlock = new Error("WRONG_PASSWORD");
  await typePassword("bad");
  await act(async () => document.querySelector<HTMLElement>("[type=submit]")!.click());
  await settle();
  expect(page()).toContain("Wrong password");

  const open = { ...locked, is_locked: false, pending: false };
  Object.assign(answers, { vault_unlock: open, vault_init: open, vault_list: [], vault_pending_change: null });
  await typePassword("pw");
  await act(async () => document.querySelector<HTMLElement>("[type=submit]")!.click());
  await settle();
  expect(useCredentialStore.getState()).toMatchObject({ vaultStatus: "unlocked", pendingChange: null });
});

it("stays closed after the password when the check finds a difference", async () => {
  useVaultDialog.setState({ open: null });
  Object.assign(answers, { vault_init: locked, vault_unlock: locked, vault_list: new Error("VAULT_PENDING") });
  answers.vault_pending_change = ended("needs_password");
  await act(async () => useCredentialStore.getState().initVault());
  await act(async () => root.render(<VaultGate>the items</VaultGate>));
  answers.vault_pending_change = ended("not_verified");
  await typePassword("pw");
  await act(async () => document.querySelector<HTMLElement>("[type=submit]")!.click());
  await settle();
  expect(page()).toContain("stays closed until you decide");
  expect(page()).not.toContain("the items");

  await click("Use it as it is");
  expect(calls.map(([c]) => c)).not.toContain("vault_accept_change");
  // Taken as it is, and it turns out to be an older kind of vault
  answers.vault_accept_change = answers.vault_init = new Error("VAULT_DOWNGRADED");
  answers.vault_pending_change = null;
  await act(async () => useConfirmStore.getState().queue[0].resolve("confirm"));
  await settle();
  expect(calls.map(([c]) => c)).toContain("vault_accept_change");
  expect(page()).toContain("older kind of vault");
});

it("restores a copy that can't bring back everything only after saying so", async () => {
  const copy = { id: "b", created_at: "2026-01-01T00:00:00Z", reason: "password", items: 1, size: 1, password_hint: null, opens_with: null, is_unopened: true };
  answers.vault_backups = [copy];
  const missing = ['The SSH key "Key" can\'t come back, because another key has that name now.'];
  answers.vault_restore = { ...ended("incomplete"), missing };
  await act(async () => openVaultDialog("backups"));
  await settle();
  expect(page()).toContain("may need a different master password");
  await click("Restore");
  await typePassword("pw");
  await click("Restore copy");
  expect(page()).toContain(missing[0]);
  answers.vault_restore = ended("verified");
  await click("Restore without them");
  expect(calls.filter(([c]) => c === "vault_restore").map(([, args]) => args)).toEqual([
    { id: "b", password: "pw", accepted: [], newDeviceKey: false },
    { id: "b", password: "pw", accepted: missing, newDeviceKey: false },
  ]);
  expect(page()).toContain("Done and checked");
});

it("offers the copy and its hint when the new password is forgotten", async () => {
  useVaultDialog.setState({ open: null });
  Object.assign(answers, { vault_init: locked, vault_list: new Error("VAULT_PENDING") });
  const backup = { id: "b", created_at: "2026-01-01T00:00:00Z", reason: "password", items: 1, size: 1, password_hint: "old one", opens_with: "older", is_unopened: false };
  answers.vault_pending_change = { ...ended("needs_password"), backup };
  await act(async () => useCredentialStore.getState().initVault());
  await act(async () => root.render(<VaultGate>items</VaultGate>));
  expect(page()).toContain("Its hint: old one");
  await click("Restore the copy from before");
  expect(useVaultDialog.getState().open).toBe("backups");
  expect(calls.map(([c]) => c)).not.toContain("vault_accept_change");
});

it("makes a new device key during a restore only after a yes", async () => {
  answers.vault_backups = [{ id: "b", created_at: "2026-01-01T00:00:00Z", reason: "password", items: 1, size: 1, password_hint: null, opens_with: null, is_unopened: false }];
  answers.vault_restore = new Error("DEVICE_KEY_MISSING");
  await act(async () => openVaultDialog("backups"));
  await settle();
  await click("Restore");
  await typePassword("pw");
  const restores = () => calls.filter(([c]) => c === "vault_restore").map(([, args]) => args.newDeviceKey);
  await click("Restore copy");
  await act(async () => useConfirmStore.getState().queue[0].resolve("cancel"));
  await settle();
  expect(restores()).toEqual([false]);

  await click("Restore copy");
  answers.vault_restore = ended("verified");
  await act(async () => useConfirmStore.getState().queue[0].resolve("confirm"));
  await settle();
  expect(restores()).toEqual([false, false, true]);
  expect(calls.map(([c]) => c)).not.toContain("vault_replace_device_key");
  expect(page()).toContain("Done and checked");
});

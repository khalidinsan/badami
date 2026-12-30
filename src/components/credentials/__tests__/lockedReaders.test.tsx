// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CredentialRow } from "@/types/db";

let locked = true;
const commands: string[] = [];

const item = (id: string, values: Partial<CredentialRow> = {}) =>
  ({
    id, type: "server_access", name: `Name of ${id}`, username: "ana", url: null, urls: [], service_name: null,
    environment: "none", tags: null, notes: null, project_id: null, expires_at: "2020-01-01", has_totp: 0, favorite: 0,
    deleted_at: null, last_used_at: null, sort_order: 0, created_at: "2024", updated_at: "2024", damaged: false, ...values,
  }) as CredentialRow;

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/db/client", () => ({ db: {} }));
// What a locked vault leaves readable. Reading names here would give blanks.
vi.mock("@/db/queries/credentials", () => ({
  getVaultOutline: async () => ({ count: 2, expiryDates: ["2020-01-01"] }),
  getVaultConfig: async () => ({ has_master_password: 1, auto_lock_minutes: 15 }),
}));
const notifyOncePerDay = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useReminderChecker", () => ({ notifyOncePerDay }));

const { useCredentialStore } = await import("@/stores/credentialStore");
const { LinkedCredential } = await import("@/components/api/LinkedCredential");
const { CredentialPicker } = await import("@/components/api/CredentialPicker");
const { UnlockDialog } = await import("../UnlockDialog");
const { resolveCredentialField } = await import("@/lib/credentialSecret");
const { useExpiryCheck } = await import("@/hooks/useExpiryCheck");

let host: HTMLElement;
let root: Root;
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
async function render(node: ReactNode) {
  await act(async () => root.render(node));
  await settle();
}
const page = () => document.body.textContent ?? "";
const button = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name);

async function unlock() {
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Master password"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "right");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Unlock vault")!.click());
  await settle();
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  locked = true;
  commands.length = 0;
  notifyOncePerDay.mockReset();
  invoke.mockReset().mockImplementation(async (command: string, args: any) => {
    commands.push(command);
    const report = () => ({ is_locked: locked, unreadable: 0, password_dropped: false, format: 1, upgrade_available: false, damaged: 0, cleanup_pending: false });
    const guarded = <T,>(value: T) => {
      if (locked) throw "VAULT_LOCKED";
      return value;
    };
    switch (command) {
      case "vault_init": return report();
      case "vault_unlock": locked = false; return report();
      case "vault_lock": locked = true; return null;
      case "vault_biometric_status": return { supported: false, available: false, enabled: false };
      case "vault_list": return guarded([item("c1"), item("c2", { deleted_at: "2025" })]);
      case "credential_get":
        return guarded(
          args.id === "gone"
            ? null
            : { credential: item(args.id), fields: [{ field_key: "password", is_sensitive: 1, secret: "x" }], env_vars: [], totp: null },
        );
      case "credential_decrypt_field": return guarded("the-secret");
    }
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  useCredentialStore.setState(useCredentialStore.getInitialState(), true);
  await useCredentialStore.getState().initVault();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("treats a locked vault as locked, not as empty or failed", () => {
  expect(useCredentialStore.getState()).toMatchObject({
    vaultStatus: "locked", credentials: [], loaded: false, error: null, itemCount: 2, expiryDates: ["2020-01-01"],
  });
});

it("forgets the names when it locks", async () => {
  await useCredentialStore.getState().unlockVault("right");
  expect(useCredentialStore.getState().credentials).toHaveLength(1);
  await useCredentialStore.getState().lockVault();
  expect(JSON.stringify(useCredentialStore.getState())).not.toContain("Name of");
});

it("drops a list that arrives after the vault was locked", async () => {
  await useCredentialStore.getState().unlockVault("right");
  let answer: (list: CredentialRow[]) => void = () => {};
  invoke.mockImplementation((command: string) =>
    command === "vault_list" ? new Promise((resolve) => (answer = resolve)) : Promise.resolve(null),
  );
  const load = useCredentialStore.getState().loadAllCredentials();
  await useCredentialStore.getState().lockVault();
  answer([item("late")]);
  await load;
  expect(useCredentialStore.getState()).toMatchObject({ vaultStatus: "locked", credentials: [] });
});

describe("a link to a credential", () => {
  it("says locked instead of deleted, and shows the name after unlocking there", async () => {
    await render(<><LinkedCredential credentialId="c1" field="password" onUnlink={vi.fn()} /><UnlockDialog /></>);
    expect(page()).toContain("in the locked vault");
    expect(page()).not.toContain("not found");
    await act(async () => button("Unlock")!.click());
    await unlock();
    expect(page()).toContain("Name of c1");
  });

  it("still knows an item in the trash, and one that is really gone", async () => {
    await useCredentialStore.getState().unlockVault("right");
    await render(<LinkedCredential credentialId="c2" field="password" onUnlink={vi.fn()} />);
    expect(page()).toMatch(/Name of c2.*in the trash/);
    await render(<LinkedCredential credentialId="gone" field="password" onUnlink={vi.fn()} />);
    expect(page()).toContain("not found");
  });

  it("asks once for several connections, then gives each its password", async () => {
    await render(<UnlockDialog />);
    const both = Promise.all([resolveCredentialField("c1", "password"), resolveCredentialField("c2", "password")]);
    await settle();
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    await unlock();
    await expect(both).resolves.toEqual(["the-secret", "the-secret"]);
  });

  it("fails with the reason when the user doesn't unlock, or the window can't ask", async () => {
    await expect(resolveCredentialField("c1", "password")).rejects.toBe("VAULT_LOCKED");
    await render(<UnlockDialog />);
    const value = resolveCredentialField("c1", "password");
    const failed = expect(value).rejects.toBe("VAULT_LOCKED");
    await settle();
    await act(async () => button("Close")?.click() ?? [...document.querySelectorAll("button")].find((b) => b.textContent === "Close")!.click());
    await failed;
  });
});

it("a change that isn't checked closes the vault everywhere, and says so", async () => {
  await useCredentialStore.getState().unlockVault("right");
  const answer = invoke.getMockImplementation()!;
  const change = { state: "uncertain", reason: null, differs: [], backup: null };
  invoke.mockImplementation(async (command: string, args: any) => {
    if (command === "vault_pending_change") return change;
    if (command === "vault_list" || command === "credential_get") throw "VAULT_PENDING";
    return answer(command, args);
  });
  await useCredentialStore.getState().initVault();
  expect(useCredentialStore.getState()).toMatchObject({ credentials: [], loaded: false });
  await render(<CredentialPicker open onClose={vi.fn()} onSelect={vi.fn()} />);
  expect(page()).toContain("closed until its last change is checked");
  expect(page()).not.toContain("No credentials yet");
  await expect(resolveCredentialField("c1", "password")).rejects.toBe("VAULT_PENDING");
});

it("the picker offers to unlock instead of an empty list", async () => {
  await render(<CredentialPicker open onClose={vi.fn()} onSelect={vi.fn()} />);
  expect(page()).toContain("Your credentials are locked.");
  expect(page()).not.toContain("No credentials yet");
  expect(button("Unlock")).toBeDefined();
});

it("the expiry notice works while locked, and stores no names with a master password", async () => {
  const Check = () => (useExpiryCheck(), null);
  await render(<Check />);
  await act(() => useCredentialStore.getState().unlockVault("right"));
  expect(notifyOncePerDay).toHaveBeenCalled();
  for (const [, title, body] of notifyOncePerDay.mock.calls) {
    expect(title).toBe("A credential expires soon");
    expect(body()).not.toContain("Name of");
  }
});

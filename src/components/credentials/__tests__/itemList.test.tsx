// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CredentialRow } from "@/types/db";
import type { StoredCredential } from "@/lib/vaultItems";

const copyFromItem = vi.hoisted(() => vi.fn());
vi.mock("../itemActions", () => ({ copyFromItem, confirmPurge: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/lib/platform", () => ({ isMacOS: () => true }));

const { handleItemKey, useItemSelection } = await import("../useItemSelection");
const { filterItems, sortItems } = await import("../itemFilter");
const { restorePatch } = await import("../HistoryDialog");
const { emptyPatch, patchInput } = await import("@/lib/credentialPatch");
const { useCredentialStore } = await import("@/stores/credentialStore");

const item = (id: string, values: Partial<CredentialRow> = {}) =>
  ({ id, type: "web_login", name: id, username: null, url: null, urls: [], tags: null, notes: null, project_id: null, environment: "none", favorite: 0, has_totp: 0, deleted_at: null, last_used_at: null, damaged: false, created_at: "", updated_at: "", ...values }) as CredentialRow;

let root: Root;
let host: HTMLElement;
let chosen: string[] = [];
const trashed = vi.fn();
const view = vi.fn();

function List({ items }: { items: CredentialRow[] }) {
  const list = useRef<HTMLDivElement>(null);
  const selection = useItemSelection(items);
  chosen = selection.items.map((c) => c.id);
  const views = { viewingId: null, view } as any;
  return (
    <div onKeyDown={(e) => handleItemKey(e.nativeEvent, list, items, views, selection) && e.preventDefault()}>
      <input type="search" />
      <div ref={list}>
        {items.map((c) => <button key={c.id} data-item={c.id} />)}
        <button data-item="fading" />
      </div>
    </div>
  );
}
const show = (items: CredentialRow[]) => act(() => root.render(<List items={items} />));
const press = (key: string, init: KeyboardEventInit = {}) =>
  act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })));
const focused = () => (document.activeElement as HTMLElement).dataset.item;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Element.prototype.scrollIntoView = () => {};
  copyFromItem.mockReset();
  trashed.mockReset();
  useCredentialStore.setState({ trashCredentials: trashed });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const three = [item("a"), item("b"), item("c")];

it("moves with the arrows, and never to a row that left the list", () => {
  show(three);
  host.querySelector("input")!.focus();
  press("ArrowDown");
  expect(focused()).toBe("a");
  press("ArrowUp");
  expect(focused()).toBe("a");
  press("End");
  expect(focused()).toBe("c");
  press("ArrowDown");
  expect(focused()).toBe("c");
});

it("copies with Cmd and C, U, or T, but not from a field or without Cmd", () => {
  show(three);
  host.querySelector<HTMLElement>("[data-item=b]")!.focus();
  for (const key of ["c", "u", "t"]) press(key, { metaKey: true });
  expect(copyFromItem.mock.calls.map(([c, what]) => [c.id, what])).toEqual([["b", "password"], ["b", "username"], ["b", "code"]]);
  press("c", { ctrlKey: true });
  press("c");
  host.querySelector("input")!.focus();
  press("c", { metaKey: true });
  press("Backspace");
  expect(copyFromItem).toHaveBeenCalledTimes(3);
  expect(trashed).not.toHaveBeenCalled();
});

it("only acts on chosen items that are still shown", () => {
  show(three);
  host.querySelector<HTMLElement>("[data-item=a]")!.focus();
  press(" ");
  press("ArrowDown", { shiftKey: true });
  press("ArrowDown", { shiftKey: true });
  expect(chosen).toEqual(["a", "b", "c"]);
  show([three[1], three[2]]);
  expect(chosen).toEqual(["b", "c"]);
  host.querySelector<HTMLElement>("[data-item=b]")!.focus();
  press("Delete");
  expect(trashed).toHaveBeenCalledWith(["b", "c"]);
});

it("searches all metadata by every word, and filters by state", () => {
  const list = [
    item("Mail", { notes: "Ask Budi", tags: '["ops"]', urls: [{ url: "https://a.test", match: "domain" }, { url: "https://second.test", match: "host" }] }),
    item("Bank", { favorite: 1, has_totp: 1 }),
  ];
  const health = new Map([["Bank", { id: "Bank", weak: true, reusedWith: ["x"], oldDays: 400, insecureUrl: false }]]);
  const find = (search: string, state: any = "all") =>
    filterItems(list, { search, state, type: "all", environment: "all", project: "all" }, health, () => "Shop").map((c) => c.id);
  expect(find("budi OPS second.test shop")).toEqual(["Mail"]);
  expect(find("budi bank")).toEqual([]);
  for (const state of ["favorite", "weak", "reused", "old"]) expect(find("", state)).toEqual(["Bank"]);
  expect(find("", "no_totp")).toEqual(["Mail"]);
});

it("sorts never used items last", () => {
  const list = [item("never"), item("old", { last_used_at: "2024" }), item("new", { last_used_at: "2025" })];
  expect(sortItems(list, "used").map((c) => c.id)).toEqual(["new", "old", "never"]);
});

it("keeps the addresses when something else changes, also of a type without a field for them", () => {
  const urls = [{ url: "https://a.test", match: "domain" as const }, { url: "https://b.test", match: "host" as const }];
  const stored = (type: string) =>
    ({ credential: item("x", { type, url: "https://a.test", urls }), fields: [], envVars: [], totp: undefined }) as StoredCredential;
  const password = emptyPatch();
  password.fields.set("password", { label: "Password", sensitive: true, value: "new" });
  for (const type of ["database", "web_login"] as const) {
    const input = patchInput(stored(type), type, password);
    expect(input.url).toBe("https://a.test");
    expect(input.urls).toBeUndefined();
  }
  const address = emptyPatch();
  address.fields.set("url", { label: "URL", sensitive: false, value: "https://c.test" });
  expect(patchInput(stored("web_login"), "web_login", address).urls).toEqual([{ url: "https://c.test", match: "domain" }, urls[1]]);
});

it("restores an old value without touching anything else", () => {
  const stored = { envVars: [{ id: "v1", var_key: "TOKEN" }], totp: { digits: 8, period_seconds: 60, algorithm: "SHA256" } } as StoredCredential;
  const entry = (field_key: string) => ({ field_key, field_label: "Label" });
  expect([...restorePatch(stored, entry("password"), "old").fields]).toEqual([["password", { label: "Label", sensitive: true, value: "old" }]]);
  expect([...restorePatch(stored, entry("env:TOKEN"), "old").envVars]).toEqual([["v1", { key: "TOKEN", value: "old" }]]);
  expect(restorePatch(stored, entry("totp"), "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP").totp).toMatchObject({ digits: 8, period: 60, algorithm: "SHA256" });
});

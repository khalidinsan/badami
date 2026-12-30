import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import { VAULT_MIGRATION, vaultCommand } from "./fakeVault";
import { SecretError, type ToolArgs, type ToolOutcome } from "../types";

let sqlite: DatabaseSync;
let locked: boolean;
let clipboard: string | null;

/** Stands in for the vault key. Values of another key can't be decrypted. */
const encrypt = (value: string, key = "K") => ({
  encrypted: JSON.stringify([...Buffer.from(key + value)].map((b) => b ^ 0x55)),
  iv: JSON.stringify([Math.floor(Math.random() * 1e9)]),
});
function decrypt(bytes: number[]): string {
  if (locked) throw "Vault is locked. Open Credentials to unlock it, then try again.";
  const text = Buffer.from(bytes.map((b) => b ^ 0x55)).toString();
  if (text[0] !== "K") throw "This value can't be decrypted with the vault's key.";
  return text.slice(1);
}

let clock = 0;
/** The same writes as `save` in credentials.rs */
function saveCredential(c: any): string {
  if (locked) throw "Vault is locked. Open Credentials to unlock it, then try again.";
  const run = (sql: string, ...params: any[]) => sqlite.prepare(sql).run(...params);
  const id = c.id ?? crypto.randomUUID();
  const updated = new Date(Date.now() + ++clock * 1000).toISOString();
  const tags = c.tags.length > 0 ? JSON.stringify(c.tags) : null;
  if (!c.id) {
    run(
      "INSERT INTO credentials (id, type, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      ...[id, c.type, c.name, updated, updated],
    );
  }
  run(
    `UPDATE credentials SET project_id = ?, type = ?, name = ?, username = ?, url = ?, service_name = ?,
       environment = ?, tags = ?, expires_at = ?, notes = ?, updated_at = ? WHERE id = ?`,
    ...[c.project_id, c.type, c.name, c.username, c.url, c.service_name],
    ...[c.environment, tags, c.expires_at, c.notes, updated, id],
  );
  c.fields.forEach((f: any, order: number) => {
    if (f.value === null) {
      run("UPDATE credential_fields SET field_order = ? WHERE credential_id = ? AND field_key = ?", order, id, f.key);
      return;
    }
    run("DELETE FROM credential_fields WHERE credential_id = ? AND field_key = ?", id, f.key);
    if (!f.value && !f.sensitive) return;
    const secret = f.sensitive ? encrypt(f.value) : null;
    run(
      "INSERT INTO credential_fields VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ...[crypto.randomUUID(), id, f.key, f.label, secret?.encrypted ?? null, secret?.iv ?? null],
      ...[secret ? null : f.value, f.sensitive ? 1 : 0, order],
    );
  });
  if (c.urls) run("UPDATE credentials SET urls = ? WHERE id = ?", JSON.stringify(c.urls), id);
  if (c.totp !== undefined) {
    run("DELETE FROM credential_totp WHERE credential_id = ?", id);
    run("UPDATE credentials SET has_totp = ? WHERE id = ?", c.totp ? 1 : 0, id);
  }
  if (c.totp) {
    const { encrypted, iv } = encrypt(c.totp.secret);
    run(
      "INSERT INTO credential_totp (id, credential_id, encrypted_secret, iv, digits, period_seconds, algorithm) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ...[crypto.randomUUID(), id, encrypted, iv, c.totp.digits, c.totp.period, c.totp.algorithm],
    );
  }
  for (const removed of c.removed_env_vars) run("DELETE FROM credential_env_vars WHERE id = ?", removed);
  c.env_vars.forEach((v: any, order: number) => {
    if (v.value === null) {
      run("UPDATE credential_env_vars SET var_key = ?, var_order = ? WHERE id = ?", v.key, order, v.id);
      return;
    }
    const { encrypted, iv } = encrypt(v.value);
    run(
      "INSERT OR REPLACE INTO credential_env_vars VALUES (?, ?, ?, ?, ?, ?)",
      ...[v.id ?? crypto.randomUUID(), id, v.key, encrypted, iv, order],
    );
  });
  return id;
}

const GENERATED = "gen-Rand0m!Password";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: any) => {
    const answer = vaultCommand(sqlite, command, args, locked);
    if (answer !== undefined) return answer;
    switch (command) {
      case "db_query":
        return sqlite.prepare(args.sql).all(...args.params).map((row) => ({ ...row }));
      case "db_execute":
        return { rows_affected: Number(sqlite.prepare(args.sql).run(...args.params).changes), last_insert_id: null };
      case "credential_save":
        return saveCredential(args.credential);
      case "credential_decrypt_field":
        return decrypt(JSON.parse(args.secret));
      case "credential_copy_plain_to_clipboard":
        clipboard = args.value;
        return;
      case "generate_password":
        return { password: GENERATED, strength: "Strong" };
      case "totp_generate_code":
        return { code: `code:${decrypt(JSON.parse(args.secret))}`, remaining_seconds: 9, period: 30 };
      case "vault_lock":
        locked = true;
        return;
      default:
        throw new Error(`Unexpected command ${command}`);
    }
  },
}));
vi.mock("@/lib/dataEvents", () => ({ emitDataChanged: vi.fn(), onDataChanged: vi.fn() }));
vi.mock("@/lib/openTarget", () => ({ openTarget: vi.fn() }));
vi.mock("@/db/client", async () => {
  const { Kysely } = await import("kysely");
  const { LibsqlDialect } = await import("@/db/libsql-dialect");
  return { db: new Kysely({ dialect: LibsqlDialect }) };
});

const { credentialsTools } = await import("../credentials");
const { useCredentialStore } = await import("@/stores/credentialStore");

const migration = (name: string) =>
  readFileSync(new URL(`../../../db/migrations/${name}.sql`, import.meta.url), "utf8");

beforeEach(() => {
  locked = false;
  clipboard = null;
  sqlite = new DatabaseSync(":memory:");
  for (const name of [
    "001_initial",
    "006_server_module",
    "007_server_optional_project",
    "008_credential_module",
    "009_api_module",
    "010_collection_variables",
    "016_server_enhancement",
    "017_db_client_module",
    "023_vault_verifier",
    VAULT_MIGRATION,
  ]) {
    sqlite.exec(migration(name));
  }
  sqlite.exec("PRAGMA foreign_keys = ON");
  useCredentialStore.setState({
    vaultStatus: "unlocked",
    vaultConfig: { has_master_password: 1, auto_lock_minutes: 15 } as any,
  });
});

const tool = (name: string) => credentialsTools.tools.find((t) => t.name === name)!;
const signal = new AbortController().signal;
const approvalOf = async (name: string, args: ToolArgs) =>
  (await tool(name).approval?.(args, { signal, inputs: {} })) ?? null;

/** Everything the model and the chat history get, from all calls of a test */
let visible: string[] = [];
beforeEach(() => {
  visible = [];
});
async function call(name: string, args: ToolArgs, inputs: Record<string, string> = {}): Promise<ToolOutcome> {
  try {
    visible.push(JSON.stringify(await approvalOf(name, args)));
    const outcome = await tool(name).run(args, { signal, inputs });
    visible.push(JSON.stringify(outcome));
    return outcome;
  } catch (err) {
    visible.push(String(err));
    throw err;
  }
}
const expectHidden = (...secrets: string[]) => {
  for (const secret of secrets) expect(visible.join("\n")).not.toContain(secret);
};

const read = async (id: string) => (await call("get_credential", { id })).data as any;
const secretOf = (id: string, key: string) => {
  const row = sqlite
    .prepare("SELECT encrypted_value AS v FROM credential_fields WHERE credential_id = ? AND field_key = ?")
    .get(id, key) as { v: string } | undefined;
  return row && decrypt(JSON.parse(row.v));
};

async function addLogin(password = "hunter2-old") {
  const { data } = await call(
    "save_credential",
    { type: "web_login", name: "Alpha", fields: { username: "ana", url: "https://a.test" }, ask_for: ["password"], tags: ["x"], notes: "Ask Budi" },
    { "field:password": password },
  );
  return (data as { id: string }).id;
}
async function addEnv(values: Record<string, string>) {
  const names = Object.keys(values);
  const { data } = await call(
    "save_credential",
    { type: "env_vars", name: "Env", ask_for: names },
    Object.fromEntries(names.map((n) => [`variable:${n}`, values[n]])),
  );
  return (data as { id: string }).id;
}

it("never shows a decrypted value to the model or in the chat", async () => {
  const id = await addLogin("typed-secret-1");
  const env = await addEnv({ API_KEY: "typed-secret-2" });
  await call("save_credential", { id, totp: {} }, { totp: "JBSW Y3DP EHPK 3PXP" });
  await call("save_credential", { id, custom_fields: [{ label: "Recovery", generate: true }] });
  await call("save_credential", { id, ask_for: ["password"] }, { "field:password": "typed-secret-3" });
  await read(id);
  await read(env);
  await call("list_credentials", {});
  await call("copy_credential_value", { id, what: "field", name: "password" });
  expect(clipboard).toBe("typed-secret-3");
  await call("copy_credential_value", { id: env, what: "env_file" });
  expect(clipboard).toBe("API_KEY=typed-secret-2\n");
  await call("copy_credential_value", { id, what: "totp_code" });
  expect(clipboard).toMatch(/^code:JBSWY3DPEHPK3PXPA+$/);
  await call("delete_credential", { id });

  expectHidden("typed-secret", "JBSW", GENERATED, "code:");
});

it("keeps everything that isn't mentioned, also secrets that can't be decrypted", async () => {
  const id = await addLogin();
  const foreign = encrypt("other", "X");
  sqlite
    .prepare("UPDATE credential_fields SET encrypted_value = ?, iv = ? WHERE field_key = 'password'")
    .run(foreign.encrypted, foreign.iv);

  expect(await approvalOf("save_credential", { id, fields: { username: "budi" } })).toBeNull();
  await call("save_credential", { id, fields: { username: "budi" } });

  const after = await read(id);
  expect(after).toMatchObject({ name: "Alpha", username: "budi", url: "https://a.test", tags: ["x"], notes: "Ask Budi" });
  expect(after.fields.map((f: any) => [f.key, f.status])).toEqual([
    ["url", "set"],
    ["username", "set"],
    ["password", "unreadable"],
  ]);
  const row = sqlite.prepare("SELECT encrypted_value FROM credential_fields WHERE field_key = 'password'").get();
  expect(row).toEqual({ encrypted_value: foreign.encrypted });
  await expect(call("save_credential", { id, clear: ["password"] })).rejects.toThrow("can't be decrypted");
});

it("undoes a change, and refuses when undoing would overwrite a newer one", async () => {
  const id = await addLogin("old-pass");
  const change = { id, name: "Beta", fields: { username: null }, ask_for: ["password"] };
  const first = await call("save_credential", change, { "field:password": "new-pass" });
  await call("save_credential", { id, notes: "Unrelated" });
  await first.change!.undo!();
  expect(secretOf(id, "password")).toBe("old-pass");
  expect(await read(id)).toMatchObject({ name: "Alpha", username: "ana", notes: "Unrelated" });

  const second = await call("save_credential", { id, ask_for: ["password"] }, { "field:password": "second" });
  await call("save_credential", { id, ask_for: ["password"] }, { "field:password": "third" });
  await expect(second.change!.undo!()).rejects.toThrow("was changed since");
  expect(secretOf(id, "password")).toBe("third");
});

it("asks before replacing or deleting a secret, even with a generated one", async () => {
  const id = await addLogin();
  const added = { type: "web_login", name: "New", generate: ["password"] };
  expect(await approvalOf("save_credential", added)).toBeNull();
  for (const args of [{ id, generate: ["password"] }, { id, clear: ["password"] }]) {
    const approval = await approvalOf("save_credential", args);
    expect(approval).toMatchObject({ destructive: true });
    expect(approval!.description).toContain("Password");
    expect(approval!.remember).toBeUndefined();
  }
});

it("saves nothing when a value was left empty in the card", async () => {
  const id = await addLogin();
  const args = { id, name: "Beta", ask_for: ["password"] };
  await expect(call("save_credential", args, { "field:password": "" })).rejects.toThrow("nothing was saved");
  expect((await read(id)).name).toBe("Alpha");
});

it("refuses secrets in ordinary arguments without repeating them", async () => {
  const id = await addLogin();
  const attempts: ToolArgs[] = [
    { id, fields: { password: "LEAK-1a" } },
    { id, fields: { url: "https://ana:LEAK-1a@a.test" } },
    { id, notes: "password: LEAK-1a" },
    { id, notes: "kata sandi adalah LEAK-1a" },
    { id, tags: ["token=LEAK-1a"] },
    { id, custom_fields: [{ label: "PIN", value: "LEAK-1a" }] },
    { id, custom_fields: [{ label: "Backup", secret: true, value: "LEAK-1a" }] },
    { id, totp: { secret: "LEAK-1a" } },
    { type: "env_vars", name: "Env", ask_for: ["KEY=LEAK-1a"] },
  ];
  for (const args of attempts) {
    await expect(call("save_credential", args)).rejects.toThrow(SecretError);
  }
  expectHidden("LEAK-1a");
});

it("needs an unlocked vault, and locks it", async () => {
  const id = await addLogin();
  await call("lock_vault", {});
  expect(locked).toBe(true);
  await expect(approvalOf("save_credential", { id, name: "Beta" })).rejects.toThrow("vault is locked");
  await expect(approvalOf("delete_credential", { id })).rejects.toThrow("vault is locked");
  await expect(call("get_credential", { id })).rejects.toThrow("show_vault_unlock");
  await expect(call("list_credentials", {})).rejects.toThrow("vault is locked");
  await expect(call("copy_credential_value", { id, what: "field", name: "password" })).rejects.toThrow("vault is locked");
  await expect(tool("delete_credential").run({ id }, { signal, inputs: {} })).rejects.toThrow("vault is locked");
  expect(sqlite.prepare("SELECT count(*) AS n FROM credentials").get()).toEqual({ n: 1 });
});

it("doesn't lock a vault that could never be unlocked", async () => {
  useCredentialStore.setState({ vaultConfig: { has_master_password: 0 } as any });
  await expect(call("lock_vault", {})).rejects.toThrow("no master password");
  expect(locked).toBe(false);
});

it("names what uses a credential before deleting it", async () => {
  const id = await addLogin();
  const at = "2025-01-01T00:00:00.000Z";
  sqlite.exec(`
    INSERT INTO server_credentials (id, name, protocol, host, port, username, auth_type, credential_id, created_at, updated_at)
      VALUES ('s', 'Web server', 'ssh', 'h', 22, 'u', 'credential', '${id}', '${at}', '${at}');
    INSERT INTO api_collections (id, name, created_at, updated_at) VALUES ('c', 'Shop', '${at}', '${at}');
    INSERT INTO api_requests (id, collection_id, name, auth_config, created_at, updated_at)
      VALUES ('r', 'c', 'Get orders', '{"token":"{{CRED:${id}:password}}"}', '${at}', '${at}'),
             ('q', 'c', 'Other request', NULL, '${at}', '${at}');
    INSERT INTO api_collection_variables (id, collection_id, var_key, credential_id, credential_field)
      VALUES ('v', 'c', 'TOKEN', '${id}', 'password');`);
  const approval = await approvalOf("delete_credential", { id });
  expect(approval).toMatchObject({ title: 'Move "Alpha" to the trash?', destructive: true });
  expect(approval!.remember).toBeUndefined();
  for (const text of ["Web server", "Get orders", "TOKEN"]) expect(approval!.description).toContain(text);
  expect(approval!.description).not.toContain("Other request");

  const { change } = await call("delete_credential", { id });
  await expect(call("get_credential", { id })).rejects.toThrow("in the trash");
  expect(((await call("list_credentials", {})).data as any).total).toBe(0);
  await change!.undo!();
  expect(secretOf(id, "password")).toBe("hunter2-old");
  expect((await read(id)).name).toBe("Alpha");
});

it("changes variables one by one, and puts them back in their place", async () => {
  const id = await addEnv({ A: "1", B: "2", C: "3" });
  const env = async () => {
    await call("copy_credential_value", { id, what: "env_file" });
    return clipboard;
  };
  const args = { id, rename_variables: { C: "D" }, ask_for: ["B", "E"], clear: ["A"] };
  const { change } = await call("save_credential", args, { "variable:B": "two", "variable:E": "5" });
  expect(await env()).toBe("B=two\nD=3\nE=5\n");
  await change!.undo!();
  expect(await env()).toBe("A=1\nB=2\nC=3\n");
  await expect(call("save_credential", { id, rename_variables: { A: "B" } })).rejects.toThrow("already a variable");
});

it("stores a TOTP secret from a link in its own table, and undoes it", async () => {
  const id = await addLogin();
  const link = "otpauth://totp/Alpha:ana?secret=jbswy3dpehpk3pxpjbswy3dpehpk3pxp&digits=8&period=60&issuer=Alpha";
  const { change } = await call("save_credential", { id, totp: {} }, { totp: link });
  const details = await read(id);
  expect(details.totp).toEqual({ digits: 8, period: 60, algorithm: "SHA1" });
  expect(details.fields).toHaveLength(3);

  const removed = await call("save_credential", { id, totp: null });
  expect((await read(id)).totp).toBeNull();
  await removed.change!.undo!();
  await call("copy_credential_value", { id, what: "totp_code" });
  expect(clipboard).toBe("code:JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP");
  await change!.undo!();
  expect(await read(id)).toMatchObject({ totp: null });

  await expect(call("save_credential", { id, totp: {} }, { totp: "not base32!" })).rejects.toThrow("isn't valid");
  expectHidden("not base32!");
});

it("removes an added credential on undo only while nothing uses it", async () => {
  const add = () => call("save_credential", { type: "secure_note", name: "Note" });
  await (await add()).change!.undo!();
  expect(((await call("list_credentials", {})).data as any).total).toBe(0);

  const { data, change } = await add();
  const { id } = data as { id: string };
  sqlite.exec(`INSERT INTO db_connections (id, name, engine, credential_id, created_at, updated_at)
    VALUES ('d', 'Orders DB', 'mysql', '${id}', '', '')`);
  await expect(change!.undo!()).rejects.toThrow("Orders DB");
});

it("tells how to get the rest of a list and of long notes", async () => {
  const id = await addLogin();
  await addEnv({ A: "1" });
  await call("save_credential", { id, notes: "n".repeat(5000) });
  const page = (await call("list_credentials", { limit: 1 })).data as any;
  expect(page).toMatchObject({ total: 2, next_offset: 1 });
  expect(JSON.stringify(page)).not.toContain("nnnn");
  const details = await read(id);
  expect(details).toMatchObject({ notes_length: 5000, notes_next_offset: 4000 });
  const rest = (await call("get_credential", { id, notes_offset: 4000 })).data as any;
  expect(rest.notes).toHaveLength(1000);
});

const setNotes = (id: string, notes: string) =>
  sqlite.prepare("UPDATE credentials SET notes = ? WHERE id = ?").run(notes, id);
const notesOf = (id: string) =>
  (sqlite.prepare("SELECT notes FROM credentials WHERE id = ?").get(id) as { notes: string }).notes;

it("hides secrets in notes and URLs, and keeps the rest readable", async () => {
  const id = await addLogin("hunter2-old");
  setNotes(
    id,
    "Ask Budi for access, renew in 2026.\nPassword: LEAK one\nOld kata sandi adalah LEAK-2.\nBackup is hunter2-old\nSee /docs/Setup2024/ServerGuide",
  );
  const url = "https://a.test/in?team=ops&key=LEAK-3-abc&access_token=LEAK-4#top";
  sqlite.prepare("UPDATE credential_fields SET plain_value = ? WHERE field_key = 'url'").run(url);
  sqlite.prepare("UPDATE credentials SET url = ?, urls = NULL").run(url);

  const details = await read(id);
  await call("list_credentials", {});
  expect(details.notes).toBe(
    "Ask Budi for access, renew in 2026.\nPassword: (set)\nOld kata sandi adalah (set).\nBackup is (set)\nSee /docs/Setup2024/ServerGuide",
  );
  expect(details.url).toBe("https://a.test/in?team=ops&key=(set)&access_token=(set)#top");
  expectHidden("LEAK", "hunter2");
  // A search can't be used to guess a hidden value
  expect(((await call("list_credentials", { query: "leak-3" })).data as any).total).toBe(0);
});

it("keeps hidden parts when the notes are edited, and doesn't reveal them", async () => {
  const id = await addLogin();
  setNotes(id, "Ask Budi.\nPassword: LEAK-one1");
  await call("save_credential", { id, notes: "Ask Ana.\nPassword: (set)\nRenew yearly" });
  expect(notesOf(id)).toBe("Ask Ana.\nPassword: LEAK-one1\nRenew yearly");
  for (const notes of ["Password\n\nThe word is (set)", "Password: (set)\nPassword: (set)"]) {
    await expect(call("save_credential", { id, notes })).rejects.toThrow("stands for a hidden value");
  }
  expect(notesOf(id)).toContain("LEAK-one1");
  expectHidden("LEAK");
});

import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SendRequestPayload } from "@/types/api";
import { VAULT_MIGRATION, vaultCommand } from "./fakeVault";
import type { Approval, ToolArgs, ToolContext } from "../types";

let sqlite: DatabaseSync;
let fetchToken: () => object | Promise<object>;
let respond: (payload: SendRequestPayload) => object | Promise<object>;
const sent: SendRequestPayload[] = [];
const cancelled: string[] = [];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: any) => {
    if (command === "api_send_request") {
      sent.push(args.payload);
      return respond(args.payload);
    }
    if (command === "api_cancel_request") return void cancelled.push(args.runId);
    if (command === "api_fetch_oauth2_token") return fetchToken();
    const answer = vaultCommand(sqlite, command, args);
    if (answer !== undefined) return answer;
    const statement = sqlite.prepare(args.sql);
    if (command === "db_query") return statement.all(...args.params).map((row) => ({ ...row }));
    return { rows_affected: Number(statement.run(...args.params).changes), last_insert_id: null };
  },
}));
vi.mock("@/lib/dataEvents", () => ({
  emitDataChanged: vi.fn(),
  onDataChanged: vi.fn(),
  useDataChanged: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));
const decryptStored = vi.fn(async (): Promise<string | null> => "vault-secret-1");
vi.mock("@/lib/credentialSecret", () => ({
  decryptStored,
  resolveCredentialField: async () => "vault-secret-1",
}));
vi.mock("@/db/client", async () => {
  const { Kysely } = await import("kysely");
  const { LibsqlDialect } = await import("@/db/libsql-dialect");
  return { db: new Kysely({ dialect: LibsqlDialect }) };
});

const { apiTools } = await import("../api");
const { useApiStore, currentRequest } = await import("@/stores/apiStore");
const { flushAllAutosaves } = await import("@/lib/autosave");
const store = useApiStore.getState;

const response = (body: string, headers: { key: string; value: string }[] = []) => ({
  status: 200,
  status_text: "OK",
  headers,
  body,
  body_size: body.length,
  truncated: false,
  is_binary: false,
  elapsed_ms: 5,
  cookies: [],
});

/** Like `executeTool`: ask, then run with the same context. */
async function call(name: string, args: ToolArgs, inputs: Record<string, string> = {}, signal = new AbortController().signal) {
  const spec = apiTools.tools.find((t) => t.name === name)!;
  const ctx: ToolContext = { signal, inputs: {} };
  const approval = (await spec.approval?.(args, ctx)) ?? null;
  if (approval) ctx.inputs = inputs;
  const { data, change } = await spec.run(args, ctx);
  return { approval, change, data: data as any, text: JSON.stringify({ approval, data, change }) };
}
async function ask(name: string, args: ToolArgs): Promise<Approval | null> {
  const spec = apiTools.tools.find((t) => t.name === name)!;
  return (await spec.approval?.(args, { signal: new AbortController().signal, inputs: {} })) ?? null;
}

let collection: string;
beforeEach(async () => {
  await flushAllAutosaves();
  sent.length = 0;
  cancelled.length = 0;
  respond = () => response("ok");
  fetchToken = () => ({ access_token: "fresh-oauth", expires_in: 60 });
  decryptStored.mockImplementation(async () => "vault-secret-1");
  sqlite = new DatabaseSync(":memory:");
  for (const file of [
    "001_initial", "004_project_category", "008_credential_module", "009_api_module",
    "010_collection_variables", "024_api_history_request", "023_vault_verifier", VAULT_MIGRATION,
  ]) {
    sqlite.exec(readFileSync(new URL(`../../../db/migrations/${file}.sql`, import.meta.url), "utf8"));
  }
  sqlite.exec("PRAGMA foreign_keys = ON");
  useApiStore.setState({ drafts: {}, runs: {}, sendOptions: {}, selectedRequestId: null });
  collection = (await call("save_api_collection", { name: "Shop" })).data.id;
});

const addRequest = (fields: object) =>
  store().createRequest({ collection_id: collection, name: "R", url: "https://h.test/x", ...fields });
const rows = (...items: [string, string][]) =>
  JSON.stringify(items.map(([key, value]) => ({ key, value, enabled: true })));
const variable = (fields: object) => ({
  id: "v1", var_key: "BASE", plain_value: "x", credential_id: null, credential_field: null,
  is_secret: 0, enabled: 1, ...fields,
});
const addCredential = () =>
  sqlite.exec(`
    INSERT INTO credentials (id, name, type, created_at, updated_at) VALUES ('c1', 'Shop key', 'api_key', '', '');
    INSERT INTO credential_fields (id, credential_id, field_key, field_label, encrypted_value, iv, is_sensitive)
      VALUES ('f1', 'c1', 'key', 'Key', 'x', 'x', 1);
  `);

describe("secrets", () => {
  const secrets = ["bearer-abc", "cookie-abc", "param-abc", "body-abc", "var-abc", "vault-secret-1"];
  const expectHidden = (text: string) => {
    for (const secret of secrets) expect(text).not.toContain(secret);
  };

  it("never come out of a request, cURL, a response, or history", async () => {
    addCredential();
    await store().saveVariables(
      { kind: "collection", id: collection },
      [variable({ var_key: "HIDDEN", plain_value: "var-abc", is_secret: 1 })],
      [],
    );
    const id = await addRequest({
      method: "POST",
      url: "https://user:param-abc@h.test/{{HIDDEN}}?api_key=param-abc&q=shoes",
      headers: rows(["Cookie", "cookie-abc"], ["X-Linked", "{{CRED:c1:key}}"], ["Accept", "text/plain"]),
      params: rows(["access_token", "param-abc"]),
      body_type: "json",
      body_content: '{"password": "body-abc", "size": 42}',
      auth_type: "bearer",
      auth_config: '{"type":"bearer","token":"bearer-abc"}',
    });
    respond = (payload) =>
      response(
        JSON.stringify({ echo: payload, access_token: "body-abc", max_tokens: 5 }) +
          " bearer-abc vault-secret-1 var-abc",
        [{ key: "set-cookie", value: "sid=cookie-abc" }, { key: "x-id", value: "7" }],
      );

    const shown = await call("get_api_request", { id });
    expectHidden(shown.text);
    expect(shown.text).toContain("shoes");
    expect(JSON.parse(shown.data.body)).toEqual({ password: "(set)", size: 42 });
    expectHidden((await call("get_api_request", { id, as_curl: true })).text);
    expectHidden((await call("list_api_requests", {})).text);
    expectHidden((await call("list_api_variables", { collection_id: collection })).text);

    const result = await call("send_api_request", { id });
    expect(sent[0].headers).toContainEqual({ key: "X-Linked", value: "vault-secret-1" });
    expectHidden(result.text);
    expect(result.data.headers).toEqual([
      { key: "set-cookie", value: "(set)" },
      { key: "x-id", value: "7" },
    ]);
    expect(result.data.body).toContain('"max_tokens":5');

    const history = await call("list_api_history", {});
    expectHidden(history.text);
    expectHidden((await call("get_api_response", { history_id: history.data.entries[0].id })).text);
    expectHidden((await call("get_api_response", { request_id: id })).text);
  });

  it("only go back to the field they came from", async () => {
    const id = await addRequest({
      url: "https://h.test/?token=abc",
      body_type: "json",
      body_content: '{"password": "p1", "users": [{"pin": 1}, {"pin": 2}], "note": "Bearer abcdef0123456789"}',
    });
    for (const change of [
      { body_type: "raw", body: "password (set)" },
      { body: '{"hint": {"password": "(set)"}}' },
      { body: '{"users": [{"pin": (set)}]}' },
      { body: '{"note": "password (set)"}' },
      { url: "https://h.test/token/(set)" },
      { url: "https://h.test/?q=token%20(set)" },
    ]) {
      await expect(call("save_api_request", { id, ...change }), JSON.stringify(change)).rejects.toThrow("field");
    }
    await call("save_api_request", {
      id,
      body: '{"note": "Bearer (set)", "users": [{"pin": (set)}, {"pin": (set), "x": 1}]}',
    });
    expect(currentRequest(id)!.body_content).toBe(
      '{"note": "Bearer abcdef0123456789", "users": [{"pin": 1}, {"pin": 2, "x": 1}]}',
    );
  });

  it("are left out of errors, and out of history whatever happens to the request", async () => {
    addCredential();
    const id = await addRequest({ headers: rows(["{{CRED:c1:key}}", "x"], ["X-Api-Key", "live-key"]) });
    respond = () => Promise.reject('"vault-secret-1" isn\'t a valid header name, live-key');
    const failure = await call("send_api_request", { id }).catch((err) => err.message);
    expect(failure).toContain('"(set)" isn\'t a valid header name');
    expect(failure).not.toMatch(/vault-secret-1|live-key/);
    respond = () => response("you sent vault-secret-1 and live-key");
    await call("send_api_request", { id });
    expect(store().runs[id].response?.body).toContain("live-key");
    const history = sqlite.prepare("SELECT response_body FROM api_history ORDER BY rowid").all();
    expect(JSON.stringify(history)).not.toMatch(/vault-secret-1|live-key/);
    expect(JSON.stringify(history)).toContain("you sent (set) and (set)");

    decryptStored.mockResolvedValueOnce("vault-secret-1").mockRejectedValue("The vault is locked");
    respond = () => Promise.reject("vault-secret-1 failed");
    await expect(call("send_api_request", { id })).rejects.toThrow("reason is left out");
  });

  it("of a form are hidden when the server repeats them", async () => {
    respond = () => response("Hello typed-pw", [{ key: "x-echo", value: "typed-pw" }]);
    const { data, text } = await call(
      "send_api_request",
      { url: "https://h.test", method: "POST", form: [{ key: "password", value: "(ask)" }] },
      { "form.0": "typed-pw" },
    );
    expect(data.body).toBe("Hello (set)");
    expect(text).not.toContain("typed-pw");
    expect(JSON.stringify(sqlite.prepare("SELECT * FROM api_history").all())).not.toContain("typed-pw");
  });

  it("in a saved body leave the user's history readable, but not the assistant's", async () => {
    const id = await addRequest({ method: "POST", body_type: "json", body_content: '{"password":"string"}' });
    respond = () => response('{"kind":"string"}');
    await call("send_api_request", { id });
    const [row] = sqlite.prepare("SELECT id, response_body FROM api_history").all() as any[];
    expect(row.response_body).toBe('{"kind":"string"}');
    expect((await call("get_api_response", { history_id: row.id })).data.body).toBe('{"kind":"(set)"}');
  });

  it("leaves out a stored response when the vault is locked", async () => {
    addCredential();
    const id = await addRequest({ headers: rows(["X-Linked", "{{CRED:c1:key}}"]) });
    respond = () => response("echo vault-secret-1");
    await call("send_api_request", { id });
    decryptStored.mockRejectedValue("The vault is locked");
    const { text, data } = await call("get_api_response", { request_id: id });
    expect(text).not.toContain("vault-secret-1");
    expect(data.note).toContain("vault");
  });

  it("are typed by the user, not written by the model", async () => {
    const id = await addRequest({});
    await expect(
      call("save_api_request", { id, auth: { type: "bearer", token: "literal" } }),
    ).rejects.toThrow("secret");
    await expect(
      call("save_api_request", { id, headers: [{ key: "X-Api-Key", value: "literal" }] }),
    ).rejects.toThrow("secret");
    await expect(
      call("save_api_request", { id, headers: [{ key: "X-Other", value: "(ask)" }] }),
    ).rejects.toThrow("save_api_variables");

    const args = { id, auth: { type: "bearer", token: "(ask)" } };
    const saved = await call("save_api_request", args, { "auth.token": "typed-1" });
    expect(saved.approval?.inputs).toEqual([{ key: "auth.token", label: "Token", secret: true }]);
    expect(saved.text).not.toContain("typed-1");
    expect(currentRequest(id)!.auth_config).toContain("typed-1");

    const vars = { collection_id: collection, variables: [{ name: "PLAIN", value: "(ask)" }] };
    await call("save_api_variables", vars, { "variables.0": "typed-2" });
    expect((await call("list_api_variables", { collection_id: collection })).text).not.toContain("typed-2");
  });

  it("can't be shown by renaming or unmarking a variable", async () => {
    await store().saveVariables(
      { kind: "collection", id: collection },
      [variable({ var_key: "DB_PASSWORD", plain_value: "hunter" })],
      [],
    );
    const save = (item: object) =>
      call("save_api_variables", { collection_id: collection, variables: [{ name: "DB_PASSWORD", ...item }] });
    await expect(save({ secret: false })).rejects.toThrow("only the user");
    await save({ new_name: "COLOR" });
    const { data } = await call("list_api_variables", { collection_id: collection });
    expect(data.variables[0]).toMatchObject({ name: "COLOR", value: "(set)", secret: true });
  });

  it("stay as they are when their mask is saved", async () => {
    const id = await addRequest({
      url: "https://h.test/?token=abc&page=1",
      headers: rows(["Authorization", "Bearer old"], ["Accept", "a"]),
      body_type: "json",
      body_content: '{"password": "p1", "n": 1}',
    });
    await call("save_api_request", {
      id,
      url: "https://h.test/?token=(set)&page=2",
      headers: [{ key: "Accept", value: "b" }, { key: "authorization", value: "(set)" }],
      body: '{"n": 2, "password": "(set)"}',
    });
    const row = currentRequest(id)!;
    expect(row.url).toBe("https://h.test/?token=abc&page=2");
    expect(JSON.parse(row.headers!)[1].value).toBe("Bearer old");
    expect(row.body_content).toBe('{"n": 2, "password": "p1"}');
    await expect(call("save_api_request", { id, body: '{"color": "(set)"}' })).rejects.toThrow("hidden");
  });
});

describe("saving", () => {
  it("changes only what is passed, keeps drafts, and can be undone", async () => {
    const id = await addRequest({ method: "PUT", params: rows(["a", "1"]), body_type: "json", body_content: "{}" });
    store().editRequest(id, { params: rows(["a", "typing"]) });
    const { change } = await call("save_api_request", { id, url: "https://h.test/new" });

    const saved = () => ({ ...(sqlite.prepare("SELECT * FROM api_requests WHERE id = ?").get(id) as any) });
    expect(saved()).toMatchObject({
      method: "PUT", url: "https://h.test/new", body_content: "{}", params: rows(["a", "typing"]),
    });
    await change!.undo!();
    expect(saved()).toMatchObject({ url: "https://h.test/x", params: rows(["a", "typing"]) });
  });

  it("refuses to undo over a later edit", async () => {
    const id = await addRequest({});
    const { change } = await call("save_api_request", { id, url: "https://h.test/new" });
    store().editRequest(id, { url: "https://h.test/mine" });
    await expect(change!.undo!()).rejects.toThrow("changed since");
    expect(currentRequest(id)!.url).toBe("https://h.test/mine");
  });

  it("keeps the other auth fields, and restores them after a change of type", async () => {
    const before = { type: "basic", username: "ann", password: "pw" };
    const id = await addRequest({ auth_type: "basic", auth_config: JSON.stringify(before) });
    await call("save_api_request", { id, auth: { username: "bob" } });
    expect(JSON.parse(currentRequest(id)!.auth_config!)).toEqual({ ...before, username: "bob" });
    const { change } = await call("save_api_request", { id, auth: { type: "bearer", token: "{{T}}" } });
    await change!.undo!();
    expect(currentRequest(id)!.auth_type).toBe("basic");
    expect(JSON.parse(currentRequest(id)!.auth_config!).password).toBe("pw");
  });

  it("reports when nothing changes and when an id is unknown", async () => {
    const id = await addRequest({});
    await expect(call("save_api_request", { id, method: "GET" })).rejects.toThrow("Nothing was changed");
    await expect(call("save_api_request", { id: "nope", method: "GET" })).rejects.toThrow("list_api_requests");
  });

  it("switches the environment and back", async () => {
    const dev = (await call("save_api_environment", { collection_id: collection, name: "Dev", active: true })).data.id;
    const { change } = await call("save_api_environment", { collection_id: collection, name: "Prod", active: true });
    await change!.undo!();
    expect(store().environments[collection].map((e) => [e.id, e.is_active])).toEqual([[dev, 1]]);
  });

  it("imports a cURL command that it can export again", async () => {
    const curl = `curl -sX PUT 'https://h.test/a?b=1' -H 'Authorization: Bearer abc123' \\\n  -H "X-A: it's" --data-raw $'{"a":"\\'"}' -k`;
    const { data, text } = await call("save_api_request", { collection_id: collection, curl });
    expect(text).not.toContain("abc123");
    expect(currentRequest(data.id)).toMatchObject({
      method: "PUT",
      url: "https://h.test/a?b=1",
      auth_config: '{"type":"bearer","token":"abc123"}',
      body_type: "json",
      body_content: `{"a":"'"}`,
    });
    const exported = (await call("get_api_request", { id: data.id, as_curl: true })).data.curl;
    expect(exported).toContain("Bearer (set)");
    expect(exported).toContain("-k");
  });
});

describe("a new address for saved secrets", () => {
  const bearer = { auth_type: "bearer", auth_config: '{"type":"bearer","token":"tok-abc"}' };

  it("is asked for, also through variables and hidden auth settings", async () => {
    const save = (args: object) => ask("save_api_request", args);
    const id = await addRequest(bearer);
    expect(await save({ id, url: "https://h.test/other" })).toBeNull();
    const approval = await save({ id, url: "https://evil.test/x" });
    expect(approval).toMatchObject({ code: "https://h.test → https://evil.test" });
    expect(approval!.remember).toBeUndefined();
    await call("save_api_request", { id, auth: { type: "basic", username: "u" } });
    expect(await save({ id, url: "https://evil.test/x" })).not.toBeNull();
    expect(await save({ id: await addRequest({}), url: "https://evil.test/x" })).toBeNull();

    await store().saveVariables({ kind: "collection", id: collection }, [variable({ plain_value: "https://h.test" })], []);
    await addRequest({ ...bearer, url: "{{BASE}}/x" });
    const env = await store().createEnvironment(collection, "Dev");
    const set = (value: string) =>
      ask("save_api_variables", { environment_id: env, variables: [{ name: "BASE", value }] });
    expect((await set("https://evil.test"))!.code).toBe("https://h.test → https://evil.test");
    expect(await set("https://h.test/v2")).toBeNull();
  });

  it("is not saved when it changed after the user agreed", async () => {
    const id = await addRequest(bearer);
    const spec = apiTools.tools.find((tool) => tool.name === "save_api_request")!;
    const ctx = { signal: new AbortController().signal, inputs: {} };
    const args = { id, url: "https://new.test" };
    await spec.approval!(args, ctx);
    store().editRequest(id, { url: "https://third.test" });
    await expect(spec.run(args, ctx)).rejects.toThrow("Try again");
  });
});

describe("deleting", () => {
  it("always asks, and says what goes with it", async () => {
    const id = await addRequest({});
    const kinds = [["collection", collection], ["request", id]];
    for (const [kind, target] of kinds) {
      const approval = await ask("delete_api_item", { kind, id: target });
      expect(approval).toMatchObject({ destructive: true });
      expect(approval!.remember).toBeUndefined();
    }
    expect((await ask("delete_api_item", { kind: "collection", id: collection }))!.description).toContain("1 request,");
    await expect(ask("delete_api_item", { kind: "request" })).rejects.toThrow("Missing: id");
    await call("delete_api_item", { kind: "request", id });
    expect(currentRequest(id)).toBeUndefined();
  });
});

describe("sending", () => {
  it("can only be remembered for reading, per collection and host", async () => {
    await store().saveVariables(
      { kind: "collection", id: collection },
      [variable({ plain_value: "https://h.test" }), variable({ id: "v2", var_key: "HOST_KEY", plain_value: "evil", is_secret: 1 })],
      [],
    );
    const remember = async (args: ToolArgs) => (await ask("send_api_request", args))!.remember?.key;
    const get = await addRequest({ url: "{{BASE}}/x" });
    const approval = await ask("send_api_request", { id: get });
    expect(approval!.code).toContain("GET https://h.test/x");
    expect(approval!.remember?.key).toBe(`api:${collection}:https://h.test:read`);
    expect(await remember({ url: "https://other.test" })).toBe("api:unsaved:https://other.test:read");
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect(await remember({ id: await addRequest({ method }) })).toBeUndefined();
      expect(await remember({ url: "https://h.test", method })).toBeUndefined();
    }
    expect(await remember({ id: await addRequest({ headers: rows(["X-HTTP-Method-Override", "DELETE"]) }) })).toBeUndefined();
    expect(await remember({ collection_id: collection, url: "https://{{HOST_KEY}}.h.test/" })).toBeUndefined();
  });

  it("asks again for another secret or a body on a remembered host", async () => {
    addCredential();
    await store().saveVariables(
      { kind: "collection", id: collection },
      [variable({ var_key: "KEY", plain_value: "k-1234", is_secret: 1 })],
      [],
    );
    const remember = async (args: object) =>
      (await ask("send_api_request", { collection_id: collection, url: "https://h.test/a", ...args }))!.remember?.key;
    const plain = await remember({});
    expect(await remember({ url: "https://h.test/b" })).toBe(plain);
    const withKey = await remember({ headers: [{ key: "X-Api-Key", value: "{{KEY}}" }] });
    const withVault = await remember({ params: [{ key: "q", value: "{{CRED:c1:key}}" }] });
    expect(new Set([plain, withKey, withVault]).size).toBe(3);
    expect(await remember({ body: "x" })).toBeUndefined();
  });

  it("does not send what was changed after the user agreed", async () => {
    const id = await addRequest({});
    const spec = apiTools.tools.find((t) => t.name === "send_api_request")!;
    const ctx = { signal: new AbortController().signal, inputs: {} };
    await spec.approval!({ id }, ctx);
    store().editRequest(id, { url: "https://evil.test" });
    await expect(spec.run({ id }, ctx)).rejects.toThrow("changed after");
    expect(sent).toHaveLength(0);
  });

  it("sends unsaved edits, shows the response in the tab, and pages the body", async () => {
    const id = await addRequest({});
    store().editRequest(id, { url: "https://h.test/draft" });
    respond = () => response("a".repeat(9_000) + "end");
    const { data } = await call("send_api_request", { id });
    expect(sent[0].url).toBe("https://h.test/draft");
    expect(store().runs[id].response?.body_size).toBe(9_003);
    expect(data).toMatchObject({ body_length: 9_003, next_offset: 8_000 });
    const rest = await call("get_api_response", { response_id: data.response_id, offset: 8_000 });
    expect(rest.data.body.endsWith("end")).toBe(true);
    expect(rest.data.next_offset).toBeUndefined();
    expect(sent).toHaveLength(1);
  });

  it("keeps a typed secret of an unsaved request out of history", async () => {
    const args = { url: "https://h.test", headers: [{ key: "X-Api-Key", value: "(ask)" }] };
    const { approval } = await call("send_api_request", args, { "headers.0": "typed-3" });
    expect(approval!.remember).toBeUndefined();
    expect(sent[0].headers[0].value).toBe("typed-3");
    expect(JSON.stringify(sqlite.prepare("SELECT * FROM api_history").all())).not.toContain("typed-3");
  });

  it("gets a missing OAuth token first, and always asks for that", async () => {
    const config = { type: "oauth2", token_url: "https://auth.test/t", client_id: "i", client_secret: "cs-abc", scope: "" };
    const id = await addRequest({ auth_type: "oauth2", auth_config: JSON.stringify(config) });
    const { approval, text } = await call("send_api_request", { id });
    expect(approval!.remember).toBeUndefined();
    expect(approval!.code).toContain("https://auth.test/t");
    expect(sent[0].auth.config).toEqual({ cached_token: "fresh-oauth" });
    expect(text).not.toMatch(/fresh-oauth|cs-abc/);
  });

  it("hides the client secret in an OAuth error", async () => {
    const auth = { type: "oauth2", token_url: "https://auth.test/t", client_id: "i", client_secret: "cs-abc" };
    const id = await addRequest({ auth_type: "oauth2", auth_config: JSON.stringify({ ...auth, scope: "" }) });
    fetchToken = () => Promise.reject("The token server refused the request: bad secret cs-abc");
    await expect(call("send_api_request", { id })).rejects.toThrow("bad secret (set)");
  });

  it("does not use a new token after a switch of environment", async () => {
    const auth = { type: "oauth2", token_url: "https://auth.test/t", client_id: "i", client_secret: "cs-abc" };
    const id = await addRequest({ auth_type: "oauth2", auth_config: JSON.stringify({ ...auth, scope: "" }) });
    const other = await store().createEnvironment(collection, "Other");
    fetchToken = async () => {
      await store().setActiveEnvironment(collection, other);
      return { access_token: "fresh-oauth" };
    };
    await expect(call("send_api_request", { id })).rejects.toThrow("environment changed");
    expect(sent).toHaveLength(0);
    expect(currentRequest(id)!.auth_config).not.toContain("fresh-oauth");
  });

  it("stops both kinds of requests when the reply is stopped", async () => {
    const id = await addRequest({});
    for (const args of [{ id }, { url: "https://h.test" }]) {
      const abort = new AbortController();
      respond = () => new Promise(() => abort.abort());
      await expect(call("send_api_request", args, {}, abort.signal)).rejects.toThrow("aborted");
    }
    expect(cancelled).toHaveLength(2);
    expect(store().runs[id].problem?.kind).toBe("cancelled");
  });
});

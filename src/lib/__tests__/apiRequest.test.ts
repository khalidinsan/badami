import { describe, expect, it, vi } from "vitest";
import type { ApiVariable } from "@/db/queries/api";
import { buildPayload } from "../apiRequest";
import type { ApiVariables } from "../apiVariables";
import { generateCurl } from "../curlExporter";
import { formatJson } from "../formatJson";
import { parsePostman, toPostman } from "../postmanImporter";
import type { ApiRequestRow } from "@/types/db";

vi.mock("@/db/client", () => ({ db: {} }));

const request = (fields: Partial<ApiRequestRow>): ApiRequestRow => ({
  id: "r",
  collection_id: "c",
  folder_id: null,
  name: "Request",
  method: "GET",
  url: "https://example.com/x",
  headers: null,
  params: null,
  body_type: "none",
  body_content: null,
  auth_type: "none",
  auth_config: null,
  description: null,
  sort_order: 0,
  created_at: "",
  updated_at: "",
  ...fields,
});

const variables = (values: Record<string, string>): ApiVariables =>
  new Map(Object.entries(values).map(([key, value]) => [key, async () => value]));

const rows = (...items: [key: string, value: string, enabled?: boolean][]) =>
  JSON.stringify(items.map(([key, value, enabled = true]) => ({ key, value, enabled })));

const options = { disableSslVerify: false, timeoutSeconds: 30, environmentName: "Dev" };

describe("formatJson", () => {
  it("indents without touching values", () => {
    const source = '{"id":12345678901234567890,"a":[1.0,{}, [ ]],"s":"a\\"{,}: b","n":null}';
    expect(formatJson(source)).toBe(
      '{\n  "id": 12345678901234567890,\n  "a": [\n    1.0,\n    {},\n    []\n  ],\n  "s": "a\\"{,}: b",\n  "n": null\n}',
    );
  });
  it("rejects other text", () => {
    expect(formatJson("<html>")).toBeNull();
    expect(formatJson('{"a":1')).toBeNull();
  });
  it("handles a very long string", () => {
    const long = JSON.stringify(["x\\n".repeat(300_000)]);
    expect(formatJson(long)?.length).toBe(long.length + 4);
  });
});

describe("buildPayload", () => {
  it("sends only checked form fields, with quotes in values", async () => {
    const payload = await buildPayload(
      request({
        body_type: "form_data",
        body_content: rows(["a", "{{V}}"], ["b", "2", false], ["", ""]),
      }),
      variables({ V: 'say "hi"\n' }),
      options,
    );
    expect(JSON.parse(payload.body!.content!)).toEqual([{ key: "a", value: 'say "hi"\n' }]);
  });

  it("blocks names without a value, wherever they are", async () => {
    const blocked = buildPayload(
      request({
        url: "{{BASE}}/x",
        headers: rows(["X", "{{ OFF }}", false], ["Y", "{{KEY}}"]),
        auth_type: "bearer",
        auth_config: '{"type":"bearer","token":"{{TOKEN}}"}',
      }),
      variables({ BASE: "http://h" }),
      options,
    );
    await expect(blocked).rejects.toThrow("KEY and TOKEN have no value in Dev.");
  });

  it("can send braces as they are", async () => {
    const payload = await buildPayload(
      request({ body_type: "raw", body_content: "Hi {{name}}" }),
      variables({}),
      { ...options, allowUnresolved: true },
    );
    expect(payload.body?.content).toBe("Hi {{name}}");
  });

  it("asks for a scheme and for a valid OAuth token", async () => {
    await expect(
      buildPayload(request({ url: "localhost:3000" }), variables({}), options),
    ).rejects.toThrow("Add http://");
    const config = { type: "oauth2", cached_token: "t", token_expires_at: "2020-01-01T00:00:00Z" };
    await expect(
      buildPayload(
        request({ auth_type: "oauth2", auth_config: JSON.stringify(config) }),
        variables({}),
        options,
      ),
    ).rejects.toThrow("has expired");
  });
});

describe("generateCurl", () => {
  it("includes parameters, auth, and the JSON type", () => {
    const curl = generateCurl(
      request({
        method: "POST",
        url: "https://h/x?a=1#top",
        params: rows(["q", "a b&{{V}}"], ["off", "1", false]),
        body_type: "json",
        body_content: `{"it's":1}`,
        auth_type: "bearer",
        auth_config: '{"type":"bearer","token":"{{CRED:id:token}}"}',
      }),
    );
    expect(curl).toContain("'https://h/x?a=1&q=a%20b%26{{V}}#top'");
    expect(curl).toContain("-H 'Authorization: Bearer ***'");
    expect(curl).toContain("-H 'Content-Type: application/json'");
    expect(curl).toContain(`--data-raw '{"it'\\''s":1}'`);
  });
  it("writes form rows as form fields", () => {
    const body_content = rows(["f", "@x"], ["off", "", false]);
    const form = generateCurl(request({ method: "POST", body_type: "form_data", body_content }));
    expect(form).toContain("--form-string f=@x");
    expect(form).not.toContain("off");
    expect(form).not.toContain("Content-Type");
  });
});

describe("Postman files", () => {
  const file = (data: object) =>
    JSON.stringify({ info: { name: "C", schema: "…/collection/v2.1.0/collection.json" }, ...data });

  it("explains what is wrong with a file", () => {
    expect(() => parsePostman("nope", null)).toThrow("not valid JSON");
    expect(() => parsePostman("null", null)).toThrow("not a Postman v2 collection");
    expect(() => parsePostman(file({}), null)).toThrow("not a Postman v2 collection");
  });

  it("keeps parameters once, inherits auth, and names nested folders", () => {
    const { tree, warnings } = parsePostman(
      file({
        auth: { type: "bearer", bearer: [{ key: "token", value: "T" }] },
        item: [
          {
            name: "Users",
            item: [
              {
                name: "Admin",
                auth: { type: "basic", basic: { username: "u", password: "p" } },
                item: [
                  {
                    name: "Get",
                    request: {
                      url: {
                        raw: "{{BASE}}/u/:id?a=1%202&b#h",
                        query: [
                          { key: "a", value: "1%202" },
                          { key: "b", value: null, disabled: true },
                        ],
                        variable: [{ key: "id", value: "5" }],
                      },
                    },
                  },
                ],
              },
              { name: "Open", request: { url: "http://h", auth: { type: "noauth" } } },
            ],
          },
          {
            name: "Upload",
            event: [{ script: { exec: ["pm.test()"] } }],
            request: {
              method: "post",
              url: "http://h",
              body: { mode: "formdata", formdata: [{ key: "f", type: "file" }, { key: "t", value: 1 }] },
            },
          },
        ],
      }),
      "p1",
    );
    expect(tree.folders.map((f) => f.name)).toEqual(["Users", "Users / Admin"]);
    const [get, open, upload] = tree.requests;
    expect(get.folder_id).toBe(tree.folders[1].id);
    expect(get.url).toBe("{{BASE}}/u/5#h");
    expect(JSON.parse(get.params!)).toEqual([
      { key: "a", value: "1 2", enabled: true },
      { key: "b", value: "", enabled: false },
    ]);
    expect(get.auth_type).toBe("basic");
    expect(open.auth_type).toBe("none");
    expect(upload.auth_type).toBe("bearer");
    expect(JSON.parse(upload.body_content!)).toEqual([{ key: "t", value: "1", enabled: true }]);
    expect(warnings).toHaveLength(2);
  });

  it("reads back what it exports", () => {
    const requests = [
      request({
        name: "One",
        method: "POST",
        url: "https://h:1/a/b?typed=1#x",
        params: rows(["q", "a&b=100%"], ["off", "2", false]),
        headers: rows(["X", "1"]),
        body_type: "raw",
        body_content: '{"plain":"text"}',
        auth_type: "oauth2",
        auth_config:
          '{"type":"oauth2","grant_type":"client_credentials","token_url":"u","client_id":"i","client_secret":"s","scope":""}',
      }),
    ];
    const variable: ApiVariable = {
      id: "v",
      var_key: "K",
      plain_value: "1",
      credential_id: null,
      credential_field: null,
      is_secret: 1,
      enabled: 0,
    };
    const json = toPostman({ name: "C", description: null }, [], requests, [variable]);
    const { tree, warnings } = parsePostman(json, null);
    const [one] = tree.requests;
    expect(warnings).toEqual([]);
    expect(one.url).toBe("https://h:1/a/b#x");
    expect(JSON.parse(one.params!)).toEqual([
      { key: "typed", value: "1", enabled: true },
      { key: "q", value: "a&b=100%", enabled: true },
      { key: "off", value: "2", enabled: false },
    ]);
    expect([one.method, one.body_type, one.body_content, one.auth_type]).toEqual([
      "POST",
      "raw",
      '{"plain":"text"}',
      "oauth2",
    ]);
    expect(tree.collectionVariables[0]).toMatchObject({ var_key: "K", is_secret: 1, enabled: 0 });
  });
});

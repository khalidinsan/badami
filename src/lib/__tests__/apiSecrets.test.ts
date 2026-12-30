import { describe, expect, it, vi } from "vitest";
import { isSecretName, looksLikeToken, maskText, maskValue } from "../apiSecrets";
import { parseCurl } from "../curlImporter";

vi.mock("@/db/client", () => ({ db: {} }));

describe("maskText", () => {
  it.each([
    ['{"token":"abc","n":1}', '{"token":"(set)","n":1}'],
    ['{"cookies":{"a":"b"},"n":"x"}', '{"cookies":{"a":"(set)"},"n":"x"}'],
    ['{"Authorization":["Basic x"]}', '{"Authorization":["(set)"]}'],
    ['{"data":"{\\"password\\":\\"abc\\"}"}', '{"data":"{\\"password\\":\\"(set)\\"}"}'],
    ['{"password":"cut of', '{"password":"(set)'],
    ['{"pin": 1234}', '{"pin": (set)}'],
    ["a=1&client_secret=abc&b=2", "a=1&client_secret=(set)&b=2"],
    ["https://u:p@h.test/x?sig=abc#t", "https://u:(set)@h.test/x?sig=(set)#t"],
    ["<wsse:Password>abc</wsse:Password>", "<wsse:Password>(set)</wsse:Password>"],
    ["X-Api-Key: abc\nAccept: b", "X-Api-Key: (set)\nAccept: b"],
    ["see {{CRED:id:key}} and {{NAME}}", "see (set) and {{NAME}}"],
    [`key ghp_${"a1".repeat(15)}.`, "key (set)."],
  ])("hides the secrets of %s", (text, masked) => {
    expect(maskText(text, [])).toBe(masked);
  });

  it("leaves ordinary text alone", () => {
    const text =
      '{"token_type":"bearer","max_tokens":100,"author":"Ann","keyboard":"x"} Basic information, Bearer authentication';
    expect(maskText(text, [])).toBe(text);
  });

  it("hides known values however they are written", () => {
    expect(maskText('a"b/c a%22b%2Fc {"x":"a\\"b/c"}', ['a"b/c'])).toBe('(set) (set) {"x":"(set)"}');
  });

  it("stays fast on a large body", () => {
    const body = JSON.stringify(Array.from({ length: 40_000 }, (_, i) => ({ id: i, name: `Item ${i}`, token: "t" })));
    const start = performance.now();
    expect(maskText(body, ["nothing"])).not.toContain('"token":"t"');
    expect(maskText(`"${"\\".repeat(1_000_000)}`, [])).toHaveLength(1_000_001);
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});

it("tells secrets from ids and settings", () => {
  for (const name of ["X-API-Key", "clientSecret", "csrfToken", "Set-Cookie", "PGPASSWORD"]) {
    expect(isSecretName(name), name).toBe(true);
  }
  for (const name of ["Accept", "author", "token_url", "Content-Type", "monkey"]) {
    expect(isSecretName(name), name).toBe(false);
  }
  expect(looksLikeToken("application/vnd.github.v3+json")).toBe(false);
  expect(looksLikeToken("3f2b8c1e-1111-4222-8333-444455556666")).toBe(false);
  expect(maskValue("Authorization", "Bearer {{TOKEN}}", [])).toBe("Bearer {{TOKEN}}");
});

describe("parseCurl", () => {
  it("reads forms, basic auth, and queries", () => {
    const form = parseCurl(`curl h.test -u ann:p:w -F a=1 -F file=@x.png -H 'Content-Type: multipart/form-data'`);
    expect(form.request).toMatchObject({
      method: "POST",
      url: "http://h.test",
      headers: null,
      body_type: "form_data",
      body_content: '[{"key":"a","value":"1","enabled":true}]',
      auth_config: '{"type":"basic","username":"ann","password":"p:w"}',
    });
    expect(form.warnings).toHaveLength(1);

    const query = parseCurl("curl -G https://h.test/s --data-urlencode 'q=a b' -m 5");
    expect(query.request).toMatchObject({ method: "GET", url: "https://h.test/s?q=a%20b" });
    expect(query.timeoutSeconds).toBe(5);

    const encoded = parseCurl("curl https://h.test -d a=b+c -d 'd=%26'").request;
    expect(encoded.body_type).toBe("urlencoded");
    expect(JSON.parse(encoded.body_content!).map((r: any) => r.value)).toEqual(["b c", "&"]);
  });

  it("explains what is wrong", () => {
    expect(() => parseCurl("wget x")).toThrow("not a cURL command");
    expect(() => parseCurl("curl 'x")).toThrow("never closed");
    expect(() => parseCurl("curl -X GET")).toThrow("no URL");
  });
});

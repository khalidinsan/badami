import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { BadamiExport, parseImport } from "..";
import type { CredentialInput } from "@/stores/credentialStore";

const bytes = (text: string) => new TextEncoder().encode(text);
const read = (text: string) => parseImport(bytes(text));
const field = (item: CredentialInput, key: string) => item.fields.find((f) => f.key === key)?.value;
const login = (item: CredentialInput) => [item.name, item.username, field(item, "password"), item.url];

describe("browser files", () => {
  it("reads Chrome, Edge, and Brave", async () => {
    const file = await read(
      "name,url,username,password,note\n" +
        "github.com,https://github.com/session,ana,\"p,a\"\"ss; 1\",\n" +
        "accounts.google.com,https://accounts.google.com/signin,ana@gmail.com, spaced ,\"two\nlines\"\n",
    );
    expect(file.source).toBe("Chrome, Edge, or Brave");
    expect(file.items.map(login)).toEqual([
      ["github.com", "ana", 'p,a"ss; 1', "https://github.com/session"],
      ["accounts.google.com", "ana@gmail.com", " spaced ", "https://accounts.google.com/signin"],
    ]);
    expect(file.items[1].notes).toBe("two\nlines");
    expect(file.items[0].urls).toEqual([{ url: "https://github.com/session", match: "domain" }]);
  });

  it("reads Firefox, which has no names, without its own account", async () => {
    const file = await read(
      '"url","username","password","httpRealm","formActionOrigin","guid","timeCreated","timeLastUsed","timePasswordChanged"\r\n' +
        '"https://www.tokopedia.com","budi","rahasia1",,"https://www.tokopedia.com","{0a1b}","1690000000000","1690000000000","1690000000000"\r\n' +
        '"chrome://FirefoxAccounts","0f0f","{""version"":1}","Firefox Accounts credentials",,"{9}","1","1","1"\r\n',
    );
    expect(file.source).toBe("Firefox");
    expect(file.items.map(login)).toEqual([["tokopedia.com", "budi", "rahasia1", "https://www.tokopedia.com"]]);
    expect(file.notes).toHaveLength(1);
    expect(file.items[0].fields.map((f) => f.key)).toEqual(["url", "username", "password"]);
  });

  it("reads Safari with its one-time codes", async () => {
    const file = await read(
      "Title,URL,Username,Password,Notes,OTPAuth\n" +
        "apple.com (ana),https://apple.com/,ana,Qw-12,,otpauth://totp/apple.com:ana?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&digits=8&period=60\n",
    );
    expect(file.source).toBe("Safari or Apple Passwords");
    expect(file.items[0].totp).toEqual({
      secret: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP",
      digits: 8,
      period: 60,
      algorithm: "SHA1",
    });
  });
});

describe("Bitwarden", () => {
  it("reads JSON with every kind of item, and says what stays behind", async () => {
    const file = await read(
      JSON.stringify({
        encrypted: false,
        folders: [{ id: "f1", name: "Work" }],
        items: [
          {
            type: 1,
            name: "GitLab",
            notes: "Owner",
            favorite: true,
            folderId: "f1",
            fields: [
              { name: "PIN", value: "9911", type: 1 },
              { name: "Team", value: "Core", type: 0 },
              { name: "Linked", value: null, type: 3 },
            ],
            login: {
              username: "ana",
              password: "s3cret",
              totp: "JBSWY3DPEHPK3PXP",
              uris: [
                { match: null, uri: "https://gitlab.com" },
                { match: 1, uri: "https://git.corp.test:8443" },
                { match: 3, uri: "https://x.test/login" },
                { match: 4, uri: "^https://.*$" },
                { match: null, uri: "androidapp://com.gitlab" },
              ],
              fido2Credentials: [{}],
            },
            passwordHistory: [{ password: "old", lastUsedDate: "2024-01-01" }],
          },
          { type: 2, name: "Wifi", notes: "code 12", secureNote: { type: 0 } },
          { type: 3, name: "Visa", card: { cardholderName: "Ana", number: "4111", expMonth: "4", code: "123" } },
          { type: 4, name: "Me", identity: { firstName: "Ana", passportNumber: "C123" } },
          { type: 5, name: "Key", sshKey: { privateKey: "-----BEGIN", publicKey: "ssh-ed25519 A" } },
        ],
      }),
    );
    const [gitlab, wifi, visa, me, key] = file.items;
    expect(login(gitlab)).toEqual(["GitLab", "ana", "s3cret", "https://gitlab.com"]);
    expect(gitlab).toMatchObject({ favorite: true, tags: ["Work"], notes: "Owner" });
    expect(gitlab.urls!.map((u) => u.match)).toEqual(["domain", "host", "exact", "never", "never"]);
    expect(gitlab.totp?.secret).toMatch(/^JBSWY3DPEHPK3PXPA+$/);
    expect(gitlab.fields.slice(3)).toEqual([
      { key: "pin", label: "PIN", sensitive: true, value: "9911" },
      { key: "team", label: "Team", sensitive: false, value: "Core" },
    ]);
    expect(wifi.type).toBe("secure_note");
    expect(field(wifi, "content")).toBe("code 12");
    expect(visa.fields.filter((f) => f.sensitive && f.value).map((f) => f.label)).toEqual(["Number", "Code"]);
    expect(field(visa, "exp_month")).toBe("4");
    expect(me.fields.find((f) => f.key === "passport_number")?.sensitive).toBe(true);
    expect(key.fields.find((f) => f.key === "private_key")?.sensitive).toBe(true);
    expect(file.notes.join()).toMatch(/passkey.*Older passwords.*regular expression/s);
  });

  it("explains an encrypted file", async () => {
    await expect(read('{"encrypted":true,"passwordProtected":true,"data":"2.x"}')).rejects.toThrow("is encrypted");
  });

  it("reads CSV with several addresses and custom fields", async () => {
    const file = await read(
      "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n" +
        'Social/Work,1,login,X,,"PIN: 1234\nKey: a: b\nmore",0,"https://x.com/a,b,https://twitter.com",ana,pw,JBSWY3DPEHPK3PXP\n' +
        ",,note,Door,Code 7,,0,,,,\n",
    );
    const [x, door] = file.items;
    expect(file.source).toBe("Bitwarden");
    expect(x.urls!.map((u) => u.url)).toEqual(["https://x.com/a,b", "https://twitter.com"]);
    expect(x).toMatchObject({ favorite: true, tags: ["Social", "Work"] });
    expect([field(x, "pin"), field(x, "key")]).toEqual(["1234", "a: b\nmore"]);
    expect(door.type).toBe("secure_note");
    expect(field(door, "content")).toBe("Code 7");
  });
});

describe("1Password", () => {
  it("reads CSV", async () => {
    const file = await read(
      "Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes\n" +
        "Netflix,https://netflix.com,ana,nf-1,,true,false,Home;TV,\n",
    );
    expect(file.source).toBe("1Password");
    expect(file.items[0]).toMatchObject({ name: "Netflix", favorite: true, tags: ["Home", "TV"] });
  });

  const data = {
    accounts: [
      {
        vaults: [
          {
            attrs: { name: "Personal" },
            items: [
              {
                favIndex: 1,
                state: "active",
                categoryUuid: "001",
                overview: { title: "Dropbox", url: "https://dropbox.com", urls: [{ url: "https://dropbox.com" }, { url: "https://db.tt" }], tags: ["Files"] },
                details: {
                  loginFields: [
                    { value: "ana", designation: "username", fieldType: "T" },
                    { value: "dbx", designation: "password", fieldType: "P" },
                  ],
                  notesPlain: "Shared",
                  sections: [
                    { title: "More", fields: [
                      { title: "one-time password", id: "TOTP_1", value: { totp: "otpauth://totp/x?secret=JBSWY3DPEHPK3PXP" } },
                      { title: "Recovery", id: "r", value: { concealed: "rec-1" } },
                      { title: "Since", id: "d", value: { date: 1577880000 } },
                    ] },
                  ],
                },
              },
              {
                categoryUuid: "102",
                overview: { title: "Prod DB" },
                details: { sections: [{ fields: [
                  { id: "hostname", title: "server", value: { string: "db.test" } },
                  { id: "password", title: "password", value: { concealed: "dbpw" } },
                ] }] },
              },
              {
                categoryUuid: "002",
                state: "archived",
                overview: { title: "Card" },
                details: { notesPlain: "Blue one", sections: [{ fields: [{ id: "ccnum", title: "number", value: { creditCardNumber: "4111" } }] }] },
              },
            ],
          },
        ],
      },
    ],
  };

  /** A ZIP archive with one file, as 1Password writes it */
  function zip(name: string, text: string, method: 0 | 8): Uint8Array {
    const body = method === 8 ? deflateRawSync(text) : Buffer.from(text);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(body.length, 20);
    entry.writeUInt16LE(name.length, 28);
    const before = Buffer.concat([local, Buffer.from(name), body]);
    const list = Buffer.concat([entry, Buffer.from(name)]);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(list.length, 12);
    end.writeUInt32LE(before.length, 16);
    return new Uint8Array(Buffer.concat([before, list, end]));
  }

  it.each([0, 8] as const)("reads 1PUX (compression %i)", async (method) => {
    const file = await parseImport(zip("export.data", JSON.stringify(data), method));
    const [dropbox, db, card] = file.items;
    expect(login(dropbox)).toEqual(["Dropbox", "ana", "dbx", "https://dropbox.com"]);
    expect(dropbox).toMatchObject({ favorite: true, tags: ["Files"], notes: "Shared" });
    expect(dropbox.urls).toHaveLength(2);
    expect(dropbox.totp?.secret).toMatch(/^JBSW/);
    expect(dropbox.fields.slice(3)).toEqual([
      { key: "recovery", label: "Recovery", sensitive: true, value: "rec-1" },
      { key: "since", label: "Since", sensitive: false, value: "2020-01-01" },
    ]);
    expect([db.type, field(db, "host"), field(db, "password")]).toEqual(["database", "db.test", "dbpw"]);
    expect(card).toMatchObject({ type: "secure_note", tags: ["Archived"] });
    expect([field(card, "content"), field(card, "number")]).toEqual(["Blue one", "4111"]);
  });

  it("refuses another ZIP file", async () => {
    await expect(parseImport(zip("photo.txt", "x", 0))).rejects.toThrow("isn't a 1Password export");
    await expect(parseImport(bytes("PK broken"))).rejects.toThrow("damaged");
  });
});

describe("KeePass", () => {
  it("reads KeePassXC", async () => {
    const file = await read(
      '"Group","Title","Username","Password","URL","Notes","TOTP","Icon","Last Modified","Created"\n' +
        '"Root/Servers","NAS","admin","n@s","http://192.168.1.5:5000","","","0","2024-05-01T08:00:00Z","2024-05-01T08:00:00Z"\n',
    );
    expect(file.source).toBe("KeePass");
    expect(login(file.items[0])).toEqual(["NAS", "admin", "n@s", "http://192.168.1.5:5000"]);
    expect(file.items[0].tags).toEqual(["Servers"]);
  });

  it("reads KeePass 2, where a backslash protects quotes", async () => {
    const file = await read(
      '"Account","Login Name","Password","Web Site","Comments"\r\n"Mail","ana","a\\"b\\\\c","https://mail.test","x"\r\n',
    );
    expect(login(file.items[0])).toEqual(["Mail", "ana", 'a"b\\c', "https://mail.test"]);
  });
});

describe("difficult files", () => {
  const expected = [["Käse", "ana", "p;w", "https://a.test"]];

  it("reads semicolons, tabs, a BOM, and the line of Excel", async () => {
    const rows = (s: string) => `name${s}url${s}username${s}password\r\nKäse${s}https://a.test${s}ana${s}"p;w"\r\n`;
    for (const text of [rows(";"), rows("\t"), `\uFEFF${rows(",")}`, `sep=;\r\n${rows(";")}`]) {
      expect((await read(text)).items.map(login)).toEqual(expected);
    }
  });

  it("reads UTF-16 and Windows letters", async () => {
    const text = "name,url,username,password\r\nKäse,https://a.test,ana,p;w\r\n";
    const utf16 = new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]));
    const windows = new Uint8Array(Buffer.from(text, "latin1"));
    for (const file of [utf16, windows]) {
      expect((await parseImport(file)).items.map(login)).toEqual(expected);
    }
  });

  it("leaves out a line whose values would shift, and never repeats it", async () => {
    const file = await read("name,url,username,password\nA,https://a.test,ana,pw,SHIFTED\nB,https://b.test,ana,ok\nC,https://c.test\n");
    expect(file.items.map((i) => i.name)).toEqual(["B"]);
    expect(file.notes).toEqual([expect.stringContaining("(2 items)")]);
    expect(JSON.stringify(file)).not.toContain("SHIFTED");
  });

  it("refuses a cut file, a foreign one, and an empty one without quoting it", async () => {
    await expect(read('name,url,username,password\nA,https://a.test,ana,"cut SECRET')).rejects.toThrow("a part is missing");
    await expect(read("date,amount\n1,SECRET\n")).rejects.toThrow("no password column");
    await expect(read('{"items":[SECRET')).rejects.toThrow("damaged");
    await expect(read("  ")).rejects.toThrow("empty");
  });

  it("keeps a code key that Badami can't use", async () => {
    const file = await read("Title,URL,Username,Password,Notes,OTPAuth\nSteam,https://steam.test,ana,p,,steam://ABC123\n");
    expect(file.items[0].totp).toBeUndefined();
    expect(field(file.items[0], "one_time_code_key")).toBe("steam://ABC123");
    expect(file.notes).toHaveLength(1);
  });

  it("hands Badami's own export to the backend", async () => {
    await expect(read('{"format":"badami-vault","version":1}')).rejects.toBeInstanceOf(BadamiExport);
  });
});

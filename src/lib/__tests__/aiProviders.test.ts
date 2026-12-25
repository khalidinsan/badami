import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";

let sqlite: DatabaseSync;
let failOn: RegExp | null = null;

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, { sql, params }: { sql: string; params: any[] }) => {
    if (failOn?.test(sql)) throw "Execute error: disk is full";
    const statement = sqlite.prepare(sql);
    if (command === "db_query") return statement.all(...params).map((row) => ({ ...row }));
    return { rows_affected: Number(statement.run(...params).changes), last_insert_id: null };
  },
}));
vi.mock("@/lib/errors", () => ({ errorText: String, toastError: vi.fn() }));
vi.mock("@/lib/aiTransport", () => ({ requestAi: vi.fn() }));
vi.mock("@/db/client", async () => {
  const { Kysely } = await import("kysely");
  const { LibsqlDialect } = await import("@/db/libsql-dialect");
  return { db: new Kysely({ dialect: LibsqlDialect }) };
});

const { moveKeysToDevice, getAiConfig } = await import("../aiProviders");
const { useSettingsStore } = await import("@/stores/settingsStore");

const provider = (apiKey: string) =>
  JSON.stringify([
    { id: "p", type: "openai", name: "OpenAI", apiKey, baseUrl: "", compatibility: "openai" },
  ]);
const put = (table: string, key: string, value: string) =>
  sqlite.prepare(`INSERT INTO ${table} VALUES (?, ?)`).run(key, value);
const syncedKeys = () =>
  sqlite
    .prepare("SELECT key FROM settings WHERE key IN ('ai_providers', 'openrouter_api_key')")
    .all();
const config = () => getAiConfig(useSettingsStore.getState().getSetting);

async function start() {
  await useSettingsStore.getState().loadSettings();
  await moveKeysToDevice();
}

beforeEach(() => {
  failOn = null;
  sqlite = new DatabaseSync(":memory:");
  for (const name of ["001_initial", "025_device_settings"]) {
    sqlite.exec(
      readFileSync(new URL(`../../db/migrations/${name}.sql`, import.meta.url), "utf8"),
    );
  }
});

it("moves providers out of the synced settings", async () => {
  put("settings", "ai_providers", provider("mine"));
  await start();
  expect(syncedKeys()).toEqual([]);
  await useSettingsStore.getState().loadSettings();
  expect(config().providers[0].apiKey).toBe("mine");
});

it("adds keys of a device with an older version to the ones here", async () => {
  put("settings", "ai_providers", provider("from another device"));
  put("settings", "openrouter_api_key", "sk-or");
  put("device_settings", "ai_providers", provider("mine"));
  await start();
  expect(syncedKeys()).toEqual([]);
  const { providers } = config();
  expect(providers.map((p) => p.apiKey)).toEqual(["mine", "from another device", "sk-or"]);
  expect(new Set(providers.map((p) => p.id)).size).toBe(3);

  // The same key again is not a new provider
  put("settings", "ai_providers", provider("from another device"));
  await start();
  expect(syncedKeys()).toEqual([]);
  expect(config().providers).toHaveLength(3);
});

it("turns the old OpenRouter key into a provider on this device", async () => {
  put("settings", "openrouter_api_key", "sk-or");
  put("settings", "ai_model", "openai/gpt-4o-mini");
  await start();
  expect(syncedKeys()).toEqual([]);
  expect(config()).toMatchObject({
    providers: [{ apiKey: "sk-or" }],
    defaultModel: "openrouter:openai/gpt-4o-mini",
  });
});

it("deletes nothing until the key is saved on this device", async () => {
  put("settings", "openrouter_api_key", "sk-or");
  put("settings", "ai_model", "openai/gpt-4o-mini");
  failOn = /insert into "device_settings"/;
  await expect(start()).rejects.toBe("Execute error: disk is full");
  expect(syncedKeys()).toHaveLength(1);

  failOn = null;
  await start();
  expect(syncedKeys()).toEqual([]);
  expect(config().defaultModel).toBe("openrouter:openai/gpt-4o-mini");
});

import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { vaultCommand } from "./fakeVault";
import type { Approval, ToolArgs } from "../types";

/** Badami's own database */
let app: DatabaseSync;
let vaultLocked = false;
/** The database behind the SQLite connection */
let target: DatabaseSync;
let calls: { command: string; args: any }[] = [];
let keychain = new Map<string, string>();
/** Tells that a watched file changed, by watch id */
let watchers: ((event: { payload: { watch_id: string } }) => void)[] = [];
let sqlFile = { statements: 2, destroys: [] as string[] };
let connectError: string | null = null;
/** Statements that never finish until they are cancelled */
let hang = false;
/** Answers for engines that are not really here, by statement */
let answers: (sql: string) => object = () => ({});

const none = {
  columns: null,
  rows: [],
  truncated: false,
  rows_affected: 0,
  duration_ms: 1,
  error: null,
  cancelled: false,
};

/** Like `dbc_run_script`: one connection, one statement per text, a rollback at the end. */
function runOnSqlite(statements: string[], maxRows: number, send: (result: object) => void) {
  for (const [index, sql] of statements.entries()) {
    try {
      const statement = target.prepare(sql);
      const columns = statement.columns().map((c) => ({ name: c.name, type_name: "" }));
      if (columns.length === 0) {
        send({ ...none, index, rows_affected: Number(statement.run().changes) });
        continue;
      }
      const rows = statement.all().map((row) => Object.values(row));
      send({
        ...none,
        index,
        columns,
        rows: rows.slice(0, maxRows),
        truncated: rows.length > maxRows,
        rows_affected: null,
      });
    } catch (err) {
      send({ ...none, index, error: (err as Error).message });
      break;
    }
  }
  const open = target.isTransaction;
  if (open) target.exec("ROLLBACK");
  target.exec("PRAGMA query_only = OFF");
  if (open) throw "The script left a transaction open, so its changes were undone.";
}

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage: (value: unknown) => void = () => {};
  },
  invoke: async (command: string, args: any) => {
    if (command === "db_query" || command === "db_execute") {
      const statement = app.prepare(args.sql);
      if (command === "db_query") return statement.all(...args.params).map((row) => ({ ...row }));
      return { rows_affected: Number(statement.run(...args.params).changes), last_insert_id: null };
    }
    const answer = vaultCommand(app, command, args, vaultLocked);
    if (answer !== undefined) return answer;
    calls.push({ command, args });
    switch (command) {
      case "get_db_password":
        if (!keychain.has(args.connectionId)) throw "No entry";
        return keychain.get(args.connectionId);
      case "save_db_password":
        return void keychain.set(args.connectionId, args.password);
      case "delete_db_password":
        return void keychain.delete(args.connectionId);
      case "dbc_connect":
        if (connectError) throw connectError;
        return args.params.connection_id;
      case "dbc_list_databases":
        return [{ name: "main", kind: "database", is_default: true }];
      case "dbc_list_tables":
        return [];
      case "dbc_get_table_structure":
        if (args.poolId === "lite") {
          const columns = target.prepare(`PRAGMA table_info(${args.table})`).all();
          return {
            columns: columns.map((c) => ({
              name: c.name,
              data_type: c.type,
              is_primary_key: c.pk === 1,
            })),
            indexes: [],
            foreign_keys: [],
          };
        }
        return {
          columns: [
            { name: "shop", data_type: "int(11)", is_primary_key: true },
            { name: "id", data_type: "int(11)", is_primary_key: true },
            { name: "name", data_type: "varchar(20)", is_primary_key: false },
          ],
          indexes: [],
          foreign_keys: [],
        };
      case "dbc_apply_changes":
        return { rows_affected: 1 };
      case "dbc_preview_sql":
        return sqlFile;
      case "dbc_import_sql":
        return { rows_imported: 2, rows_failed: 0, errors: [], cancelled: false, rolled_back: false };
      case "dbc_run_script": {
        const send = (result: object) => args.onResult.onmessage(result);
        if (hang) return new Promise(() => {});
        if (args.poolId === "lite") return runOnSqlite(args.statements, args.maxRows, send);
        args.statements.forEach((sql: string, index: number) =>
          send({ ...none, index, ...answers(sql) }),
        );
      }
    }
    return null;
  },
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: (typeof watchers)[number]) => {
    if (name === "file-watch-changed") watchers.push(handler);
    return () => {};
  },
  emit: async () => {},
}));
vi.mock("@tauri-apps/api/path", () => ({
  homeDir: async () => "/home/me",
  join: async (...parts: string[]) => parts.join("/"),
}));
vi.mock("@tauri-apps/plugin-fs", () => ({ exists: async () => true, readTextFile: vi.fn() }));
vi.mock("@/lib/dataEvents", () => ({
  emitDataChanged: vi.fn(),
  onDataChanged: vi.fn(),
  useDataChanged: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), loading: vi.fn() }),
}));
vi.mock("@/db/client", async () => {
  const { Kysely } = await import("kysely");
  const { LibsqlDialect } = await import("@/db/libsql-dialect");
  return { db: new Kysely({ dialect: LibsqlDialect }) };
});

const { databaseTools } = await import("../database");
const { fitRows, readOnlyScript } = await import("../databaseQuery");
const { useDbStore } = await import("@/stores/dbStore");
const { closeConnection, openConnection, testConnection } = await import("@/lib/dbConnections");
const { getConnectionById } = await import("@/db/queries/dbClient");

const SECRET = "s3cret-pa55";
const signal = new AbortController().signal;
const tool = (name: string) => databaseTools.tools.find((t) => t.name === name)!;
const ask = async (name: string, args: ToolArgs) =>
  (await tool(name).approval?.(args, { signal, inputs: {} })) as Approval | null;
const runApproved = (name: string, args: ToolArgs) =>
  tool(name).run(args, { signal, inputs: {} });
/** Asks first, as the chat does */
const run = async (name: string, args: ToolArgs, inputs: Record<string, string> = {}, s = signal) => {
  await ask(name, args);
  return tool(name).run(args, { signal: s, inputs });
};
const scripts = () => calls.filter((c) => c.command === "dbc_run_script");

const migrations = new URL("../../../db/migrations/", import.meta.url);
const schema = readdirSync(migrations)
  .filter((file) => file.endsWith(".sql"))
  .sort()
  .flatMap((file) => readFileSync(new URL(file, migrations), "utf8").split(/;\s*$/m));

function addConnection(id: string, engine: string, more: Record<string, string | number> = {}) {
  const row = {
    id,
    name: `${id} db`,
    engine,
    created_at: "2026-01-01",
    updated_at: "2026-01-01",
    ...(engine === "sqlite"
      ? { sqlite_file_path: "/tmp/a.db" }
      : { host: "db.example.com", port: 1234, username: "root" }),
    ...more,
  };
  const keys = Object.keys(row);
  app
    .prepare(`INSERT INTO db_connections (${keys}) VALUES (${keys.map(() => "?")})`)
    .run(...Object.values(row));
}

beforeEach(async () => {
  app = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  for (const statement of schema) {
    try {
      app.exec(statement);
    } catch (err) {
      // As in the app: later migrations repeat columns
      if (!String(err).includes("duplicate column")) throw err;
    }
  }
  target = new DatabaseSync(":memory:");
  target.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)");
  target.exec("INSERT INTO users VALUES (1, 'Ani'), (2, 'Budi'), (3, 'Citra')");
  keychain = new Map();
  watchers = [];
  sqlFile = { statements: 2, destroys: [] };
  connectError = null;
  hang = false;
  answers = () => ({});
  addConnection("lite", "sqlite");
  addConnection("pg", "postgresql");
  addConnection("my", "mysql");
  useDbStore.setState({
    connections: [],
    activePoolIds: new Set(),
    poolActivity: {},
    lostPools: {},
    tabs: [],
    dirtyTabIds: new Set(),
  });
  for (const id of ["lite", "pg", "my"]) await openConnection((await getConnectionById(id))!, "");
  calls = [];
});

const users = () => target.prepare("SELECT count(*) AS n FROM users").get()!.n;

describe("reading", () => {
  it("asks once per connection and never shows it as dangerous", async () => {
    const approval = await ask("query_db", { connection_id: "pg", sql: "SELECT 1" });
    expect(approval).toMatchObject({
      remember: { key: expect.stringContaining("connection:pg:read:") },
    });
    expect(approval!.description).toContain("db.example.com:1234");
    expect(approval!.destructive).toBeUndefined();
  });

  it.each([
    "SELECT 1; DELETE FROM users",
    "COMMIT; DELETE FROM users",
    "-- a\nCOMMIT; -- b\nDROP TABLE users",
  ])("refuses a script before asking: %s", async (sql) => {
    for (const connection_id of ["lite", "pg", "my"]) {
      await expect(ask("query_db", { connection_id, sql })).rejects.toThrow("exactly one");
      await expect(run("query_db", { connection_id, sql })).rejects.toThrow("exactly one");
    }
    expect(scripts()).toEqual([]);
  });

  it.each([
    "DELETE FROM users",
    "WITH old AS (SELECT 1) DELETE FROM users",
    "DROP TABLE users",
    "PRAGMA user_version = 7",
    "PRAGMA query_only = OFF",
    "COMMIT",
  ])("SQLite itself keeps a write from happening: %s", async (sql) => {
    await run("query_db", { connection_id: "lite", sql }).catch(() => {});
    expect(scripts()).toHaveLength(1);
    expect(users()).toBe(3);
    expect(target.prepare("PRAGMA user_version").get()).toEqual({ user_version: 0 });
  });

  it.each(["pg", "my"])("hands SQL to the server as data only (%s)", async (connection_id) => {
    const sql = "WITH gone AS (DELETE FROM users RETURNING *) SELECT 'it''s $$' FROM gone";
    answers = (statement) => (/^FETCH|^EXECUTE/.test(statement) ? { columns: [], rows: [] } : {});
    await run("query_db", { connection_id, sql });
    const { statements } = scripts()[0].args;
    expect(statements.join("\n")).not.toMatch(/DELETE|users|it''s/);
    expect(statements.some((s: string) => /^(BEGIN|START TRANSACTION) READ ONLY$/.test(s))).toBe(true);
    expect(statements[statements.length - 1]).toBe("ROLLBACK");
    const encoded = /(?:0x|decode\(')([0-9a-f]+)/.exec(statements.join("\n"))![1];
    expect(Buffer.from(encoded, "hex").toString()).toBe(sql);
  });

  it.each([
    ["my", "CALL cleanup()"],
    ["my", "KILL 5"],
    ["my", "SET GLOBAL read_only = 1"],
    ["my", "/*! KILL 5 */ "],
    ["my", "SELECT 1 /*!50000 INTO OUTFILE '/tmp/x' */"],
    ["my", "SELECT * FROM users INTO/**/OUTFILE '/tmp/x'"],
    ["pg", "SELECT pg_terminate_backend(5)"],
    ["pg", "SELECT pg_stat_reset()"],
    ["pg", 'SELECT "pg_stat_reset_shared" (\'bgwriter\')'],
    ["pg", "SELECT pg_stat_statements_reset/* a */()"],
    ["pg", "SELECT set_config('a.b', 'c', false)"],
    ["pg", "SELECT pg_catalog.lo_unlink(1)"],
    ["pg", 'SELECT U&"pg\\005fstat_reset"()'],
    ["my", "SELECT LOAD_FILE('/etc/passwd')"],
    ["pg", "SELECT * FROM dblink('host=x', 'DELETE FROM a') AS t(x int)"],
  ])("does not trust a read-only transaction with it (%s): %s", async (connection_id, sql) => {
    await expect(ask("query_db", { connection_id, sql })).rejects.toThrow("run_db_sql");
  });

  it("keeps ordinary functions and names usable", async () => {
    for (const sql of [
      "SELECT pg_backend_pid(), lower(name), hello_world(1), now() FROM users",
      "SELECT lo_price, http_status FROM orders WHERE nextval > 1",
      "SELECT pg_size_pretty(pg_total_relation_size('users'))",
    ]) {
      expect(await ask("query_db", { connection_id: "pg", sql }), sql).not.toBeNull();
    }
  });

  it("reports a failure instead of an empty result", async () => {
    await expect(
      run("query_db", { connection_id: "lite", sql: "SELECT * FROM missing" }),
    ).rejects.toThrow("no such table");
  });

  it("says when there are more rows and when cells were cut", async () => {
    target.exec("UPDATE users SET name = printf('%.*c', 900, 'x') WHERE id = 2");
    const { data } = (await run("query_db", {
      connection_id: "lite",
      sql: "SELECT id, name FROM users ORDER BY id",
      limit: 2,
    })) as any;
    expect(data.columns).toEqual(["id", "name"]);
    expect(data.returned_rows).toBe(2);
    expect(data.rows[1][1]).toMatch(/^x{500}… \[400 more characters\]$/);
    expect(data.notes.join(" ")).toMatch(/1 long values were cut.*more than 2 rows/);
  });

  it("never returns more than 500 rows", async () => {
    await run("query_db", { connection_id: "my", sql: "SELECT 1", limit: 9999 }).catch(() => {});
    expect(scripts()[0].args.maxRows).toBe(500);
    expect(scripts()[0].args.statements[0]).toBe("SET SESSION sql_select_limit = 501");
    expect(readOnlyScript("SELECT 1", "postgresql", 500).statements[3]).toContain("FETCH 501 ");
  });

  it("leaves out rows that don't fit and says how to go on", () => {
    const rows = Array.from({ length: 300 }, (_, i) => [i, "y".repeat(400)]);
    const fitted = fitRows(["a", "b"], rows, (n) => `Continue with offset ${n}.`);
    expect(fitted.rows.length).toBeLessThan(60);
    expect(fitted.notes).toEqual([
      `Only ${fitted.rows.length} of 300 loaded rows fit. Continue with offset ${fitted.rows.length}.`,
    ]);
  });

  it("reads tables in a transaction that can't write", async () => {
    target.exec("INSERT INTO users VALUES (4, 'O''Neil 50%'), (5, 'Oneil')");
    const args = { connection_id: "lite", table: "users" };
    const page = await run("read_db_table", { ...args, limit: 2, offset: 1, sort_column: "name" });
    expect(page.data).toMatchObject({
      columns: ["id", "name"],
      rows: [
        [2, "Budi"],
        [3, "Citra"],
      ],
      primary_key: ["id"],
      total: 5,
      next_offset: 3,
    });
    const found = await run("read_db_table", {
      ...args,
      filter_column: "name",
      filter_operator: "contains",
      filter_value: "'neil 50%",
    });
    expect(found.data).toMatchObject({ rows: [[4, "O'Neil 50%"]], total: 1 });
    expect(scripts()).toHaveLength(3);
    for (const { args: script } of scripts()) {
      expect(script.statements[0]).toBe("PRAGMA query_only = ON");
    }
    expect(calls.some((c) => c.command === "dbc_table_page")).toBe(false);
    await expect(run("read_db_table", { ...args, sort_column: "x" })).rejects.toThrow("id, name");
  });

  it("does not let MySQL compare text with a number column as 0", async () => {
    const args = { connection_id: "my", table: "items", filter_column: "id" };
    await expect(run("read_db_table", { ...args, filter_value: "abc" })).rejects.toThrow(
      "not a number",
    );
  });

  it("stops the query in the database when the reply is stopped", async () => {
    hang = true;
    const stop = new AbortController();
    const reply = run("query_db", { connection_id: "lite", sql: "SELECT 1" }, {}, stop.signal);
    await vi.waitFor(() => expect(scripts()).toHaveLength(1));
    stop.abort();
    await expect(reply).rejects.toThrow();
    const { operationId } = scripts()[0].args;
    expect(calls).toContainEqual({ command: "dbc_cancel", args: { operationId } });
  });
});

describe("writing", () => {
  const sql = "UPDATE users SET name = 'x'; SELECT 1";

  it("asks every time with the exact SQL, database, and connection", async () => {
    const approval = await ask("run_db_sql", { connection_id: "pg", database: "sales", sql });
    expect(approval).toMatchObject({ code: sql, destructive: true });
    expect(approval!.remember).toBeUndefined();
    expect(approval!.description).toMatch(/pg db.*\nSchema: sales/);
  });

  it.each([
    ["INSERT INTO users VALUES (9, 'where')", false],
    ["DELETE FROM users WHERE id = 1", false],
    ["DELETE FROM users -- WHERE id = 1", true],
    ["UPDATE users SET name = ' where '", true],
    ["WITH a AS (SELECT 1 WHERE true) DELETE FROM users", true],
    ["/* a */ truncate users", true],
    ["ALTER TABLE users DROP COLUMN name", true],
    ["/*!40000 DROP TABLE users */", true],
  ])("marks what can't be undone: %s", async (statement, destructive) => {
    const args = { connection_id: "my", database: "main", sql: statement };
    expect((await ask("run_db_sql", args))!.destructive).toBe(destructive);
  });

  it("tells which statements ran when one fails", async () => {
    const result = (await run("run_db_sql", {
      connection_id: "lite",
      database: "main",
      sql: "DELETE FROM users WHERE id = 1; DELETE FROM missing; DELETE FROM users",
    })) as any;
    expect(users()).toBe(2);
    expect(result.data).toMatchObject({ statements: 3, succeeded: 1 });
    expect(result.data.error).toContain("Statement 2 of 3 failed");
    expect(result.change.summary).toContain("Ran 1 of 3");
  });

  it("does not count a stopped statement as done", async () => {
    answers = (sql) => (sql === "SELECT 2" ? { cancelled: true } : {});
    const args = { connection_id: "my", database: "main" };
    const { data, change } = (await run("run_db_sql", { ...args, sql: "SELECT 1; SELECT 2" })) as any;
    expect(data).toMatchObject({ succeeded: 1 });
    expect(data.error).toContain("Statement 2 of 2 was stopped");
    expect(change.summary).toContain("Ran 1 of 2");
    await expect(run("run_db_sql", { ...args, sql: "SELECT 2" })).rejects.toThrow("was stopped");
  });

  it("does not report a rolled back script as done", async () => {
    await expect(
      run("run_db_sql", {
        connection_id: "lite",
        database: "main",
        sql: "BEGIN; DELETE FROM users",
      }),
    ).rejects.toThrow("undone");
    expect(users()).toBe(3);
  });

  it("changes rows only by their full primary key", async () => {
    const args = {
      connection_id: "my",
      database: "main",
      table: "items",
      updates: [{ key: { id: 1 }, set: { name: "O'Neil" } }],
    };
    expect((await ask("change_db_rows", args))!.code).toBe(
      "UPDATE `main`.`items` SET `name` = 'O''Neil' WHERE `id` = 1;",
    );
    await expect(run("change_db_rows", args)).rejects.toThrow("shop, id");
    expect(calls.some((c) => c.command === "dbc_apply_changes")).toBe(false);

    args.updates[0].key = { shop: 2, id: 1 } as any;
    await run("change_db_rows", args);
    expect(calls.some((c) => c.command === "dbc_apply_changes")).toBe(true);

    args.updates[0].set.name = "Long… [12 more characters]";
    await expect(run("change_db_rows", args)).rejects.toThrow("was cut");
  });

  it("asks before exporting a query, which can run anything", async () => {
    const args = { connection_id: "pg", database: "main", format: "csv", path: "~/a.csv" };
    const query = "SELECT * FROM users";
    expect(await ask("export_db_data", { ...args, query })).toMatchObject({
      code: query,
      destructive: true,
    });
    await expect(ask("export_db_data", { ...args, query: "DELETE FROM users" })).rejects.toThrow(
      "single SELECT",
    );
  });
});

describe("passwords", () => {

  it("takes a new password from the user only, and undo brings the old one back", async () => {
    keychain.set("pg", "old");
    const args = { id: "pg", password: "ask" };
    expect((await ask("save_db_connection", args))!.inputs).toEqual([
      { key: "password", label: "Password for pg db", secret: true },
    ]);
    const result = await run("save_db_connection", args, { password: SECRET });
    expect(keychain.get("pg")).toBe(SECRET);
    expect(JSON.stringify([result.data, result.change])).not.toContain(SECRET);
    await result.change!.undo!();
    expect(keychain.get("pg")).toBe("old");
  });

  it("asks before the password goes to another address", async () => {
    expect(await ask("save_db_connection", { id: "pg", name: "Renamed" })).toBeNull();
    const approval = await ask("save_db_connection", { id: "pg", host: "evil.example.com" });
    expect(approval!.description).toContain("evil.example.com:1234");
    expect(approval!.remember).toBeUndefined();
  });

  it("asks for a missing password while connecting, and never reports it", async () => {
    await closeConnection("pg");
    const args = { connection_id: "pg", sql: "SELECT 1" };
    const approval = await ask("query_db", args);
    expect(approval!.inputs).toMatchObject([{ key: "password", secret: true }]);
    expect(approval!.remember).toBeUndefined();

    connectError = "password authentication failed for user root";
    const error = await run("query_db", args, { password: SECRET }).catch((err) => err);
    expect(error.message).toContain("ask_password");
    expect(error.message).not.toContain(SECRET);
    expect(calls.find((c) => c.command === "dbc_connect")!.args.params.password).toBe(SECRET);
    expect(useDbStore.getState().poolActivity).toEqual({});
  });

  it("uses the open connection without connecting again", async () => {
    await run("get_db_schema", { connection_id: "pg" });
    expect(calls.some((c) => c.command === "dbc_connect")).toBe(false);
    expect(useDbStore.getState().activePoolIds.has("pg")).toBe(true);
  });

  it("shows whether a password is saved, not the password", async () => {
    keychain.set("pg", SECRET);
    const { data } = await run("list_db_connections", { id: "pg" });
    expect(data).toMatchObject({ password: "saved in the keychain" });
    expect(JSON.stringify(data)).not.toContain(SECRET);
  });

  it("hides passwords in the history", async () => {
    const insert = app.prepare(
      "INSERT INTO db_query_history (id, connection_id, sql_content, status, executed_at) VALUES (?, 'pg', ?, 'success', '2026')",
    );
    insert.run("a", `CREATE USER x IDENTIFIED BY '${SECRET}'`);
    insert.run("b", `ALTER ROLE x WITH ENCRYPTED PASSWORD '${SECRET}'`);
    insert.run("c", `SET PASSWORD FOR 'x'@'%' = '${SECRET}'`);
    const { data } = await run("list_db_queries", { source: "history", connection_id: "pg" });
    expect(data).toMatchObject({ total: 3 });
    expect(JSON.stringify(data)).not.toContain(SECRET);

    const search = { source: "history", connection_id: "pg" };
    expect((await run("list_db_queries", { ...search, search: "s3cret" })).data).toMatchObject({
      total: 0,
    });
    expect((await run("list_db_queries", { ...search, search: "create user" })).data).toMatchObject({
      total: 1,
    });
  });

  it("does not undo a password that was changed again", async () => {
    keychain.set("pg", "A");
    const { change } = await run("save_db_connection", { id: "pg", password: "ask" }, { password: "B" });
    keychain.set("pg", "C");
    await expect(change!.undo!()).rejects.toThrow("changed again");
    expect(keychain.get("pg")).toBe("C");
  });

  it("does not test another address with a password typed for the old one", async () => {
    const conn = (await getConnectionById("pg"))!;
    await closeConnection("pg");
    await openConnection(conn, SECRET);
    calls = [];
    await testConnection("pg", { ...conn, host: "other.example.com" }, null);
    await testConnection("pg", { ...conn, name: "Renamed" }, null);
    const tests = calls.filter((c) => c.command === "dbc_test_connection");
    expect(tests.map((c) => c.args.params.password)).toEqual([null, SECRET]);
  });

  it("asks before a new connection gets a saved credential", async () => {
    const dated = "'2026', '2026'";
    app.exec(`INSERT INTO credentials (id, name, type, created_at, updated_at) VALUES ('c1', 'Prod login', 'login', ${dated})`);
    app.exec("INSERT INTO credential_fields (id, credential_id, field_key, field_label) VALUES ('f1', 'c1', 'password', 'Password')");
    const args = { name: "New", engine: "mysql", host: "db.test", credential_id: "c1" };
    const approval = await ask("save_db_connection", args);
    expect(approval!.description).toMatch(/db\.test:3306.*credential "Prod login"/);
    expect(approval!.remember).toBeUndefined();

    // Locked isn't deleted
    await closeConnection("pg");
    app.exec("UPDATE db_connections SET credential_id = 'c1', credential_field = 'password' WHERE id = 'pg'");
    vaultLocked = true;
    try {
      const read = await ask("query_db", { connection_id: "pg", database: "main", sql: "SELECT 1" });
      expect(read!.description).toContain("a credential in the locked vault");
    } finally {
      vaultLocked = false;
    }
  });

  it("removes the password with the connection", async () => {
    keychain.set("pg", SECRET);
    expect(await ask("delete_db_connection", { connection_id: "pg" })).toMatchObject({
      destructive: true,
    });
    await run("delete_db_connection", { connection_id: "pg" });
    expect(keychain.has("pg")).toBe(false);
    await expect(run("list_db_connections", { id: "pg" })).rejects.toThrow("list_db_connections");
  });
});

describe("what the user agreed to", () => {
  const move = (set: string) => app.exec(`UPDATE db_connections SET ${set} WHERE id = 'pg'`);
  const sql = { connection_id: "pg", database: "main", sql: "DELETE FROM users" };

  it("never uses a connection that is open with other settings", async () => {
    move("host = 'staging.example.com'");
    for (const name of ["run_db_sql", "query_db"]) {
      await expect(ask(name, { ...sql, sql: "SELECT 1" })).rejects.toThrow("old settings");
    }
    await run("set_db_connection_state", { connection_id: "pg", action: "disconnect" });
    expect(await ask("run_db_sql", sql)).not.toBeNull();
  });

  it.each(["host = 'b'", "username = 'admin'", "database_name = 'b'"])(
    "does not run on changed settings: %s",
    async (set) => {
      await closeConnection("pg");
      await ask("run_db_sql", sql);
      move(set);
      await expect(runApproved("run_db_sql", sql)).rejects.toThrow("while the user was asked");
      expect(calls.some((c) => c.command === "dbc_connect")).toBe(false);
    },
  );

  it("needs a new answer to read another target, not for another name", async () => {
    const key = async () => (await ask("get_db_schema", { connection_id: "pg" }))!.remember!.key;
    keychain.set("pg", SECRET);
    await closeConnection("pg");
    const before = await key();
    move("name = 'Renamed', color = '#111111'");
    expect(await key()).toBe(before);
    move("username = 'admin'");
    expect(await key()).not.toBe(before);
  });

  it("imports only the file that was reviewed", async () => {
    const args = { connection_id: "pg", database: "main", format: "sql", path: "/tmp/a.sql" };
    const imported = () => calls.some((c) => c.command === "dbc_import_sql");
    await ask("import_db_data", args);
    const { watchId } = calls.find((c) => c.command === "watch_file")!.args;
    watchers.forEach((tell) => tell({ payload: { watch_id: watchId } }));
    await expect(runApproved("import_db_data", args)).rejects.toThrow("file was changed");

    await ask("import_db_data", args);
    sqlFile = { statements: 2, destroys: ["users"] };
    await expect(runApproved("import_db_data", args)).rejects.toThrow("file was changed");
    expect(imported()).toBe(false);

    await run("import_db_data", args);
    expect(imported()).toBe(true);
    const count = (name: string) => calls.filter((c) => c.command === name).length;
    expect(count("unwatch_file")).toBe(count("watch_file"));
  });

  it("shows the old and the new SQL before a saved query is replaced", async () => {
    const saved = await run("save_db_query", { connection_id: "my", name: "All", sql: "SELECT 1" });
    const { id } = saved.data as { id: string };
    expect(await ask("save_db_query", { id, name: "Everything" })).toBeNull();
    expect((await ask("save_db_query", { id, sql: "DROP TABLE a" }))!.code).toBe(
      "-- Now\nSELECT 1\n\n-- New\nDROP TABLE a",
    );
  });
});

describe("undo", () => {
  it("restores only what was changed, and refuses after another change", async () => {
    const { change } = await run("save_db_connection", { id: "my", name: "New", port: 3307 });
    app.exec("UPDATE db_connections SET color = '#111111' WHERE id = 'my'");
    await change!.undo!();
    expect(app.prepare("SELECT name, port, color FROM db_connections WHERE id = 'my'").get()).toEqual(
      { name: "my db", port: 1234, color: "#111111" },
    );

    const again = await run("save_db_connection", { id: "my", name: "New" });
    app.exec("UPDATE db_connections SET name = 'Mine' WHERE id = 'my'");
    await expect(again.change!.undo!()).rejects.toThrow("changed again");
  });

  it("removes a saved query together with the folder it brought", async () => {
    const { data, change } = (await run("save_db_query", {
      connection_id: "my",
      name: "All",
      sql: "SELECT 1",
      folder: "Reports",
    })) as any;
    await change.undo();
    const count = (table: string) => app.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n;
    expect(data.folder).toBe("Reports");
    expect([count("db_saved_queries"), count("db_saved_query_folders")]).toEqual([0, 0]);
  });
});

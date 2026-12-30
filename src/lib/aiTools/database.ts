import { exists } from "@tauri-apps/plugin-fs";
import {
  fetchTables,
  fetchTableStructure,
  knownRowCount,
  refreshTables,
} from "@/hooks/useDbSchema";
import { logResult } from "@/hooks/useQueryEditor";
import { notifyTableChanged } from "@/hooks/useTableData";
import {
  applyTableChanges,
  executeDdl,
  exportRows,
  exportSql,
  getCreateStatement,
  importCsv,
  importSql,
  matchColumns,
  previewCsv,
  previewSql,
  type ColumnValue,
  type FilterOperator,
  type ImportResult,
  type StatementResult,
  type TableChanges,
} from "@/lib/dbApi";
import { emptyTable, refreshAfterScript, removeTable } from "@/lib/dbTableActions";
import {
  generateAddColumn,
  generateAddForeignKey,
  generateAddIndex,
  generateCreateTable,
  generateDropColumn,
  generateDropForeignKey,
  generateDropIndex,
  joinStatements,
  quoteIdentifier,
  type ColumnDef,
  type ForeignKeyDef,
  type IndexDef,
} from "@/lib/ddlGenerator";
import { isDestructive, isReadStatement, splitStatements } from "@/lib/sqlDialect";
import { rowToSql } from "@/lib/tableEdits";
import { useDbStore } from "@/stores/dbStore";
import type { DbConnectionRow } from "@/types/db";
import { connectionTools } from "./databaseConnections";
import {
  abortable,
  cancellable,
  collectScript,
  CUT_VALUE,
  DEFAULT_ROWS,
  fitRows,
  MAX_ROWS,
  readOnlyScript,
  readRows,
  runReadOnly,
  ROW_SPACE,
} from "./databaseQuery";
import { checkReviewed, finishReview, reviewFile } from "./databaseFile";
import { savedQueryTools } from "./databaseSaved";
import {
  approvedConnection,
  askingConnection,
  bounded,
  connect,
  CONNECTION_ID,
  connectionItem,
  DATABASE,
  engineOf,
  localPath,
  readApproval,
  resolveDatabase,
  startAt,
  writeApproval,
} from "./databaseShared";
import type { ToolArgs, ToolModule, ToolSpec } from "./types";

const reads = async (args: ToolArgs) => readApproval(await askingConnection(args));

// ── Schema ──────────────────────────────────────────────────────────

const MAX_CREATE = 8000;

const getSchema: ToolSpec = {
  name: "get_db_schema",
  description:
    "Without a table: list the databases or schemas of a connection, and the tables and views of one with their size. With a table: its columns, indexes, foreign keys, and create statement. Look here before writing SQL.",
  properties: {
    connection_id: CONNECTION_ID,
    database: { ...DATABASE, description: `${DATABASE.description} Leave out for the default one.` },
    table: { type: "string", description: "Show the structure of this table or view" },
    search: { type: "string", description: "Part of the table names to list" },
    limit: { type: "integer", description: "Tables to list. Default 100, at most 300" },
    offset: {
      type: "integer",
      description: "Tables to skip. With table: characters of the create statement to skip.",
    },
  },
  required: ["connection_id"],
  busy: "Looking at the database structure",
  approval: reads,
  run: async (args, ctx) => {
    const { database: wanted, table, search, limit, offset } = args;
    const conn = await approvedConnection(args);
    await connect(conn, ctx);
    const { database, all } = await resolveDatabase(conn, wanted, ctx.signal);
    const start = startAt(offset);

    if (table) {
      const [structure, create] = await abortable(
        ctx.signal,
        Promise.all([
          fetchTableStructure(conn.id, database, table),
          getCreateStatement({ poolId: conn.id, database, table }),
        ]),
      );
      const end = start + MAX_CREATE;
      return {
        data: {
          database,
          table,
          columns: structure.columns.map(({ ordinal_position: _, ...column }) => column),
          indexes: structure.indexes,
          foreign_keys: structure.foreign_keys,
          create_statement: create.slice(start, end),
          ...(end < create.length && {
            create_statement_characters: create.length,
            next_offset: end,
          }),
        },
      };
    }

    const term = search?.toLowerCase();
    const tables = (await abortable(ctx.signal, fetchTables(conn.id, database))).filter(
      (t) => !term || t.name.toLowerCase().includes(term),
    );
    const shown = tables.slice(start, start + bounded(limit, 100, 300));
    const next = start + shown.length;
    return {
      data: {
        [all[0].kind === "schema" ? "schemas" : "databases"]: all.map((d) => d.name),
        database,
        total: tables.length,
        tables: shown.map((t) => ({
          name: t.name,
          type: t.table_type,
          estimated_rows: t.row_count ?? undefined,
          bytes: t.data_length ?? undefined,
          comment: t.comment || undefined,
        })),
        ...(next < tables.length && { next_offset: next }),
      },
    };
  },
};

// ── Reading rows ────────────────────────────────────────────────────

const OPERATORS: FilterOperator[] = [
  "equals",
  "not_equals",
  "contains",
  "starts_with",
  "gt",
  "lt",
  "is_null",
  "is_not_null",
];

const LIMIT = { type: "integer", description: `Rows to return. Default ${DEFAULT_ROWS}, at most ${MAX_ROWS}` };

const readTable: ToolSpec = {
  name: "read_db_table",
  description:
    "Read rows of a table, with an optional filter and order. Also returns the primary key, which change_db_rows needs. Long values are cut. For joins and totals use query_db.",
  properties: {
    connection_id: CONNECTION_ID,
    database: { ...DATABASE, description: `${DATABASE.description} Leave out for the default one.` },
    table: { type: "string" },
    filter_column: { type: "string" },
    filter_operator: { type: "string", enum: OPERATORS, description: "Default equals" },
    filter_value: { type: "string", description: "Not used by is_null and is_not_null" },
    sort_column: { type: "string" },
    descending: { type: "boolean" },
    limit: LIMIT,
    offset: { type: "integer", description: "Rows to skip" },
  },
  required: ["connection_id", "table"],
  busy: "Reading table rows",
  approval: reads,
  run: async (args, ctx) => {
    const operator: FilterOperator = args.filter_operator ?? "equals";
    const needsValue = operator !== "is_null" && operator !== "is_not_null";
    if (!args.filter_column && (args.filter_operator || args.filter_value)) {
      throw new Error("A filter needs filter_column.");
    }
    if (args.filter_column && needsValue && typeof args.filter_value !== "string") {
      throw new Error(`The filter ${operator} needs filter_value.`);
    }
    const conn = await approvedConnection(args);
    await connect(conn, ctx);
    const { database } = await resolveDatabase(conn, args.database, ctx.signal);
    const offset = startAt(args.offset);
    const limit = bounded(args.limit, DEFAULT_ROWS, MAX_ROWS);
    const { columns } = await abortable(
      ctx.signal,
      fetchTableStructure(conn.id, database, args.table),
    );
    const { rows, total } = await readRows(
      {
        poolId: conn.id,
        engine: conn.engine,
        database,
        from: tableName(conn, database, args.table),
        columns,
      },
      {
        filter: args.filter_column
          ? { column: args.filter_column, operator, value: needsValue ? args.filter_value : "" }
          : null,
        sort: args.sort_column
          ? { column: args.sort_column, descending: args.descending === true }
          : null,
        limit,
        offset,
      },
      ctx.signal,
    );
    const fitted = fitRows(
      columns.map((c) => c.name),
      rows,
      (n) => `Continue with offset ${offset + n}.`,
    );
    const next = offset + fitted.rows.length;
    // The total is missing when counting took too long
    const more = total === null ? rows.length === limit : next < total;
    return {
      data: {
        database,
        table: args.table,
        primary_key: columns.filter((c) => c.is_primary_key).map((c) => c.name),
        total: total ?? "unknown, counting took too long",
        ...fitted,
        ...(more && { next_offset: next }),
      },
    };
  },
};

/** What one statement returned, for the model. */
function describeResult(result: StatementResult, maxRows: number, space?: number) {
  if (!result.columns) return { rows_affected: result.rows_affected ?? 0 };
  const fitted = fitRows(
    result.columns.map((c) => c.name),
    result.rows,
    () => "Select fewer columns or use LIMIT and OFFSET.",
    space,
  );
  if (result.truncated) {
    fitted.notes.push(
      `The result has more than ${maxRows} rows. Use LIMIT and OFFSET in the SQL for the rest, or COUNT for the total.`,
    );
  }
  return { ...fitted, returned_rows: fitted.rows.length };
}

const queryDatabase: ToolSpec = {
  name: "query_db",
  description:
    "Run one SQL query that only reads, such as SELECT, WITH, SHOW, or EXPLAIN. The database refuses every write here; use run_db_sql for those. Use LIMIT for large tables.",
  properties: {
    connection_id: CONNECTION_ID,
    database: { ...DATABASE, description: `${DATABASE.description} Leave out for the default one.` },
    sql: { type: "string", description: "One statement in the SQL of the engine" },
    limit: LIMIT,
  },
  required: ["connection_id", "sql"],
  busy: "Running a query",
  approval: async (args) => {
    const { sql, limit } = args;
    const conn = await askingConnection(args);
    readOnlyScript(sql, conn.engine, bounded(limit, DEFAULT_ROWS, MAX_ROWS));
    return readApproval(conn);
  },
  run: async (args, ctx) => {
    const { database: wanted, sql, limit } = args;
    const conn = await approvedConnection(args);
    const maxRows = bounded(limit, DEFAULT_ROWS, MAX_ROWS);
    const script = readOnlyScript(sql, conn.engine, maxRows);
    await connect(conn, ctx);
    const { database } = await resolveDatabase(conn, wanted, ctx.signal);
    const result = await runReadOnly(
      { poolId: conn.id, database },
      script,
      maxRows,
      ctx.signal,
      (r) => logResult(conn.id, database, sql, r),
    );
    return {
      data: {
        database,
        ...(result.columns
          ? describeResult(result, maxRows)
          : { columns: [], rows: [], returned_rows: 0 }),
        duration_ms: result.duration_ms,
      },
    };
  },
};

// ── Running any SQL ─────────────────────────────────────────────────

const runSql: ToolSpec = {
  name: "run_db_sql",
  description:
    "Run any SQL or script, such as INSERT, UPDATE, ALTER, CALL, or a transaction. The user has to agree every time. Statements run in order on one connection and stop at the first error; use BEGIN and COMMIT to keep all or none. Prefer change_db_rows and change_db_table when they can do it.",
  properties: {
    connection_id: CONNECTION_ID,
    database: DATABASE,
    sql: { type: "string", description: "One or more statements, separated by semicolons" },
    limit: { ...LIMIT, description: `${LIMIT.description} per statement` },
  },
  required: ["connection_id", "database", "sql"],
  busy: "Running SQL",
  approval: async (args) => {
    const { database, sql } = args;
    const conn = await askingConnection(args);
    const statements = splitStatements(sql, conn.engine);
    if (statements.length === 0) throw new Error("There is no SQL to run.");
    const destructive = statements.some(isDestructive);
    return writeApproval(conn, database, {
      title: `Run SQL on "${conn.name}"?`,
      effect: destructive
        ? "This deletes or changes data and can't be undone."
        : "Changes it makes can't be undone from here.",
      code: sql,
      confirmLabel: "Run SQL",
      destructive,
    });
  },
  run: async (args, ctx) => {
    const { database: wanted, sql, limit } = args;
    const conn = await approvedConnection(args);
    const statements = splitStatements(sql, conn.engine);
    const maxRows = bounded(limit, DEFAULT_ROWS, MAX_ROWS);
    await connect(conn, ctx);
    const { database } = await resolveDatabase(conn, wanted, ctx.signal);
    let script;
    try {
      script = await collectScript(
        { poolId: conn.id, database, statements, maxRows },
        ctx.signal,
        (result) => logResult(conn.id, database, statements[result.index], result),
      );
    } finally {
      // Also after an error or a stop: earlier statements may have changed something
      refreshAfterScript(conn.id, database, statements);
    }
    const { results, error } = script;
    const failed = results.find((r) => r.error !== null || r.cancelled);
    const failure = !failed
      ? null
      : failed.cancelled
        ? `Statement ${failed.index + 1} of ${statements.length} was stopped, because the connection was closed.`
        : `Statement ${failed.index + 1} of ${statements.length} failed: ${failed.error}`;
    const succeeded = results.filter((r) => r !== failed);
    const count = new Set(succeeded.map((r) => r.index)).size;
    if (error !== null) throw new Error([failure, error].filter(Boolean).join(" "));
    if (failure && count === 0) throw new Error(failure);
    if (count === 0) throw new Error("The SQL returned no result.");
    const outcome = failed?.cancelled
      ? "The statements before it ran. Those in a transaction that was still open were undone."
      : "The statements before it ran and were kept.";

    let space = ROW_SPACE;
    const described = succeeded.map((result) => {
      const data = describeResult(result, maxRows, Math.max(500, space));
      space -= JSON.stringify(data).length;
      return { statement: result.index + 1, ...data };
    });
    return {
      data: {
        database,
        statements: statements.length,
        succeeded: count,
        ...(failure && { error: `${failure} ${outcome}` }),
        results: described,
      },
      change: {
        summary: failure
          ? `Ran ${count} of ${statements.length} SQL statements on "${conn.name}", then one ${failed?.cancelled ? "was stopped" : "failed"}`
          : `Ran ${statements.length === 1 ? "SQL" : `${statements.length} SQL statements`} on "${conn.name}"`,
        item: connectionItem(conn),
      },
    };
  },
};

// ── Changing rows ───────────────────────────────────────────────────

const MAX_CHANGES = 100;

function toValues(value: unknown, what: string): ColumnValue[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${what} must be an object with column names and values.`);
  }
  return Object.entries(value).map(([column, v]) => {
    if (typeof v === "string" && CUT_VALUE.test(v)) {
      throw new Error(`The value of "${column}" was cut when it was read. Read all of it first.`);
    }
    // JSON columns take their value as text
    return { column, value: typeof v === "object" && v !== null ? JSON.stringify(v) : v };
  });
}

function toChanges({ inserts = [], updates = [], deletes = [] }: ToolArgs): TableChanges {
  const changes: TableChanges = {
    inserts: (inserts ?? []).map((row: unknown, i: number) => toValues(row, `inserts[${i}]`)),
    updates: (updates ?? []).map((u: ToolArgs | null, i: number) => ({
      key: toValues(u?.key, `updates[${i}].key`),
      set: toValues(u?.set, `updates[${i}].set`),
    })),
    deletes: (deletes ?? []).map((key: unknown, i: number) => toValues(key, `deletes[${i}]`)),
  };
  if (changes.updates.some((u) => u.set.length === 0)) {
    throw new Error("Every update needs at least one column in set.");
  }
  if ([...changes.updates.map((u) => u.key), ...changes.deletes].some((key) => key.length === 0)) {
    throw new Error("Every update and delete needs the primary key of the row.");
  }
  const count = changes.inserts.length + changes.updates.length + changes.deletes.length;
  if (count === 0) throw new Error("Pass inserts, updates, or deletes.");
  if (count > MAX_CHANGES) {
    throw new Error(`Change at most ${MAX_CHANGES} rows at a time, or use import_db_data.`);
  }
  return changes;
}

const tableName = (conn: DbConnectionRow, database: string, table: string) =>
  [...(conn.engine === "sqlite" ? [] : [database]), table]
    .map((name) => quoteIdentifier(name, engineOf(conn)))
    .join(".");

function changesToSql(conn: DbConnectionRow, target: string, changes: TableChanges): string {
  const sql = (kind: "insert" | "update" | "delete", values: ColumnValue[], key: ColumnValue[]) =>
    rowToSql(kind, {
      table: target,
      columns: values.map((v) => ({ name: v.column, type_name: "" })),
      row: values.map((v) => v.value),
      key,
      engine: engineOf(conn),
    });
  const mysql = conn.engine === "mysql" || conn.engine === "mariadb";
  const noValues = mysql ? "() VALUES ()" : "DEFAULT VALUES";
  return [
    ...changes.deletes.map((key) => sql("delete", [], key)),
    ...changes.updates.map((u) => sql("update", u.set, u.key)),
    ...changes.inserts.map((row) =>
      row.length > 0 ? sql("insert", row, []) : `INSERT INTO ${target} ${noValues};`,
    ),
  ].join("\n");
}

const countRows = (count: number) => `${count} ${count === 1 ? "row" : "rows"}`;

const changeRows: ToolSpec = {
  name: "change_db_rows",
  description:
    "Insert, update, and delete rows of one table together: all of it is applied, or nothing. Rows are found by their full primary key, so read them with read_db_table first. The user has to agree every time.",
  properties: {
    connection_id: CONNECTION_ID,
    database: DATABASE,
    table: { type: "string" },
    inserts: {
      type: "array",
      items: { type: "object" },
      description: "New rows as {column: value}. Columns that you leave out get their default.",
    },
    updates: {
      type: "array",
      items: {
        type: "object",
        properties: {
          key: { type: "object", description: "Every primary key column with its current value" },
          set: { type: "object", description: "Only the columns that change" },
        },
        required: ["key", "set"],
      },
    },
    deletes: {
      type: "array",
      items: { type: "object" },
      description: "The rows to delete as {primary key column: value}",
    },
  },
  required: ["connection_id", "database", "table"],
  busy: "Changing table rows",
  approval: async (args) => {
    const conn = await askingConnection(args);
    const changes = toChanges(args);
    const parts = [
      changes.inserts.length > 0 && `insert ${countRows(changes.inserts.length)}`,
      changes.updates.length > 0 && `update ${countRows(changes.updates.length)}`,
      changes.deletes.length > 0 && `delete ${countRows(changes.deletes.length)}`,
    ].filter(Boolean);
    return writeApproval(conn, args.database, {
      title: `Change rows of "${args.table}"?`,
      effect: `This will ${parts.join(", ")}. It can't be undone from here.`,
      code: changesToSql(conn, tableName(conn, args.database, args.table), changes),
      confirmLabel: "Change rows",
      destructive: changes.updates.length > 0 || changes.deletes.length > 0,
    });
  },
  run: async (args, ctx) => {
    const conn = await approvedConnection(args);
    const changes = toChanges(args);
    await connect(conn, ctx);
    const { database } = await resolveDatabase(conn, args.database, ctx.signal);
    const { table } = args;

    const structure = await abortable(
      ctx.signal,
      fetchTableStructure(conn.id, database, table),
    );
    const primaryKey = structure.columns.filter((c) => c.is_primary_key).map((c) => c.name);
    for (const key of [...changes.updates.map((u) => u.key), ...changes.deletes]) {
      if (primaryKey.length === 0) {
        throw new Error(
          `"${table}" has no primary key, so single rows can't be told apart. Use run_db_sql.`,
        );
      }
      const given = key.map((k) => k.column);
      if (given.length !== primaryKey.length || !primaryKey.every((c) => given.includes(c))) {
        throw new Error(
          `The key must have exactly the primary key columns: ${primaryKey.join(", ")}. Nothing was changed.`,
        );
      }
    }

    ctx.signal.throwIfAborted();
    const work = applyTableChanges({ poolId: conn.id, database, table, changes }).then(
      (result) => {
        notifyTableChanged({ poolId: conn.id, database, table });
        return result;
      },
      (err) => {
        const { message, kind, index } = err ?? {};
        if (typeof message !== "string") throw err;
        throw new Error(kind ? `${kind}s[${index}] failed: ${message}` : message);
      },
    );
    const { rows_affected } = await abortable(ctx.signal, work);
    const done = [
      changes.inserts.length > 0 && `inserted ${countRows(changes.inserts.length)}`,
      changes.updates.length > 0 && `updated ${countRows(changes.updates.length)}`,
      changes.deletes.length > 0 && `deleted ${countRows(changes.deletes.length)}`,
    ]
      .filter(Boolean)
      .join(", ");
    return {
      data: { rows_affected },
      change: {
        summary: `${done[0].toUpperCase()}${done.slice(1)} in "${table}" on "${conn.name}"`,
        item: connectionItem(conn),
      },
    };
  },
};

// ── Changing tables ─────────────────────────────────────────────────

const KEY_ACTIONS = ["NO ACTION", "RESTRICT", "CASCADE", "SET NULL", "SET DEFAULT"];

function text(value: unknown, what: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${what} is missing.`);
  return value.trim();
}

const toColumn = (c: ToolArgs, i: number): ColumnDef => ({
  name: text(c?.name, `columns[${i}].name`),
  dataType: text(c?.type, `columns[${i}].type`),
  nullable: c.nullable !== false && c.primary_key !== true,
  isPrimaryKey: c.primary_key === true,
  defaultValue: c.default === undefined || c.default === null ? null : String(c.default),
  extra: c.extra ?? null,
});

function toIndex(x: ToolArgs, i: number): IndexDef {
  const type = x?.type ?? "INDEX";
  if (!["INDEX", "UNIQUE", "PRIMARY"].includes(type)) {
    throw new Error(`indexes[${i}].type must be INDEX, UNIQUE, or PRIMARY.`);
  }
  if (!Array.isArray(x?.columns) || x.columns.length === 0) {
    throw new Error(`indexes[${i}].columns is missing.`);
  }
  return { name: x.name ?? "", type, columns: x.columns.map(String) };
}

function toForeignKey(f: ToolArgs, i: number): ForeignKeyDef {
  const onDelete = f?.on_delete ?? "NO ACTION";
  const onUpdate = f?.on_update ?? "NO ACTION";
  if (!KEY_ACTIONS.includes(onDelete) || !KEY_ACTIONS.includes(onUpdate)) {
    throw new Error(`on_delete and on_update must be one of: ${KEY_ACTIONS.join(", ")}.`);
  }
  return {
    name: f.name ?? "",
    column: text(f.column, `foreign_keys[${i}].column`),
    refTable: text(f.ref_table, `foreign_keys[${i}].ref_table`),
    refColumn: text(f.ref_column, `foreign_keys[${i}].ref_column`),
    onDelete,
    onUpdate,
  };
}

/** The statements that create or alter a table. */
function toDdl(conn: DbConnectionRow, args: ToolArgs): { statements: string[]; drops: boolean } {
  const engine = engineOf(conn);
  const table = text(args.table, "table");
  const columns: ColumnDef[] = (args.columns ?? []).map(toColumn);
  const indexes: IndexDef[] = (args.indexes ?? []).map(toIndex);
  const foreignKeys: ForeignKeyDef[] = (args.foreign_keys ?? []).map(toForeignKey);
  const dropColumns: string[] = args.drop_columns ?? [];
  const dropIndexes: string[] = args.drop_indexes ?? [];
  const dropForeignKeys: string[] = args.drop_foreign_keys ?? [];
  const drops = dropColumns.length + dropIndexes.length + dropForeignKeys.length > 0;

  if (args.action === "create") {
    if (columns.length === 0) throw new Error("A new table needs columns.");
    if (drops) throw new Error("drop_columns and the like only work with action alter.");
    if (indexes.some((i) => i.type === "PRIMARY")) {
      throw new Error("Set primary_key on the columns of a new table instead of a PRIMARY index.");
    }
    return {
      statements: generateCreateTable(table, columns, indexes, foreignKeys, engine),
      drops,
    };
  }
  if (engine === "sqlite") {
    if (foreignKeys.length + dropForeignKeys.length > 0) {
      throw new Error("SQLite sets foreign keys only when a table is created.");
    }
    if (columns.some((c) => c.isPrimaryKey) || indexes.some((i) => i.type === "PRIMARY")) {
      throw new Error("SQLite sets the primary key only when a table is created.");
    }
  }
  const statements = [
    // What uses a column goes before it, and comes after it
    ...dropForeignKeys.map((name) => generateDropForeignKey(table, name, engine)),
    ...dropIndexes.map((name) => generateDropIndex(table, name, engine)),
    ...dropColumns.map((name) => generateDropColumn(table, name, engine)),
    ...columns.map((c) => generateAddColumn(table, c, engine)),
    ...indexes.map((i) => generateAddIndex(table, i, engine)),
    ...foreignKeys.map((f) => generateAddForeignKey(table, f, engine)),
  ];
  if (statements.length === 0) throw new Error("There is nothing to change in this table.");
  return { statements, drops };
}

const NAMES = { type: "array", items: { type: "string" } };

const changeTable: ToolSpec = {
  name: "change_db_table",
  description:
    "Create a table, add or drop its columns, indexes, and foreign keys (alter), delete all its rows (truncate), or delete the table or view (drop). To rename something or change the type of a column use run_db_sql. The user has to agree every time.",
  properties: {
    connection_id: CONNECTION_ID,
    database: DATABASE,
    table: { type: "string" },
    action: { type: "string", enum: ["create", "alter", "truncate", "drop"] },
    columns: {
      type: "array",
      description: "Columns to create or add",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          type: { type: "string", description: "Such as VARCHAR(255)" },
          nullable: { type: "boolean", description: "Default true" },
          primary_key: { type: "boolean" },
          default: { type: "string", description: "A SQL value, such as 0 or 'text'" },
          extra: { type: "string", description: "Such as AUTO_INCREMENT" },
        },
        required: ["name", "type"],
      },
    },
    indexes: {
      type: "array",
      description: "Indexes to add",
      items: {
        type: "object",
        properties: {
          name: { type: "string", description: "Leave out for a default name" },
          type: { type: "string", enum: ["INDEX", "UNIQUE", "PRIMARY"] },
          columns: NAMES,
        },
        required: ["columns"],
      },
    },
    foreign_keys: {
      type: "array",
      description: "Foreign keys to add",
      items: {
        type: "object",
        properties: {
          name: { type: "string", description: "Leave out for a default name" },
          column: { type: "string" },
          ref_table: { type: "string" },
          ref_column: { type: "string" },
          on_delete: { type: "string", enum: KEY_ACTIONS },
          on_update: { type: "string", enum: KEY_ACTIONS },
        },
        required: ["column", "ref_table", "ref_column"],
      },
    },
    drop_columns: { ...NAMES, description: "Only with alter" },
    drop_indexes: { ...NAMES, description: "Only with alter" },
    drop_foreign_keys: { ...NAMES, description: "Only with alter" },
  },
  required: ["connection_id", "database", "table", "action"],
  busy: "Changing the table structure",
  approval: async (args) => {
    const conn = await askingConnection(args);
    const { action, database, table } = args;
    if (action === "create" || action === "alter") {
      const { statements, drops } = toDdl(conn, args);
      return writeApproval(conn, database, {
        title: action === "create" ? `Create table "${table}"?` : `Change table "${table}"?`,
        effect: drops ? "What is dropped can't be restored." : undefined,
        code: joinStatements(statements),
        confirmLabel: action === "create" ? "Create table" : "Change table",
        destructive: drops,
      });
    }
    const rows = knownRowCount(conn.id, database, table);
    const about = rows === null ? "All its rows" : `About ${rows.toLocaleString()} rows`;
    const name = tableName(conn, database, table);
    if (action === "truncate") {
      return writeApproval(conn, database, {
        title: `Delete all rows in "${table}"?`,
        effect: `${about} are deleted. The empty table stays. This can't be undone.`,
        code: `${conn.engine === "sqlite" ? "DELETE FROM" : "TRUNCATE TABLE"} ${name};`,
        confirmLabel: "Delete all rows",
        destructive: true,
      });
    }
    return writeApproval(conn, database, {
      title: `Drop table "${table}"?`,
      effect: `${about} are deleted with it, and its open tabs close. If it is a view, only the view is dropped. This can't be undone.`,
      code: `DROP TABLE ${name};`,
      confirmLabel: "Drop table",
      destructive: true,
    });
  },
  run: async (args, ctx) => {
    const conn = await approvedConnection(args);
    const { action, table } = args;
    const ddl = action === "create" || action === "alter" ? toDdl(conn, args) : null;
    await connect(conn, ctx);
    const { database } = await resolveDatabase(conn, args.database, ctx.signal);
    ctx.signal.throwIfAborted();
    const target = { poolId: conn.id, database, table };

    const work = async () => {
      if (ddl) {
        const { statements } = ddl;
        const result = await executeDdl({ poolId: conn.id, database, statements });
        if (result.executed > 0 && action === "alter") notifyTableChanged(target);
        if (result.error === null) return;
        const kept =
          result.executed > 0
            ? ` The ${result.executed} before it ran and were kept.`
            : " Nothing was changed.";
        throw new Error(
          `Statement ${result.executed + 1} of ${statements.length} failed: ${result.error}${kept}`,
        );
      }
      await (action === "drop" ? removeTable(target) : emptyTable(target));
    };
    await abortable(
      ctx.signal,
      work().finally(() => void refreshTables(conn.id, database)),
    );
    const summary = {
      create: `Created table "${table}"`,
      alter: `Changed the structure of table "${table}"`,
      truncate: `Deleted all rows in table "${table}"`,
      drop: `Dropped "${table}"`,
    }[action as "create" | "alter" | "truncate" | "drop"];
    return {
      data: { success: true, database, table },
      change: { summary: `${summary} on "${conn.name}"`, item: connectionItem(conn) },
    };
  },
};

// ── Export and import ───────────────────────────────────────────────

const exportData: ToolSpec = {
  name: "export_db_data",
  description:
    "Export all rows of a table or query to a CSV or JSON file on this computer, or tables to an SQL file. Pass exactly one of table and query for csv and json.",
  properties: {
    connection_id: CONNECTION_ID,
    database: DATABASE,
    format: { type: "string", enum: ["csv", "json", "sql"] },
    path: { type: "string", description: "Full path of the file. It is replaced when it exists." },
    table: { type: "string", description: "For csv and json" },
    query: { type: "string", description: "One SELECT, for csv and json" },
    tables: { ...NAMES, description: "For sql. Leave out for every table and view." },
    with_data: { type: "boolean", description: "For sql: also the rows. Default true" },
    compress: { type: "boolean", description: "For sql: write a .gz file" },
  },
  required: ["connection_id", "database", "format", "path"],
  busy: "Exporting data",
  approval: async (args) => {
    const conn = await askingConnection(args);
    checkExport(conn, args);
    const path = await localPath(args.path);
    // Null when Badami may not look there
    const found = await exists(path).catch(() => null);
    const replaces = found !== false;
    const what = args.query
      ? "the result of a query"
      : (args.table ?? (args.tables?.length ? args.tables.join(", ") : "all tables"));
    return writeApproval(conn, args.database, {
      title: `Export ${what} to a file?`,
      effect: `File: ${path}${found ? "\nThis file exists and is replaced." : replaces ? "\nIf this file exists, it is replaced." : ""}`,
      code: args.query,
      confirmLabel: found ? "Export and replace" : "Export",
      destructive: replaces,
    });
  },
  run: async (args, ctx) => {
    const conn = await approvedConnection(args);
    checkExport(conn, args);
    const outputPath = await localPath(args.path);
    await connect(conn, ctx);
    const { database } = await resolveDatabase(conn, args.database, ctx.signal);
    const target = { poolId: conn.id, database, outputPath };
    const tables: string[] =
      args.format !== "sql" || args.tables?.length
        ? (args.tables ?? [])
        : (await abortable(ctx.signal, fetchTables(conn.id, database))).map((t) => t.name);
    if (args.format === "sql" && tables.length === 0) throw new Error("There are no tables to export.");
    const result = await cancellable(ctx.signal, (operationId) =>
      args.format === "sql"
        ? exportSql({
            ...target,
            tables,
            withData: args.with_data !== false,
            compress: args.compress === true,
            operationId,
          })
        : exportRows({
            ...target,
            source: args.query
              ? { type: "query", sql: args.query }
              : { type: "table", table: args.table },
            format: args.format,
            operationId,
          }),
    );
    if (result.cancelled) throw new Error("The export was cancelled. No file was written.");
    return {
      data: { file: result.file_path, rows: result.rows_exported },
      change: {
        summary: `Exported ${countRows(result.rows_exported)} from "${conn.name}" to ${result.file_path}`,
        item: connectionItem(conn),
      },
    };
  },
};

function checkExport(conn: DbConnectionRow, { format, table, query, tables }: ToolArgs) {
  if (format === "sql") {
    if (table || query) throw new Error("An SQL export takes tables, not table or query.");
    return;
  }
  if (tables || !table === !query) throw new Error("Pass exactly one of table and query.");
  if (!query) return;
  const statements = splitStatements(query, conn.engine);
  if (statements.length !== 1 || !isReadStatement(statements[0])) {
    throw new Error("Only a single SELECT can be exported.");
  }
}

const importData: ToolSpec = {
  name: "import_db_data",
  description:
    "Import a CSV file from this computer into an existing table, or run an SQL file. CSV columns go to the table columns with the same name unless you pass columns.",
  properties: {
    connection_id: CONNECTION_ID,
    database: DATABASE,
    format: { type: "string", enum: ["csv", "sql"] },
    path: { type: "string", description: "Full path of the file" },
    table: { type: "string", description: "For csv: the table to import into" },
    columns: {
      type: "object",
      description: "For csv: {CSV header: table column}. Headers that you leave out are skipped.",
    },
    delimiter: { type: "string", description: "For csv: one character. Default comma" },
    skip_errors: {
      type: "boolean",
      description:
        "Skip rows or statements that fail. By default the import stops at the first one, and a CSV import is undone.",
    },
  },
  required: ["connection_id", "database", "format", "path"],
  busy: "Importing data",
  approval: async (args) => {
    const conn = await askingConnection(args);
    const path = await localPath(args.path);
    if (args.format === "csv") {
      const table = text(args.table, "table");
      const preview = await reviewFile(args, path, () =>
        previewCsv({ filePath: path, delimiter: args.delimiter ?? ",", maxRows: 1 }),
      );
      return writeApproval(conn, args.database, {
        title: `Import into "${table}"?`,
        effect: [
          `File: ${path}`,
          `${countRows(preview.total_rows)} with the columns ${preview.headers.join(", ")}`,
          args.columns
            ? `Columns: ${Object.entries(args.columns)
                .map(([header, column]) => `${header} → ${column}`)
                .join(", ")}`
            : "Columns go to the table columns with the same name.",
          args.skip_errors
            ? "Rows that fail are skipped."
            : "The first row that fails undoes the import.",
        ].join("\n"),
        confirmLabel: "Import",
      });
    }
    // The user has to see what the file drops, and only an open connection can tell
    if (!useDbStore.getState().activePoolIds.has(conn.id)) {
      throw new Error(
        "Connect first with set_db_connection_state, so the file can be checked before the user agrees.",
      );
    }
    const { statements, destroys } = await reviewFile(args, path, () =>
      previewSql({ poolId: conn.id, filePath: path }),
    );
    return writeApproval(conn, args.database, {
      title: `Run an SQL file on "${conn.name}"?`,
      effect: [
        `File: ${path}`,
        `${statements.toLocaleString()} statements will run.`,
        destroys.length > 0 &&
          `The file deletes these tables or their rows first: ${destroys.join(", ")}.`,
        args.skip_errors
          ? "Statements that fail are skipped."
          : "It stops at the first statement that fails.",
      ]
        .filter(Boolean)
        .join("\n"),
      confirmLabel: "Import",
      destructive: destroys.length > 0,
    });
  },
  run: async (args, ctx) => {
    const conn = await approvedConnection(args);
    try {
      const filePath = await localPath(args.path);
      const csv = args.format === "csv";
      await connect(conn, ctx);
      const { database } = await resolveDatabase(conn, args.database, ctx.signal);
      const target = { poolId: conn.id, database };
      const mapping = csv ? await csvMapping(conn, database, filePath, args, ctx.signal) : null;

      await checkReviewed<unknown>(args, () =>
        csv
          ? previewCsv({ filePath, delimiter: args.delimiter ?? ",", maxRows: 1 })
          : previewSql({ poolId: conn.id, filePath }),
      );
      const result = await cancellable(ctx.signal, async (operationId) => {
        try {
          return mapping
            ? await importCsv({
                ...target,
                table: args.table,
                filePath,
                columnMapping: mapping.columns,
                skipHeader: true,
                delimiter: args.delimiter ?? ",",
                onError: args.skip_errors ? "skip" : "stop",
                operationId,
              })
            : await importSql({
                ...target,
                filePath,
                stopOnError: !args.skip_errors,
                operationId,
              });
        } finally {
          // Also after an error: part of the import may have reached the database
          notifyTableChanged({ ...target, table: csv ? args.table : null });
          void refreshTables(conn.id, database);
        }
      });
      return importOutcome(conn, result, args, mapping?.skipped ?? []);
    } finally {
      finishReview(args);
    }
  },
};

/** Which CSV column goes where, checked against the file and the table. */
async function csvMapping(
  conn: DbConnectionRow,
  database: string,
  filePath: string,
  { table, columns, delimiter }: ToolArgs,
  signal: AbortSignal,
): Promise<{ columns: Record<string, string>; skipped: string[] }> {
  const [{ headers }, structure] = await abortable(
    signal,
    Promise.all([
      previewCsv({ filePath, delimiter: delimiter ?? ",", maxRows: 1 }),
      fetchTableStructure(conn.id, database, table),
    ]),
  );
  const names = structure.columns.map((c) => c.name);
  const mapping: Record<string, string> = columns ?? matchColumns(headers, structure.columns);
  const mapped = Object.values(mapping);
  const wrongHeader = Object.keys(mapping).find((header) => !headers.includes(header));
  const wrongColumn = mapped.find((column) => !names.includes(column));
  const twice = mapped.find((column, i) => mapped.indexOf(column) !== i);
  const problem =
    wrongHeader !== undefined
      ? `The file has no column "${wrongHeader}".`
      : wrongColumn !== undefined
        ? `The table has no column "${wrongColumn}".`
        : twice !== undefined
          ? `Two CSV columns go into "${twice}".`
          : mapped.length === 0
            ? "No CSV column has the name of a table column."
            : null;
  if (problem) {
    throw new Error(
      `${problem} CSV columns: ${headers.join(", ")}. Table columns: ${names.join(", ")}.`,
    );
  }
  return { columns: mapping, skipped: headers.filter((header) => !(header in mapping)) };
}

function importOutcome(
  conn: DbConnectionRow,
  result: ImportResult,
  { format, table, skip_errors }: ToolArgs,
  skippedColumns: string[],
) {
  const csv = format === "csv";
  const unit = (count: number) => (csv ? countRows(count) : `${count} statements`);
  const errors = result.errors.slice(0, 10);
  if (result.rolled_back || result.rows_imported === 0) {
    const reason = errors.join(" ") || (result.cancelled ? "It was cancelled." : "The file is empty.");
    throw new Error(`Nothing was imported. ${reason}`);
  }
  const stopped = result.cancelled || (result.rows_failed > 0 && !skip_errors);
  return {
    data: {
      imported: result.rows_imported,
      failed: result.rows_failed,
      ...(errors.length > 0 && { first_errors: errors }),
      ...(stopped && { warning: "The import stopped before the end. What ran before was kept." }),
      ...(skippedColumns.length > 0 && { skipped_columns: skippedColumns }),
    },
    change: {
      summary: `Imported ${unit(result.rows_imported)} into ${csv ? `"${table}" on ` : ""}"${conn.name}"${result.rows_failed > 0 ? `, ${result.rows_failed} failed` : ""}`,
      item: connectionItem(conn),
    },
  };
}

export const databaseTools: ToolModule = {
  name: "database",
  description:
    "The Database page: saved connections to MySQL, MariaDB, PostgreSQL, and SQLite. Load it to add, test, or delete a connection, look at tables, read or change rows, run SQL, manage saved queries and history, or import and export data.",
  tools: [
    ...connectionTools,
    getSchema,
    readTable,
    queryDatabase,
    runSql,
    changeRows,
    changeTable,
    ...savedQueryTools,
    exportData,
    importData,
  ],
};

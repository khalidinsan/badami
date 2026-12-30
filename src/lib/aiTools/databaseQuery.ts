import { v4 as uuidv4 } from "uuid";
import type { ColumnInfo } from "@/hooks/useDbSchema";
import {
  cancelOperation,
  runScript,
  type DbValue,
  type FilterOperator,
  type StatementResult,
} from "@/lib/dbApi";
import { quoteIdentifier } from "@/lib/ddlGenerator";
import { errorText } from "@/lib/errors";
import { splitStatements } from "@/lib/sqlDialect";
import type { DbEngine } from "@/stores/dbStore";

// ── Stopping ────────────────────────────────────────────────────────

/** Stop waiting for `work` when the reply is stopped. */
export function abortable<T>(
  signal: AbortSignal,
  work: Promise<T>,
  onAbort?: () => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      onAbort?.();
      reject(signal.reason);
    };
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

/** Run an operation that is stopped in the database too when the reply is stopped. */
export function cancellable<T>(
  signal: AbortSignal,
  start: (operationId: string) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const operationId = uuidv4();
  return abortable(signal, start(operationId), () => {
    cancelOperation(operationId).catch(console.error);
  });
}

// ── Reading without the chance to write ─────────────────────────────

const READS_IN_MYSQL = /^[\s(]*(?:select|with|show|explain|describe|desc|values|table)\b/i;
const LEADING_COMMENTS = /^(?:\s+|--[^\n]*(?:\n|$)|#[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/;

/**
 * Families of functions that a read-only transaction doesn't stop: they act on
 * the server, its files, or another server, or run SQL that is given as text.
 * A comment before the parenthesis counts as a call, so it can't hide one.
 */
const POSTGRES_OUTSIDE = new RegExp(
  `\\b(?:${[
    "dblink",
    "lo_",
    "set_config",
    "setval",
    "nextval",
    "pg_stat_(?:\\w*_)?reset",
    "pg_(?!backend_pid)\\w*backend",
    "pg_(?:reload|rotate|promote|switch|create|drop|copy|start|stop|backup|restore|notify|import|truncate)",
    "pg_(?:logical|replication|wal_replay|xlog_replay|sync|advisory|try_advisory|file|read|ls)_",
    "\\w*query_to_xml",
    "cursor_to_xml",
    "ts_stat",
    "ts_rewrite",
    "crosstab",
    "connectby",
    "http",
    "aws_",
    "lambda",
  ].join("|")})\\w*"?\\s*(?:\\(|/\\*|--)|\\bu&"`,
  "i",
);
const MYSQL_OUTSIDE =
  /\/\*M?!|\b(?:outfile|dumpfile)\b|\b(?:load_file|sys_exec|sys_eval)`?\s*(?:\(|\/\*|--|#)/i;

const hex = (text: string) =>
  Array.from(new TextEncoder().encode(text), (byte) => byte.toString(16).padStart(2, "0")).join("");

interface ReadOnlyScript {
  statements: string[];
  /** The statement with the rows */
  index: number;
}

/** SQL of the assistant as a read-only script. Refuses what the engine can't hold back. */
export function readOnlyScript(sql: string, engine: string, maxRows: number): ReadOnlyScript {
  const statements = splitStatements(sql, engine);
  if (statements.length !== 1) {
    throw new Error("query_db runs exactly one statement. Use run_db_sql for a script.");
  }
  const [statement] = statements;
  // In MySQL the transaction stops changes to tables, but not commands such as
  // KILL or SET GLOBAL, files on the server, or CALL, which can commit.
  const refused =
    engine === "postgresql"
      ? POSTGRES_OUTSIDE.test(statement)
      : engine !== "sqlite" &&
        (!READS_IN_MYSQL.test(statement.replace(LEADING_COMMENTS, "")) ||
          MYSQL_OUTSIDE.test(statement));
  if (refused) {
    throw new Error("This SQL can do more than read. Use run_db_sql, which asks the user first.");
  }
  return wrapReadOnly(statement, engine, maxRows);
}

/**
 * A script in which the engine itself refuses every write and every second
 * statement. The SQL is handed over as data, so nothing in it can end the
 * transaction and go on.
 */
function wrapReadOnly(statement: string, engine: string, maxRows: number): ReadOnlyScript {
  if (engine === "sqlite") {
    // The driver compiles only the first statement of a text
    return {
      statements: ["PRAGMA query_only = ON", "BEGIN", statement, "ROLLBACK"],
      index: 2,
    };
  }
  if (engine === "postgresql") {
    // A cursor takes a single query. The transaction can't become writable
    // anymore, because set_config already was a query in it.
    return {
      statements: [
        "BEGIN READ ONLY",
        `SELECT set_config('badami.sql', convert_from(decode('${hex(statement)}', 'hex'), 'UTF8'), true)`,
        "DO $$ DECLARE result refcursor := 'badami_result'; BEGIN OPEN result FOR EXECUTE current_setting('badami.sql'); END $$",
        `FETCH ${maxRows + 1} FROM badami_result`,
        "ROLLBACK",
      ],
      index: 3,
    };
  }
  return {
    statements: [
      `SET SESSION sql_select_limit = ${maxRows + 1}`,
      "START TRANSACTION READ ONLY",
      `SET @badami_sql = CONVERT(0x${hex(statement)} USING utf8mb4)`,
      // Refuses more than one statement
      "PREPARE badami_query FROM @badami_sql",
      "EXECUTE badami_query",
      "ROLLBACK",
    ],
    index: 4,
  };
}

// ── Running ─────────────────────────────────────────────────────────

/** Results are sent separately, so the last ones can arrive after the script ended. */
const LATE_RESULTS = 1000;

/**
 * Run statements on one connection and collect the results. `error` is set when
 * the script itself failed. `onResult` also gets what arrives after a stop.
 */
export async function collectScript(
  args: { poolId: string; database: string | null; statements: string[]; maxRows: number },
  signal: AbortSignal,
  onResult: (result: StatementResult) => void,
): Promise<{ results: StatementResult[]; error: string | null }> {
  const results: StatementResult[] = [];
  let ended = () => {};
  const isEnd = (r: StatementResult) =>
    r.error !== null || r.cancelled || r.index === args.statements.length - 1;
  const end = new Promise<void>((resolve) => {
    ended = resolve;
  });

  let error: string | null = null;
  try {
    await cancellable(signal, (operationId) =>
      runScript({ ...args, operationId }, (result) => {
        results.push(result);
        onResult(result);
        if (isEnd(result)) ended();
      }),
    );
  } catch (err) {
    signal.throwIfAborted();
    error = errorText(err);
  }
  await Promise.race([end, new Promise((resolve) => setTimeout(resolve, LATE_RESULTS))]);
  signal.throwIfAborted();
  return { results, error };
}

interface ReadTarget {
  poolId: string;
  engine: string;
  database: string;
}

/** Run a read-only script and return the statement with the rows. */
export async function runReadOnly(
  { poolId, database }: Pick<ReadTarget, "poolId" | "database">,
  { statements, index }: ReadOnlyScript,
  maxRows: number,
  signal: AbortSignal,
  onResult: (result: StatementResult) => void = () => {},
): Promise<StatementResult> {
  const { results, error } = await collectScript(
    { poolId, database, statements, maxRows },
    signal,
    (result) => {
      if (result.index === index || result.error !== null || result.cancelled) onResult(result);
    },
  );
  const failure = results.find((r) => r.error !== null)?.error ?? error;
  if (failure !== null) throw new Error(failure);
  const result = results.find((r) => r.index === index);
  if (!result || result.cancelled) {
    throw new Error("The query was stopped before it returned a result.");
  }
  return result;
}

// ── Reading a table ─────────────────────────────────────────────────

/** Counting every row of a huge table can take minutes */
const COUNT_TIME = 3000;

/** A text literal that is right in every SQL mode of the server. */
function textLiteral(value: string, engine: string): string {
  const quoted = `'${value.replace(/'/g, "''")}'`;
  if (engine === "sqlite" || !value.includes("\\")) return quoted;
  return engine === "postgresql"
    ? `E${quoted.replace(/\\/g, "\\\\")}`
    : `_utf8mb4 x'${hex(value)}'`;
}

export interface RowFilter {
  column: string;
  operator: FilterOperator;
  value: string;
}

/** The same comparisons as the filter bar above a table. */
function filterSql({ column, operator, value }: RowFilter, dataType: string, engine: string) {
  const name = quoteIdentifier(column, engine as DbEngine);
  const mysql = engine !== "postgresql" && engine !== "sqlite";
  const type = (/^\w*/.exec(dataType)?.[0] ?? "").toLowerCase();
  if (operator === "is_null") return `${name} IS NULL`;
  if (operator === "is_not_null") return `${name} IS NOT NULL`;

  const asText = mysql
    ? /char$|text$/.test(type)
      ? name
      : `CAST(${name} AS CHAR)`
    : `CAST(${name} AS TEXT)`;
  if (operator === "contains" || operator === "starts_with") {
    const pattern = `${operator === "contains" ? "%" : ""}${value.replace(/[!%_]/g, "!$&")}%`;
    const like = engine === "postgresql" ? "ILIKE" : "LIKE";
    return `${asText} ${like} ${textLiteral(pattern, engine)} ESCAPE '!'`;
  }

  const binary = mysql ? /blob|binary|geom|point|linestring|polygon/ : /blob/;
  let literal = textLiteral(value, engine);
  if (engine !== "postgresql" && binary.test(type)) {
    if (/^0x(?:[0-9a-f]{2})+$/i.test(value)) literal = `x'${value.slice(2)}'`;
  } else if (mysql && /int|decimal|float|double|^bit$|^year$/.test(type)) {
    // MySQL would compare any other text as 0
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) {
      throw new Error(`"${value}" is not a number, and ${column} is a number column.`);
    }
    literal = value;
  } else if (engine === "sqlite" && !type && /^-?(?:0|[1-9]\d{0,14})(?:\.\d*[1-9])?$/.test(value)) {
    // Without a declared type, text never equals a number
    literal = value;
  }
  const sign = { equals: "=", not_equals: "<>", gt: ">", lt: "<" }[operator];
  // These Postgres types have no equality
  const left = engine === "postgresql" && /^(?:json|xml)$/.test(type) ? asText : name;
  return `${left} ${sign} ${literal}`;
}

/** Rows of a table or view, read in a transaction that can't write. */
export async function readRows(
  target: ReadTarget & { from: string; columns: ColumnInfo[] },
  query: {
    filter: RowFilter | null;
    sort: { column: string; descending: boolean } | null;
    limit: number;
    offset: number;
  },
  signal: AbortSignal,
): Promise<{ rows: DbValue[][]; total: number | null }> {
  const { engine, from, columns } = target;
  const { filter, sort, limit, offset } = query;
  const typeOf = (name: string) => {
    const column = columns.find((c) => c.name === name);
    if (column) return column.data_type;
    throw new Error(
      `There is no column "${name}". The columns are: ${columns.map((c) => c.name).join(", ")}.`,
    );
  };
  const quote = (name: string) => quoteIdentifier(name, engine as DbEngine);
  const where = filter ? ` WHERE ${filterSql(filter, typeOf(filter.column), engine)}` : "";
  if (sort) typeOf(sort.column);
  // The key as last resort keeps rows from moving between pages
  const order = [
    ...(sort ? [`${quote(sort.column)} ${sort.descending ? "DESC" : "ASC"}`] : []),
    ...columns.filter((c) => c.is_primary_key && c.name !== sort?.column).map((c) => quote(c.name)),
  ];
  const read = (sql: string, maxRows: number, stop: AbortSignal) =>
    runReadOnly(target, wrapReadOnly(sql, engine, maxRows), maxRows, stop);

  const { rows } = await read(
    `SELECT ${columns.map((c) => quote(c.name)).join(", ")} FROM ${from}${where}` +
      `${order.length > 0 ? ` ORDER BY ${order.join(", ")}` : ""} LIMIT ${limit} OFFSET ${offset}`,
    limit,
    signal,
  );
  if (rows.length < limit && (rows.length > 0 || offset === 0)) {
    return { rows, total: offset + rows.length };
  }

  const count = new AbortController();
  const stop = () => count.abort(signal.reason);
  const timer = setTimeout(stop, COUNT_TIME);
  signal.addEventListener("abort", stop);
  try {
    const counted = await read(`SELECT COUNT(*) FROM ${from}${where}`, 1, count.signal);
    return { rows, total: Number(counted.rows[0][0]) };
  } catch (err) {
    signal.throwIfAborted();
    if (count.signal.aborted) return { rows, total: null };
    throw err;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}

// ── Results for the model ───────────────────────────────────────────

export const DEFAULT_ROWS = 50;
export const MAX_ROWS = 500;
const MAX_CELL = 500;
/** Characters of rows in one answer */
export const ROW_SPACE = 20_000;

export interface FittedRows {
  columns: string[];
  rows: DbValue[][];
  /** What was shortened or left out, and how to get it */
  notes: string[];
}

/** Rows that fit in an answer. `rest` says how to get the rows that don't. */
export function fitRows(
  columns: string[],
  rows: DbValue[][],
  rest: (shown: number) => string,
  space = ROW_SPACE,
): FittedRows {
  // Even one row of a very wide table has to fit
  const maxCell = Math.max(20, Math.min(MAX_CELL, Math.floor(space / Math.max(1, columns.length))));
  const notes: string[] = [];
  const shown: DbValue[][] = [];
  let used = 0;
  let shortened = 0;
  for (const row of rows) {
    let cut = 0;
    const cells = row.map((value) => {
      if (typeof value !== "string" || value.length <= maxCell) return value;
      cut++;
      return `${value.slice(0, maxCell)}… [${value.length - maxCell} more characters]`;
    });
    used += JSON.stringify(cells).length;
    if (shown.length > 0 && used > space) break;
    shown.push(cells);
    shortened += cut;
  }
  if (shortened > 0) {
    notes.push(
      `${shortened} long values were cut after ${maxCell} characters. Read one with SUBSTR in query_db.`,
    );
  }
  if (shown.length < rows.length) {
    notes.push(`Only ${shown.length} of ${rows.length} loaded rows fit. ${rest(shown.length)}`);
  }
  return { columns, rows: shown, notes };
}

const PASSWORD_IN_SQL =
  /((?:identified\s+(?:with\s+\S+\s+)?(?:by|as)(?:\s+password)?|password(?:\s+for\s+[^=;]+)?)\s*(?:=|:=|\()?\s*)('(?:[^'\\]|\\.|'')*'|"(?:[^"\\]|\\.|"")*"|\$(\w*)\$[\s\S]*?\$\3\$)/gi;

/** SQL from the user's history can set the password of a database user. */
export const hidePasswords = (sql: string) => sql.replace(PASSWORD_IN_SQL, "$1'[hidden]'");

/** The end of a value that `fitRows` cut */
export const CUT_VALUE = /… \[\d+ more characters\]$/;

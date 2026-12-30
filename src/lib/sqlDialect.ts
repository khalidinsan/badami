import {
  MySQL,
  PostgreSQL,
  SQLite,
  StandardSQL,
  type SQLDialect,
} from "@codemirror/lang-sql";
import type { DbEngine } from "@/stores/dbStore";

const ENGINE_DIALECT_MAP: Record<string, SQLDialect> = {
  mysql: MySQL,
  mariadb: MySQL,
  postgresql: PostgreSQL,
  sqlite: SQLite,
};

export function getSqlDialect(engine?: DbEngine | string): SQLDialect {
  return ENGINE_DIALECT_MAP[engine ?? ""] ?? StandardSQL;
}

const WORD = /[\p{L}_][\p{L}\p{N}_$]*/uy;
const DOLLAR_TAG = /\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/uy;
const CREATE_TRIGGER = /^CREATE (?:TEMP |TEMPORARY )?TRIGGER\b/;

function matchAt(pattern: RegExp, sql: string, index: number): string | null {
  pattern.lastIndex = index;
  return pattern.exec(sql)?.[0] ?? null;
}

/** Index after a quoted part that starts at `index`. A doubled closing quote does not end it. */
function skipQuoted(sql: string, index: number, close: string, backslash: boolean): number {
  for (let i = index + 1; i < sql.length; i++) {
    if (backslash && sql[i] === "\\") i++;
    else if (sql[i] === close) {
      if (sql[i + 1] !== close) return i + 1;
      i++;
    }
  }
  return sql.length;
}

function skipBlockComment(sql: string, index: number, nested: boolean): number {
  let depth = 1;
  for (let i = index + 2; i < sql.length; i++) {
    if (sql.startsWith("*/", i)) {
      i++;
      if (--depth === 0) return i + 1;
    } else if (nested && sql.startsWith("/*", i)) {
      i++;
      depth++;
    }
  }
  return sql.length;
}

/**
 * Split a script into statements the way the engine's own client does. Comments
 * stay with the statement they belong to; parts with nothing but comments are
 * left out.
 */
export function splitStatements(sql: string, engine?: DbEngine | string): string[] {
  const mysql = engine === "mysql" || engine === "mariadb";
  const postgres = engine === "postgresql";
  const sqlite = engine === "sqlite";

  const statements: string[] = [];
  let delimiter = ";";
  let start = 0;
  let hasCode = false;
  /** The first words of the statement, to recognise CREATE TRIGGER */
  let opening = "";
  /** The last two tokens: a SQLite trigger ends at `; END ;` */
  let previous = "";
  let last = "";
  let i = 0;

  const begin = (at: number) => {
    start = at;
    hasCode = false;
    opening = previous = last = "";
  };
  const token = (text: string) => {
    hasCode = true;
    previous = last;
    last = text;
  };

  while (i < sql.length) {
    const ch = sql[i];

    if (sql.startsWith(delimiter, i)) {
      if (sqlite && CREATE_TRIGGER.test(opening) && !(previous === ";" && last === "END")) {
        token(";");
        i++;
        continue;
      }
      if (hasCode) statements.push(sql.slice(start, i).trim());
      i += delimiter.length;
      begin(i);
      continue;
    }

    // MySQL needs a space after `--`, so `5--1` is an expression
    const lineComment =
      (sql.startsWith("--", i) && (!mysql || i + 2 >= sql.length || /\s/.test(sql[i + 2]))) ||
      (mysql && ch === "#");
    if (lineComment) {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end + 1;
      continue;
    }

    if (sql.startsWith("/*", i)) {
      // MySQL runs the content of `/*! ... */`
      if (mysql && sql[i + 2] === "!") token("");
      i = skipBlockComment(sql, i, postgres);
      continue;
    }

    if (ch === "'" || ch === '"' || (ch === "`" && !postgres) || (ch === "[" && sqlite)) {
      const escapes =
        (mysql && ch !== "`") ||
        (postgres && ch === "'" && sql[i - 1]?.toUpperCase() === "E" && last === "E");
      token("");
      i = skipQuoted(sql, i, ch === "[" ? "]" : ch, escapes);
      continue;
    }

    if (postgres && ch === "$") {
      const tag = matchAt(DOLLAR_TAG, sql, i);
      if (tag) {
        token("");
        const end = sql.indexOf(tag, i + tag.length);
        i = end === -1 ? sql.length : end + tag.length;
        continue;
      }
    }

    const word = matchAt(WORD, sql, i)?.toUpperCase();
    if (word) {
      if (mysql && !hasCode && word === "DELIMITER") {
        // A command of the MySQL client, not SQL
        const newline = sql.indexOf("\n", i);
        const end = newline === -1 ? sql.length : newline;
        delimiter = sql.slice(i + word.length, end).trim().split(/\s/)[0] || delimiter;
        i = end;
        begin(i);
        continue;
      }
      token(word);
      if (opening.length < 32) opening += `${word} `;
      i += word.length;
      continue;
    }

    if (!/\s/.test(ch)) token(ch);
    i++;
  }

  if (hasCode) statements.push(sql.slice(start).trim());
  return statements;
}

const LEADING_COMMENTS = /^(?:\s+|--[^\n]*(?:\n|$)|#[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/;

/** Whether a statement only reads, so running it a second time changes nothing. */
export function isReadStatement(statement: string): boolean {
  const sql = statement.replace(LEADING_COMMENTS, "");
  if (/^(?:values|table|show|describe|desc)\b/i.test(sql)) return true;
  if (/^explain\b/i.test(sql)) return !/\banaly[sz]e\b/i.test(sql);
  return (
    /^(?:select|with)\b/i.test(sql) && !/\b(?:insert|update|delete|merge|into)\b/i.test(sql)
  );
}

/** Whether a statement can change the list of tables or databases. */
export function changesSchema(statement: string): boolean {
  return /^(?:create|drop|alter|rename)\b/i.test(statement.replace(LEADING_COMMENTS, ""));
}

const STRINGS_AND_COMMENTS =
  /'(?:[^'\\]|\\[\s\S]|'')*'|"(?:[^"\\]|\\[\s\S]|"")*"|`[^`]*`|--[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\//g;

/** Whether a statement drops or empties something, or changes every row of a table. */
export function isDestructive(statement: string): boolean {
  const sql = statement
    // MySQL runs the content of `/*! ... */`
    .replace(/\/\*M?!\d*([\s\S]*?)\*\//g, " $1 ")
    .replace(STRINGS_AND_COMMENTS, " ")
    .trim();
  return (
    /^(?:drop|truncate)\b/i.test(sql) ||
    /^alter\b[\s\S]*\bdrop\b/i.test(sql) ||
    /(?:^|[()]\s*)(?:delete|update)\b(?![\s\S]*\bwhere\b)/i.test(sql)
  );
}

/** The plan of every statement, without running any of them. */
export function explainStatements(statements: string[], engine?: DbEngine | string): string[] {
  const prefix = engine === "sqlite" ? "EXPLAIN QUERY PLAN" : "EXPLAIN";
  return statements.map((statement) => {
    const sql = statement.replace(LEADING_COMMENTS, "");
    return /^(?:explain|describe|desc)\b/i.test(sql) ? sql : `${prefix} ${sql}`;
  });
}

/** `rows` as INSERT statements for the engine. */
export function toInsertStatements(
  engine: DbEngine | string | undefined,
  table: string,
  columns: string[],
  rows: (string | number | boolean | null)[][],
): string {
  const mysql = engine === "mysql" || engine === "mariadb";
  const quote = mysql ? "`" : '"';
  const name = (text: string) => quote + text.split(quote).join(quote + quote) + quote;
  const value = (v: string | number | boolean | null) => {
    if (v === null) return "NULL";
    if (typeof v === "number") return String(v);
    if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
    return `'${(mysql ? v.replace(/\\/g, "\\\\") : v).replace(/'/g, "''")}'`;
  };
  const head = `INSERT INTO ${name(table)} (${columns.map(name).join(", ")}) VALUES`;
  return rows.map((row) => `${head} (${row.map(value).join(", ")});`).join("\n");
}

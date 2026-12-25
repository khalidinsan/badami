import type { DbEngine } from "@/stores/dbStore";

// Every function returns statements without a trailing semicolon, ready to run
// one at a time. Use `joinStatements` to show them.

// ── Types ───────────────────────────────────────────────────────────

export interface ColumnDef {
  name: string;
  dataType: string;
  nullable: boolean;
  isPrimaryKey: boolean;
  defaultValue: string | null;
  extra: string | null; // e.g. AUTO_INCREMENT
}

export interface IndexDef {
  /** Blank picks a name from the table and columns */
  name: string;
  type: "PRIMARY" | "UNIQUE" | "INDEX";
  columns: string[];
}

export interface ForeignKeyDef {
  /** Blank picks a name from the table and column */
  name: string;
  column: string;
  refTable: string;
  refColumn: string;
  onDelete: string;
  onUpdate: string;
}

// ── Helpers ─────────────────────────────────────────────────────────

export const isMysql = (engine?: DbEngine) => engine === "mysql" || engine === "mariadb";

export function quoteIdentifier(name: string, engine?: DbEngine): string {
  return isMysql(engine) ? `\`${name.replace(/`/g, "``")}\`` : `"${name.replace(/"/g, '""')}"`;
}

export const joinStatements = (statements: string[]) =>
  statements.map((s) => `${s};`).join("\n\n");

export const defaultIndexName = (table: string, columns: string[]) =>
  ["idx", table, ...columns].join("_");
export const defaultForeignKeyName = (table: string, column: string) => `fk_${table}_${column}`;

const indexName = (table: string, idx: IndexDef) =>
  idx.name.trim() || defaultIndexName(table, idx.columns);

const columnList = (columns: string[], engine?: DbEngine) =>
  columns.map((c) => quoteIdentifier(c, engine)).join(", ");

function columnSql(col: ColumnDef, inlinePrimaryKey: boolean, engine?: DbEngine): string {
  let sql = `${quoteIdentifier(col.name.trim(), engine)} ${col.dataType}`;
  if (!col.nullable || col.isPrimaryKey) sql += " NOT NULL";
  if (col.defaultValue !== null) sql += ` DEFAULT ${col.defaultValue}`;
  if (inlinePrimaryKey) sql += " PRIMARY KEY";
  if (col.extra) sql += ` ${col.extra}`;
  return sql;
}

function foreignKeySql(table: string, fk: ForeignKeyDef, engine?: DbEngine): string {
  const q = (n: string) => quoteIdentifier(n.trim(), engine);
  const name = fk.name.trim() || defaultForeignKeyName(table, fk.column);
  return `CONSTRAINT ${q(name)} FOREIGN KEY (${q(fk.column)}) REFERENCES ${q(fk.refTable)} (${q(fk.refColumn)}) ON DELETE ${fk.onDelete} ON UPDATE ${fk.onUpdate}`;
}

// ── Changing a table ────────────────────────────────────────────────

export function generateAddColumn(table: string, col: ColumnDef, engine?: DbEngine): string {
  return `ALTER TABLE ${quoteIdentifier(table, engine)} ADD COLUMN ${columnSql(col, col.isPrimaryKey, engine)}`;
}

export function generateDropColumn(table: string, column: string, engine?: DbEngine): string {
  return `ALTER TABLE ${quoteIdentifier(table, engine)} DROP COLUMN ${quoteIdentifier(column, engine)}`;
}

export function generateAddIndex(table: string, idx: IndexDef, engine?: DbEngine): string {
  const cols = columnList(idx.columns, engine);
  if (idx.type === "PRIMARY") {
    return `ALTER TABLE ${quoteIdentifier(table, engine)} ADD PRIMARY KEY (${cols})`;
  }
  const unique = idx.type === "UNIQUE" ? "UNIQUE " : "";
  return `CREATE ${unique}INDEX ${quoteIdentifier(indexName(table, idx), engine)} ON ${quoteIdentifier(table, engine)} (${cols})`;
}

export function generateDropIndex(table: string, name: string, engine?: DbEngine): string {
  const drop = `DROP INDEX ${quoteIdentifier(name, engine)}`;
  return isMysql(engine) ? `${drop} ON ${quoteIdentifier(table, engine)}` : drop;
}

export function generateAddForeignKey(table: string, fk: ForeignKeyDef, engine?: DbEngine): string {
  return `ALTER TABLE ${quoteIdentifier(table, engine)} ADD ${foreignKeySql(table, fk, engine)}`;
}

export function generateDropForeignKey(table: string, name: string, engine?: DbEngine): string {
  const kind = isMysql(engine) ? "FOREIGN KEY" : "CONSTRAINT";
  return `ALTER TABLE ${quoteIdentifier(table, engine)} DROP ${kind} ${quoteIdentifier(name, engine)}`;
}

// ── CREATE TABLE ────────────────────────────────────────────────────

/** The CREATE TABLE statement, followed by one statement per normal index. */
export function generateCreateTable(
  table: string,
  columns: ColumnDef[],
  indexes: IndexDef[],
  foreignKeys: ForeignKeyDef[],
  engine?: DbEngine,
): string[] {
  const primaryKey = columns.filter((c) => c.isPrimaryKey).map((c) => c.name.trim());
  const lines = columns.map((c) => columnSql(c, c.isPrimaryKey && primaryKey.length === 1, engine));
  if (primaryKey.length > 1) lines.push(`PRIMARY KEY (${columnList(primaryKey, engine)})`);
  for (const idx of indexes) {
    if (idx.type !== "UNIQUE") continue;
    const name = quoteIdentifier(indexName(table, idx), engine);
    lines.push(`CONSTRAINT ${name} UNIQUE (${columnList(idx.columns, engine)})`);
  }
  for (const fk of foreignKeys) lines.push(foreignKeySql(table, fk, engine));

  let create = `CREATE TABLE ${quoteIdentifier(table, engine)} (\n  ${lines.join(",\n  ")}\n)`;
  if (isMysql(engine)) create += " ENGINE=InnoDB DEFAULT CHARSET=utf8mb4";

  return [
    create,
    ...indexes
      .filter((idx) => idx.type === "INDEX")
      .map((idx) => generateAddIndex(table, idx, engine)),
  ];
}

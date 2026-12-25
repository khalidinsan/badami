import type { ColumnValue, DbColumn, DbValue, TableChanges, TablePage } from "@/lib/dbApi";
import { quoteIdentifier } from "@/lib/ddlGenerator";
import type { DbEngine } from "@/stores/dbStore";

/** Changed cells of one existing row, identified by its original primary key. */
export interface RowEdit {
  key: ColumnValue[];
  values: Record<string, DbValue>;
}

/** Pending edits by row id. */
export type RowEdits = ReadonlyMap<string, RowEdit>;

/** A row that is not in the table yet. Columns that are absent get their default. */
export interface NewRow {
  id: string;
  values: Record<string, DbValue>;
}

// ── Row identity ────────────────────────────────────────────────────

/**
 * The full primary key of a row. Null when the row can't be told apart from
 * others: the table has no key, or a key value is NULL (SQLite allows that).
 */
export function rowKey(
  page: Pick<TablePage, "columns" | "primary_key">,
  row: DbValue[],
): ColumnValue[] | null {
  if (page.primary_key.length === 0) return null;
  const key: ColumnValue[] = [];
  for (const column of page.primary_key) {
    const value = row[page.columns.findIndex((c) => c.name === column)];
    if (value === null || value === undefined) return null;
    key.push({ column, value });
  }
  return key;
}

export const rowId = (key: ColumnValue[]) => JSON.stringify(key.map((k) => k.value));

// ── Column types ────────────────────────────────────────────────────

const NUMBER = /^(tiny|small|medium|big)?(int|serial)(?!erval)|^(float|double|real|decimal|numeric)/i;
const OTHER_NON_TEXT = /^(money|bool|bit|date|time|year|interval|uuid|json)/i;
const BINARY = /blob|binary|bytea|geometry|geography/i;

export const isNumberType = (type: string) => NUMBER.test(type);
/** Shown as a text form that can't be written back */
export const isBinaryType = (type: string) => BINARY.test(type);
/** Whether an empty string can be a value of this type */
export const isTextType = (type: string) => !NUMBER.test(type) && !OTHER_NON_TEXT.test(type);

/**
 * The value that typed text stands for. An empty field is an empty string in a
 * text column and NULL in any other, because `''` is not a number or a date.
 */
export function parseCellText(text: string, type: string): DbValue {
  if (text === "" && !isTextType(type)) return null;
  if (/^bool/i.test(type)) {
    if (/^(true|t|1)$/i.test(text)) return true;
    if (/^(false|f|0)$/i.test(text)) return false;
  }
  if (isNumberType(type)) {
    const number = Number(text);
    // Only when nothing is lost: "1.50" and very large numbers stay text
    const exact = !Number.isInteger(number) || Number.isSafeInteger(number);
    if (Number.isFinite(number) && String(number) === text && exact) return number;
  }
  return text;
}

const sameValue = (a: DbValue, b: DbValue) =>
  a === b || (a !== null && b !== null && String(a) === String(b));

// ── Pending edits ───────────────────────────────────────────────────

/** Set one cell. Going back to the stored value removes the edit. */
export function setCell(
  edits: RowEdits,
  key: ColumnValue[],
  column: string,
  value: DbValue,
  stored: DbValue,
): RowEdits {
  const id = rowId(key);
  const next = new Map(edits);
  const values = { ...next.get(id)?.values };
  if (sameValue(value, stored)) delete values[column];
  else values[column] = value;

  if (Object.keys(values).length === 0) next.delete(id);
  else next.set(id, { key, values });
  return next;
}

export function buildChanges(edits: RowEdits, newRows: NewRow[]): TableChanges {
  const toList = (values: Record<string, DbValue>) =>
    Object.entries(values).map(([column, value]) => ({ column, value }));
  return {
    updates: [...edits.values()].map((edit) => ({ key: edit.key, set: toList(edit.values) })),
    inserts: newRows.map((row) => toList(row.values)),
    deletes: [],
  };
}

/** The page with saved edits filled in, to show until the reload arrives. */
export function applyEditsToPage(page: TablePage, edits: RowEdits): TablePage {
  return {
    ...page,
    rows: page.rows.map((row) => {
      const key = rowKey(page, row);
      const edit = key && edits.get(rowId(key));
      if (!edit) return row;
      return row.map((value, i) => {
        const name = page.columns[i].name;
        return name in edit.values ? edit.values[name] : value;
      });
    }),
  };
}

// ── SQL for the clipboard ───────────────────────────────────────────

export function sqlLiteral(value: DbValue, engine?: DbEngine): string {
  if (value === null) return "NULL";
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  let text = value.replace(/'/g, "''");
  if (engine === "mysql" || engine === "mariadb") text = text.replace(/\\/g, "\\\\");
  return `'${text}'`;
}

export function rowToSql(
  kind: "insert" | "update" | "delete",
  args: { table: string; columns: DbColumn[]; row: DbValue[]; key: ColumnValue[]; engine?: DbEngine },
): string {
  const { table, columns, row, key, engine } = args;
  const pair = (column: string, value: DbValue) =>
    `${quoteIdentifier(column, engine)} = ${sqlLiteral(value, engine)}`;
  const where = `WHERE ${key.map((k) => pair(k.column, k.value)).join(" AND ")}`;

  if (kind === "delete") return `DELETE FROM ${table} ${where};`;
  if (kind === "update") {
    return `UPDATE ${table} SET ${columns.map((c, i) => pair(c.name, row[i])).join(", ")} ${where};`;
  }
  const names = columns.map((c) => quoteIdentifier(c.name, engine)).join(", ");
  const values = row.map((v) => sqlLiteral(v, engine)).join(", ");
  return `INSERT INTO ${table} (${names}) VALUES (${values});`;
}

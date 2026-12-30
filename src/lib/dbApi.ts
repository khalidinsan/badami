import { Channel, invoke } from "@tauri-apps/api/core";

/**
 * Typed calls to the database client commands.
 *
 * `database` is the database (MySQL) or schema (Postgres) to work in. SQLite
 * ignores it. Every command that takes one honours it. Values are never put
 * into SQL text: the backend quotes names and binds or escapes values for the
 * engine.
 */

/** Numbers that JavaScript would round, dates, and decimals arrive as text. */
export type DbValue = string | number | boolean | null;

export interface DbColumn {
  name: string;
  /** Type as the engine names it, such as "BIGINT UNSIGNED" */
  type_name: string;
}

// ── Running SQL ─────────────────────────────────────────────────────

export interface StatementResult {
  /** Position of the statement in the script */
  index: number;
  /** Null when the statement returns no result set */
  columns: DbColumn[] | null;
  rows: DbValue[][];
  /** More rows exist than `maxRows` */
  truncated: boolean;
  rows_affected: number | null;
  duration_ms: number;
  /** Set when this statement failed. The script stops there. */
  error: string | null;
  cancelled: boolean;
}

/**
 * Run statements unmodified, in order, on one connection, so BEGIN, SET, and
 * temporary tables carry over. Each result is reported as it finishes, and the
 * script stops at the first failure. Rejects after the last result when the
 * script left a transaction open, which undoes its changes.
 */
export function runScript(
  args: {
    poolId: string;
    database: string | null;
    statements: string[];
    maxRows: number;
    /** Unique per run, for `cancelOperation` */
    operationId: string;
  },
  onResult: (result: StatementResult) => void,
): Promise<void> {
  const channel = new Channel<StatementResult>();
  channel.onmessage = onResult;
  return invoke("dbc_run_script", { ...args, onResult: channel });
}

/**
 * Stop a script, table load, export, or import on the server too. Scripts and
 * transfers resolve with `cancelled` set, a table load rejects with "Cancelled".
 */
export function cancelOperation(operationId: string): Promise<void> {
  return invoke("dbc_cancel", { operationId });
}

// ── Table rows ──────────────────────────────────────────────────────

export type FilterOperator =
  | "equals"
  | "not_equals"
  | "contains"
  | "starts_with"
  | "gt"
  | "lt"
  | "is_null"
  | "is_not_null";

export interface TableQuery {
  poolId: string;
  database: string | null;
  table: string;
  filter: { column: string; operator: FilterOperator; value: string } | null;
  sort: { column: string; descending: boolean } | null;
  /** Starts at 1 */
  page: number;
  pageSize: number;
  operationId: string;
}

export interface TablePage {
  /** Present even when the table has no rows */
  columns: DbColumn[];
  rows: DbValue[][];
  /** Rows that match the filter */
  total_rows: number | null;
  /** All primary key columns in order. Empty when the table has none. */
  primary_key: string[];
  duration_ms: number;
}

export function loadTablePage(query: TableQuery): Promise<TablePage> {
  return invoke("dbc_table_page", { query });
}

export interface ColumnValue {
  column: string;
  value: DbValue;
}

export interface TableChanges {
  /** `key` holds the original value of every primary key column */
  updates: { key: ColumnValue[]; set: ColumnValue[] }[];
  /** Columns that are left out get their default */
  inserts: ColumnValue[][];
  deletes: ColumnValue[][];
}

export interface TableChangeError {
  message: string;
  /** Which change failed. Null when it was not a single one, such as a lost connection. */
  kind: "update" | "insert" | "delete" | null;
  index: number | null;
}

/**
 * Apply all changes in one transaction, or none. An update or delete that does
 * not match exactly one row fails. Rejects with a `TableChangeError`.
 */
export function applyTableChanges(args: {
  poolId: string;
  database: string | null;
  table: string;
  changes: TableChanges;
}): Promise<{ rows_affected: number }> {
  return invoke("dbc_apply_changes", args);
}

// ── Schema ──────────────────────────────────────────────────────────

export interface DatabaseEntry {
  name: string;
  /** What to call it in the UI: MySQL lists databases, Postgres lists schemas */
  kind: "database" | "schema";
  /** The one to open first */
  is_default: boolean;
}

export function listDatabases(poolId: string): Promise<DatabaseEntry[]> {
  return invoke("dbc_list_databases", { poolId });
}

export interface DdlResult {
  /** How many statements ran before the failure, or all of them */
  executed: number;
  error: string | null;
}

/** Run schema statements one at a time and stop at the first failure. */
export function executeDdl(args: {
  poolId: string;
  database: string | null;
  statements: string[];
}): Promise<DdlResult> {
  return invoke("dbc_execute_ddl", args);
}

interface TableRef {
  poolId: string;
  database: string | null;
  table: string;
}

/** Fails when the table does not exist. */
export function dropTable(ref: TableRef): Promise<void> {
  return invoke("dbc_drop_table", { ...ref });
}

export function truncateTable(ref: TableRef): Promise<void> {
  return invoke("dbc_truncate_table", { ...ref });
}

/** The SQL that creates the table or view, with its indexes and foreign keys. */
export function getCreateStatement(ref: TableRef): Promise<string> {
  return invoke("dbc_get_create_statement", { ...ref });
}

// ── Export and import ───────────────────────────────────────────────

/** Payload of the "dbc-transfer-progress" event */
export interface TransferProgress {
  operation_id: string;
  done: number;
  /** Null when not known in advance */
  total: number | null;
  unit: "rows" | "statements" | "tables";
}

export interface ExportResult {
  rows_exported: number;
  file_path: string;
  duration_ms: number;
  cancelled: boolean;
}

/** Export every row of a table or query, without a row limit. */
export function exportRows(args: {
  poolId: string;
  database: string | null;
  source: { type: "table"; table: string } | { type: "query"; sql: string };
  format: "csv" | "json";
  outputPath: string;
  operationId: string;
}): Promise<ExportResult> {
  return invoke("dbc_export_rows", args);
}

export function exportSql(args: {
  poolId: string;
  database: string | null;
  tables: string[];
  outputPath: string;
  withData: boolean;
  compress: boolean;
  operationId: string;
}): Promise<ExportResult> {
  return invoke("dbc_export_sql", args);
}

export interface ImportResult {
  rows_imported: number;
  rows_failed: number;
  errors: string[];
  duration_ms: number;
  cancelled: boolean;
  /** True when a failure undid everything */
  rolled_back: boolean;
}

export function importCsv(args: {
  poolId: string;
  database: string | null;
  table: string;
  filePath: string;
  /** CSV header to table column */
  columnMapping: Record<string, string>;
  skipHeader: boolean;
  delimiter: string | null;
  /** "stop" undoes the whole import on the first bad row */
  onError: "stop" | "skip";
  operationId: string;
}): Promise<ImportResult> {
  return invoke("dbc_import_csv", args);
}

export function importSql(args: {
  poolId: string;
  database: string | null;
  filePath: string;
  stopOnError: boolean;
  operationId: string;
}): Promise<ImportResult> {
  return invoke("dbc_import_sql", args);
}

export interface SqlPreview {
  statements: number;
  /** Tables the file drops or truncates */
  destroys: string[];
}

export function previewSql(args: { poolId: string; filePath: string }): Promise<SqlPreview> {
  return invoke("dbc_preview_sql", args);
}

export interface CsvPreview {
  headers: string[];
  rows: string[][];
  total_rows: number;
}

export function previewCsv(args: {
  filePath: string;
  delimiter: string | null;
  maxRows: number | null;
}): Promise<CsvPreview> {
  return invoke("dbc_preview_csv", args);
}

/** CSV header to the table column with the same name. Only columns that exist. */
export function matchColumns(
  headers: string[],
  columns: { name: string }[],
): Record<string, string> {
  const mapping: Record<string, string> = {};
  for (const header of headers) {
    const wanted = header.trim().toLowerCase();
    const match = columns.find((c) => c.name.toLowerCase() === wanted);
    if (match && !Object.values(mapping).includes(match.name)) mapping[header] = match.name;
  }
  return mapping;
}

/** Payload of the "dbc-connection-lost" event. The pool is closed by then. */
export interface ConnectionLost {
  pool_id: string;
  error: string;
}

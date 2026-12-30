import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { listDatabases, type DatabaseEntry } from "@/lib/dbApi";
import { useDbStore } from "@/stores/dbStore";

export interface TableInfo {
  name: string;
  table_type: string;
  row_count: number | null;
  data_length: number | null;
  engine: string | null;
  created_at: string | null;
  updated_at: string | null;
  collation: string | null;
  comment: string | null;
}

export interface ColumnInfo {
  name: string;
  data_type: string;
  is_nullable: boolean;
  is_primary_key: boolean;
  default_value: string | null;
  extra: string | null;
  ordinal_position: number;
}

export interface IndexInfo {
  name: string;
  index_type: string;
  columns: string[];
}

export interface ForeignKeyInfo {
  name: string;
  column: string;
  ref_table: string;
  ref_column: string;
  on_delete: string | null;
  on_update: string | null;
}

export interface TableStructure {
  columns: ColumnInfo[];
  indexes: IndexInfo[];
  foreign_keys: ForeignKeyInfo[];
}

export function fetchTables(poolId: string, database?: string): Promise<TableInfo[]> {
  return invoke("dbc_list_tables", { poolId, database: database ?? null });
}

export function fetchTableStructure(
  poolId: string,
  database: string | null,
  table: string,
): Promise<TableStructure> {
  return invoke("dbc_get_table_structure", { poolId, database, table });
}

// ── Shared lists ────────────────────────────────────────────────────
// The sidebar, the Objects tab, and the query editors show the same lists, so a
// refresh in one place reaches all of them.

export interface RemoteList<T> {
  /** Null until it was loaded once */
  items: T[] | null;
  /** Why the last load failed. Older items stay. */
  error: unknown;
  loading: boolean;
}

const EMPTY: RemoteList<never> = { items: null, error: null, loading: false };
const useLists = create<Record<string, RemoteList<unknown>>>(() => ({}));
const latestRequest = new Map<string, number>();
/** Lists that were read a moment ago, while connecting, are not read again when a view opens. */
const FRESH_MS = 2000;
const loadedAt = new Map<string, number>();

const databasesKey = (poolId: string) => `${poolId}\0`;
const tablesKey = (poolId: string, database: string) => `${poolId}\0${database}`;

async function loadList<T>(key: string, fetchItems: () => Promise<T[]>) {
  const request = (latestRequest.get(key) ?? 0) + 1;
  latestRequest.set(key, request);
  useLists.setState((s) => ({ [key]: { ...(s[key] ?? EMPTY), loading: true } }));
  let result: Partial<RemoteList<T>>;
  try {
    result = { items: await fetchItems(), error: null };
    loadedAt.set(key, Date.now());
  } catch (error) {
    result = { error };
  }
  if (latestRequest.get(key) !== request) return;
  useLists.setState((s) => ({ [key]: { ...(s[key] ?? EMPTY), ...result, loading: false } }));
}

export function refreshDatabases(poolId: string): Promise<void> {
  return loadList(databasesKey(poolId), () => listDatabases(poolId));
}

/** Load the table list again, wherever it is shown. */
export function refreshTables(poolId: string, database: string): Promise<void> {
  return loadList(tablesKey(poolId, database), () => fetchTables(poolId, database));
}

/** The database to show: the chosen one while it exists, or else the default one. */
export function databaseToShow(databases: DatabaseEntry[], chosen: string | undefined) {
  if (databases.some((d) => d.name === chosen)) return chosen;
  return (databases.find((d) => d.is_default) ?? databases[0])?.name;
}

/** Read the databases, and the tables of the one that is shown first. A failure is in the lists. */
export async function readSchema(poolId: string): Promise<void> {
  await refreshDatabases(poolId);
  const databases = useLists.getState()[databasesKey(poolId)]?.items as DatabaseEntry[] | null;
  const database = databaseToShow(databases ?? [], useDbStore.getState().activeDatabases[poolId]);
  if (database !== undefined && useDbStore.getState().activePoolIds.has(poolId)) {
    await refreshTables(poolId, database);
  }
}

type Lists = Record<string, RemoteList<unknown>>;
function countTables(lists: Lists, poolId: string, chosen: string | undefined): number | null {
  const databases = lists[databasesKey(poolId)]?.items as DatabaseEntry[] | null | undefined;
  const database = databaseToShow(databases ?? [], chosen);
  if (database === undefined) return null;
  return lists[tablesKey(poolId, database)]?.items?.length ?? null;
}

/** How many tables and views the shown database has. Null when they were not read. */
export function knownTableCount(poolId: string): number | null {
  return countTables(useLists.getState(), poolId, useDbStore.getState().activeDatabases[poolId]);
}

export function useKnownTableCount(poolId: string): number | null {
  const chosen = useDbStore((s) => s.activeDatabases[poolId]);
  return useLists((s) => countTables(s, poolId, chosen));
}

/** The estimated number of rows, when a list on screen already has it. */
export function knownRowCount(poolId: string, database: string, table: string): number | null {
  const items = useLists.getState()[tablesKey(poolId, database)]?.items as TableInfo[] | null;
  return items?.find((t) => t.name === table)?.row_count ?? null;
}

/** Drop the lists of a closed connection. */
export function forgetSchema(poolId: string) {
  const keys = Object.keys(useLists.getState()).filter((key) => key.startsWith(`${poolId}\0`));
  for (const key of keys) {
    latestRequest.set(key, (latestRequest.get(key) ?? 0) + 1);
    loadedAt.delete(key);
  }
  useLists.setState(
    (s) => Object.fromEntries(Object.entries(s).filter(([key]) => !keys.includes(key))),
    true,
  );
}

function useList<T>(poolId: string, key: string | null, load: () => void): RemoteList<T> {
  const connected = useDbStore((s) => s.activePoolIds.has(poolId));
  useEffect(() => {
    // Also runs after a reconnect. Another view may be loading the same list.
    if (key === null || !connected || useLists.getState()[key]?.loading) return;
    if (Date.now() - (loadedAt.get(key) ?? 0) > FRESH_MS) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, connected]);
  return useLists((s) => (key === null ? EMPTY : (s[key] ?? EMPTY))) as RemoteList<T>;
}

/** The databases (MySQL) or schemas (Postgres) of a connection. */
export function useDatabaseList(poolId: string): RemoteList<DatabaseEntry> {
  return useList(poolId, databasesKey(poolId), () => void refreshDatabases(poolId));
}

/** The tables and views of a database. */
export function useTableList(poolId: string, database: string | undefined): RemoteList<TableInfo> {
  return useList(
    poolId,
    database === undefined ? null : tablesKey(poolId, database),
    () => database !== undefined && void refreshTables(poolId, database),
  );
}

// ── One-off loads ───────────────────────────────────────────────────

/** Loads for a single view. They resolve with the result and reject on failure. */
export function useDbSchema() {
  const [tables, setTables] = useState<TableInfo[]>([]);
  const [structure, setStructure] = useState<TableStructure | null>(null);
  const [loadingTables, setLoadingTables] = useState(false);
  const [loadingStructure, setLoadingStructure] = useState(false);

  const listTables = useCallback(async (poolId: string, database?: string) => {
    setLoadingTables(true);
    try {
      const result = await fetchTables(poolId, database);
      setTables(result);
      return result;
    } finally {
      setLoadingTables(false);
    }
  }, []);

  const getTableStructure = useCallback(
    async (poolId: string, table: string, database?: string) => {
      setLoadingStructure(true);
      try {
        const result = await fetchTableStructure(poolId, database ?? null, table);
        setStructure(result);
        return result;
      } finally {
        setLoadingStructure(false);
      }
    },
    [],
  );

  return { tables, structure, loadingTables, loadingStructure, listTables, getTableStructure };
}

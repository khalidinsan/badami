import { useCallback, useEffect, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import { cancelOperation, loadTablePage, type TablePage, type TableQuery } from "@/lib/dbApi";
import { errorText } from "@/lib/errors";

// ── Changes made elsewhere ──────────────────────────────────────────

interface TableChange {
  poolId: string;
  database: string | null;
  /** Null when any table of the database may have changed */
  table: string | null;
}

const listeners = new Set<(change: TableChange) => void>();

/** Call after changing rows or structure outside the table's own tab. */
export function notifyTableChanged(change: TableChange) {
  for (const listener of [...listeners]) listener(change);
}

/** Run `handler` when the rows or the structure of this table may have changed. */
export function useTableChanged(
  poolId: string,
  database: string | null,
  table: string,
  handler: () => void,
) {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    const listener = (change: TableChange) => {
      if (
        change.poolId === poolId &&
        change.database === database &&
        (change.table === null || change.table === table)
      ) {
        latest.current();
      }
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, [poolId, database, table]);
}

// ── Loading rows ────────────────────────────────────────────────────

export type RowsQuery = Pick<TableQuery, "filter" | "sort" | "page" | "pageSize">;

/**
 * One page of a table. Loads again when the query changes. The previous page
 * stays available while loading and after a failure; only the newest request
 * counts, and older ones are stopped on the server.
 */
export function useTableData(
  poolId: string,
  database: string | null,
  table: string,
  query: RowsQuery,
) {
  const [page, setPage] = useState<TablePage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const current = useRef<string | null>(null);

  const stop = useCallback(() => {
    if (!current.current) return;
    cancelOperation(current.current).catch(console.error);
    current.current = null;
  }, []);

  const load = useCallback(async () => {
    stop();
    const operationId = uuidv4();
    current.current = operationId;
    setLoading(true);
    setError(null);
    try {
      const result = await loadTablePage({ poolId, database, table, ...query, operationId });
      if (current.current === operationId) setPage(result);
    } catch (err) {
      if (current.current === operationId) setError(errorText(err));
    } finally {
      if (current.current === operationId) {
        current.current = null;
        setLoading(false);
      }
    }
  }, [poolId, database, table, query, stop]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => stop, [stop]);

  // For callers that waited meanwhile: always the page that is asked for now
  const latest = useRef(load);
  latest.current = load;
  const reload = useCallback(() => latest.current(), []);

  const cancel = useCallback(() => {
    stop();
    setLoading(false);
    setError("Loading was stopped.");
  }, [stop]);

  return { page, setPage, loading, error, reload, cancel };
}

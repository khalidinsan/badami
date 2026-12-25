import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { TableStructure } from "@/hooks/useDbSchema";
import { errorText } from "@/lib/errors";

/** Columns, indexes, and foreign keys of a table. Loads nothing while `table` is null. */
export function useTableStructure(poolId: string, database: string | null, table: string | null) {
  const target = JSON.stringify([poolId, database, table]);
  const [loaded, setLoaded] = useState<{ target: string; structure: TableStructure } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  const reload = useCallback(async () => {
    const id = ++request.current;
    setError(null);
    setLoading(table !== null);
    if (table === null) return;
    try {
      const structure = await invoke<TableStructure>("dbc_get_table_structure", {
        poolId,
        database,
        table,
      });
      if (id === request.current) setLoaded({ target, structure });
    } catch (err) {
      if (id === request.current) setError(errorText(err));
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [poolId, database, table, target]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Never show the structure of the table that was selected before
  const structure = loaded?.target === target ? loaded.structure : null;
  return { structure, loading, error, reload };
}

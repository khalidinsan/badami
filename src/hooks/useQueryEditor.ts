import { useCallback, useEffect, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import { addQueryHistory } from "@/db/queries/dbClient";
import { cancelOperation, runScript, type StatementResult } from "@/lib/dbApi";
import { errorText, toastError } from "@/lib/errors";

const MAX_ROWS = 1000;

export interface QueryRun {
  id: string;
  /** Where it ran. The tab may show another database by now. */
  database: string | null;
  statements: string[];
  /** In the order they arrive, which is the order of the statements */
  results: StatementResult[];
  status: "running" | "stopping" | "finished" | "stopped";
  /** Set when the run itself failed. Results from before that still count, for
   * example when the script left a transaction open, which was rolled back. */
  error: string | null;
}

/** Add a statement that ran to the query history. */
export function logResult(
  connectionId: string,
  database: string | null,
  sql: string,
  result: StatementResult,
) {
  addQueryHistory({
    connection_id: connectionId,
    database_name: database,
    sql_content: sql,
    status: result.cancelled ? "cancelled" : result.error ? "error" : "success",
    error_message: result.cancelled ? null : result.error,
    rows_affected: result.columns ? result.rows.length : result.rows_affected,
    duration_ms: result.duration_ms,
  }).catch(console.error);
}

/** Runs one script at a time and shows each result as soon as it arrives. */
export function useQueryEditor(poolId: string) {
  const [run, setRun] = useState<QueryRun | null>(null);
  const runningId = useRef<string | null>(null);

  // Nobody could stop it once the tab is gone
  useEffect(
    () => () => {
      if (runningId.current) cancelOperation(runningId.current).catch(console.error);
    },
    [],
  );

  const runStatements = useCallback(
    async (statements: string[], database: string | null) => {
      if (runningId.current || statements.length === 0) return;
      const started: QueryRun = {
        id: uuidv4(),
        database,
        statements,
        results: [],
        status: "running",
        error: null,
      };
      const update = (change: (current: QueryRun) => Partial<QueryRun>) =>
        setRun((current) =>
          current?.id === started.id ? { ...current, ...change(current) } : current,
        );
      runningId.current = started.id;
      setRun(started);

      let error: string | null = null;
      try {
        await runScript(
          { poolId, database, statements, maxRows: MAX_ROWS, operationId: started.id },
          (result) => {
            // May arrive shortly after the script finished
            update((current) => ({ results: [...current.results, result] }));
            logResult(poolId, database, statements[result.index], result);
          },
        );
      } catch (err) {
        const reason = errorText(err);
        if (reason !== "Cancelled") error = reason;
      }
      runningId.current = null;
      update((current) => ({
        status: current.status === "stopping" ? "stopped" : "finished",
        error,
      }));
    },
    [poolId],
  );

  const stop = useCallback(async () => {
    const id = runningId.current;
    if (!id) return;
    const setStatus = (from: QueryRun["status"], to: QueryRun["status"]) =>
      setRun((current) =>
        current?.id === id && current.status === from ? { ...current, status: to } : current,
      );
    setStatus("running", "stopping");
    try {
      await cancelOperation(id);
    } catch (err) {
      setStatus("stopping", "running");
      toastError("Couldn't stop the query", err);
    }
  }, []);

  return { run, runStatements, stop };
}

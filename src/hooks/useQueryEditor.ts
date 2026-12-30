import { useCallback, useEffect, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import { addQueryHistory } from "@/db/queries/dbClient";
import { cancelOperation, runScript, type StatementResult } from "@/lib/dbApi";
import { errorText } from "@/lib/errors";
import { useActivityStore } from "@/stores/activityStore";
import { useAppTabStore } from "@/stores/appTabStore";
import { useDbStore } from "@/stores/dbStore";

const MAX_ROWS = 1000;
/** Shorter runs end before anyone could read about them in the Island */
const LONG_RUN_MS = 1000;
/** A result can arrive a moment after its script ended */
const LATE_RESULT_MS = 100;

export interface QueryRun {
  id: string;
  /** Where it ran. The tab may show another database by now. */
  database: string | null;
  statements: string[];
  /** In the order they arrive, which is the order of the statements */
  results: StatementResult[];
  startedAt: number;
  status: "running" | "stopping" | "finished" | "stopped";
  /** Set when the run itself failed. Results from before that still count, for
   * example when the script left a transaction open, which was rolled back. */
  error: string | null;
  /** Stop was pressed and didn't work */
  stopError: string | null;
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

function showTab(poolId: string, tabId: string) {
  const { setActiveTab, openWorkspace } = useDbStore.getState();
  setActiveTab(tabId);
  openWorkspace(poolId);
  useAppTabStore.getState().openPath("/database");
}

/** What the Island says when a long run is over */
function describeRun(results: StatementResult[], startedAt: number): string {
  const seconds = `${((Date.now() - startedAt) / 1000).toFixed(1)} s`;
  if (results.length > 1) return `${results.length} statements in ${seconds}`;
  const last = results[0];
  if (!last) return `Done in ${seconds}`;
  const rows = last.columns ? last.rows.length : last.rows_affected;
  if (rows === null) return `Done in ${seconds}`;
  const count = `${rows.toLocaleString()} ${rows === 1 ? "row" : "rows"}`;
  return `${count}${last.columns ? "" : " affected"} in ${seconds}`;
}

/**
 * Runs one script at a time and shows each result as soon as it arrives. A long
 * one is also shown in the Island.
 */
export function useQueryEditor(poolId: string, tabId: string) {
  const [run, setRun] = useState<QueryRun | null>(null);
  const runningId = useRef<string | null>(null);
  const stoppedId = useRef<string | null>(null);

  // A tab runs one script at a time, and several tabs of a connection can run at once
  const activity = `db:${poolId}:query:${tabId}`;

  // Nobody could stop it once the tab is gone
  useEffect(
    () => () => {
      if (runningId.current) cancelOperation(runningId.current).catch(console.error);
      runningId.current = null;
      useActivityStore.getState().dismissActivity(activity);
    },
    [activity],
  );

  const stop = useCallback(async () => {
    const id = runningId.current;
    if (!id) return;
    stoppedId.current = id;
    const setStatus = (from: QueryRun["status"], to: QueryRun["status"]) =>
      setRun((current) =>
        current?.id === id && current.status === from ? { ...current, status: to } : current,
      );
    const setStopError = (stopError: string | null) =>
      setRun((current) => (current?.id === id ? { ...current, stopError } : current));
    setStatus("running", "stopping");
    setStopError(null);
    try {
      await cancelOperation(id);
    } catch (err) {
      stoppedId.current = null;
      setStatus("stopping", "running");
      console.error("Couldn't stop the query", err);
      setStopError(errorText(err));
      useActivityStore.getState().updateActivity(activity, { detail: `Couldn't stop it. ${errorText(err)}` });
    }
  }, [activity]);

  const runStatements = useCallback(
    async (statements: string[], database: string | null) => {
      if (runningId.current || statements.length === 0) return;
      const started: QueryRun = {
        id: uuidv4(),
        database,
        statements,
        results: [],
        startedAt: Date.now(),
        status: "running",
        error: null,
        stopError: null,
      };
      const update = (change: (current: QueryRun) => Partial<QueryRun>) =>
        setRun((current) =>
          current?.id === started.id ? { ...current, ...change(current) } : current,
        );
      runningId.current = started.id;
      setRun(started);

      const { startActivity, finishActivity, failActivity, dismissActivity } =
        useActivityStore.getState();
      const onOpen = () => showTab(poolId, tabId);
      const connection = useDbStore.getState().connections.find((c) => c.id === poolId);
      dismissActivity(activity);
      let isLong = false;
      const longRun = setTimeout(() => {
        if (runningId.current !== started.id) return;
        isLong = true;
        startActivity({
          id: activity,
          title: statements.length === 1 ? "Running a query" : `Running ${statements.length} statements`,
          detail: connection?.name,
          onCancel: () => void stop(),
          onOpen,
        });
      }, LONG_RUN_MS);

      const results: StatementResult[] = [];
      let error: string | null = null;
      try {
        await runScript(
          { poolId, database, statements, maxRows: MAX_ROWS, operationId: started.id },
          (result) => {
            results.push(result);
            update((current) => ({ results: [...current.results, result] }));
            logResult(poolId, database, statements[result.index], result);
          },
        );
      } catch (err) {
        const reason = errorText(err);
        if (reason !== "Cancelled") error = reason;
      }
      clearTimeout(longRun);
      const failure = () => error ?? results.find((r) => r.error && !r.cancelled)?.error;
      const wasStopped = stoppedId.current === started.id;
      if (isLong && !wasStopped && !failure() && results.length < statements.length) {
        await new Promise((resolve) => setTimeout(resolve, LATE_RESULT_MS));
      }
      // Null when the tab was closed, which ended the activity
      if (isLong && runningId.current === started.id) {
        const failed = failure();
        if (failed) {
          failActivity(activity, {
            title: "The query failed",
            detail: failed,
            action: { label: "Show", run: onOpen },
            onOpen,
          });
        } else if (wasStopped || results.some((r) => r.cancelled)) {
          dismissActivity(activity);
        } else {
          finishActivity(activity, {
            title: "Query finished",
            detail: describeRun(results, started.startedAt),
            onOpen,
          });
        }
      }
      if (runningId.current === started.id) runningId.current = null;
      update((current) => ({
        status: current.status === "stopping" ? "stopped" : "finished",
        error,
      }));
    },
    [poolId, tabId, activity, stop],
  );

  return { run, runStatements, stop };
}

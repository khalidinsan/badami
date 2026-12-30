import { createElement } from "react";
import { Eraser, Trash2 } from "lucide-react";
import { PlaceFacts } from "@/components/database/PlaceFacts";
import { refreshDatabases, refreshTables } from "@/hooks/useDbSchema";
import { notifyTableChanged } from "@/hooks/useTableData";
import { confirmAction } from "@/lib/confirm";
import { dropTable, truncateTable } from "@/lib/dbApi";
import { errorText } from "@/lib/errors";
import { changesSchema, isReadStatement } from "@/lib/sqlDialect";
import { useActivityStore } from "@/stores/activityStore";
import { useDbStore } from "@/stores/dbStore";

interface TableTarget {
  poolId: string;
  database: string;
  table: string;
  /** Estimate, when known */
  rowCount: number | null;
}

const running = new Set<string>();

/** Run once per table at a time, and refresh every table list afterwards. */
async function runOnTable(
  target: TableTarget,
  words: { running: string; done: string; failed: string },
  run: () => Promise<void>,
) {
  const key = JSON.stringify([target.poolId, target.database, target.table]);
  if (running.has(key)) return;
  running.add(key);
  const id = `db:${key}`;
  const { startActivity, finishActivity, failActivity } = useActivityStore.getState();
  startActivity({ id, title: words.running, detail: target.database });
  try {
    await run();
    finishActivity(id, { title: words.done, detail: target.database });
    void refreshTables(target.poolId, target.database);
  } catch (err) {
    console.error(words.failed, err);
    failActivity(id, {
      title: words.failed,
      detail: errorText(err),
      action: { label: "Try again", run: () => void runOnTable(target, words, run) },
    });
  } finally {
    running.delete(key);
  }
}

function place({ poolId, database, table, rowCount }: TableTarget) {
  const conn = useDbStore.getState().connections.find((c) => c.id === poolId);
  const rows = rowCount === null ? "" : rowCount === 0 ? ", empty" : `, about ${rowCount.toLocaleString()} rows`;
  return createElement(PlaceFacts, {
    facts: [
      ["Connection", conn?.name ?? poolId],
      [conn?.engine === "postgresql" ? "Schema" : "Database", database],
      ["Table", `${table}${rows}`],
    ],
  });
}

export async function confirmTruncateTable(target: TableTarget) {
  const { table } = target;
  const confirmed = await confirmAction({
    title: `Delete all rows in “${table}”?`,
    description: "The empty table stays. This can't be undone.",
    body: place(target),
    icon: Eraser,
    confirmLabel: "Delete all rows",
    cancelLabel: "Keep them",
    destructive: true,
  });
  if (!confirmed) return;
  await runOnTable(
    target,
    {
      running: `Emptying ${table}`,
      done: `All rows in ${table} deleted`,
      failed: `Couldn't empty ${table}`,
    },
    () => emptyTable(target),
  );
}

export async function confirmDropTable(target: TableTarget) {
  const { table } = target;
  const confirmed = await confirmAction({
    title: `Drop table “${table}”?`,
    description: "The table and its rows are gone, and its open tabs close. This can't be undone.",
    body: place(target),
    icon: Trash2,
    confirmLabel: "Drop table",
    cancelLabel: "Keep it",
    destructive: true,
  });
  if (!confirmed) return;
  await runOnTable(
    target,
    {
      running: `Dropping ${table}`,
      done: `Table ${table} dropped`,
      failed: `Couldn't drop ${table}`,
    },
    () => removeTable(target),
  );
}

type TableName = Omit<TableTarget, "rowCount">;

/** Delete all rows and refresh the table where it is open. Does not ask. */
export async function emptyTable({ poolId, database, table }: TableName) {
  await truncateTable({ poolId, database, table });
  notifyTableChanged({ poolId, database, table });
}

/** Drop a table or view and close its tabs. Does not ask. */
export async function removeTable({ poolId, database, table }: TableName) {
  await dropTable({ poolId, database, table });
  const { tabs, closeTabs } = useDbStore.getState();
  closeTabs(
    tabs
      .filter((t) => t.connectionId === poolId && t.database === database && t.tableName === table)
      .map((t) => t.id),
  );
}

/** Load again what these statements may have changed. */
export function refreshAfterScript(poolId: string, database: string | null, statements: string[]) {
  if (!statements.every(isReadStatement)) notifyTableChanged({ poolId, database, table: null });
  if (statements.some(changesSchema)) {
    void refreshDatabases(poolId);
    if (database) void refreshTables(poolId, database);
  }
}

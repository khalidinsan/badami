import { toast } from "sonner";
import { refreshDatabases, refreshTables } from "@/hooks/useDbSchema";
import { notifyTableChanged } from "@/hooks/useTableData";
import { confirmAction } from "@/lib/confirm";
import { dropTable, truncateTable } from "@/lib/dbApi";
import { toastError } from "@/lib/errors";
import { changesSchema, isReadStatement } from "@/lib/sqlDialect";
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
async function runOnTable(target: TableTarget, busyTitle: string, run: () => Promise<string>) {
  const key = [target.poolId, target.database, target.table].join("\0");
  if (running.has(key)) return;
  running.add(key);
  const id = toast.loading(busyTitle);
  try {
    toast.success(await run(), { id });
    void refreshTables(target.poolId, target.database);
  } catch (err) {
    toast.dismiss(id);
    toastError(`${busyTitle.replace("...", "")} failed`, err);
  } finally {
    running.delete(key);
  }
}

function describe({ poolId, database, table, rowCount }: TableTarget): string {
  const conn = useDbStore.getState().connections.find((c) => c.id === poolId);
  return [
    `Connection: ${conn?.name ?? poolId}`,
    `${conn?.engine === "postgresql" ? "Schema" : "Database"}: ${database}`,
    `Table: ${table}${rowCount === null ? "" : ` (about ${rowCount.toLocaleString()} rows)`}`,
  ].join("\n");
}

export async function confirmTruncateTable(target: TableTarget) {
  const { table } = target;
  const confirmed = await confirmAction({
    title: `Delete all rows in "${table}"?`,
    description: `${describe(target)}\n\nThe empty table stays. This can't be undone.`,
    confirmLabel: "Delete all rows",
    destructive: true,
  });
  if (!confirmed) return;
  await runOnTable(target, `Emptying ${table}...`, async () => {
    await emptyTable(target);
    return `All rows in ${table} deleted`;
  });
}

export async function confirmDropTable(target: TableTarget) {
  const { table } = target;
  const confirmed = await confirmAction({
    title: `Drop table "${table}"?`,
    description: `${describe(target)}\n\nThe table and all its rows are deleted, and its open tabs close. This can't be undone.`,
    confirmLabel: "Drop table",
    destructive: true,
  });
  if (!confirmed) return;
  await runOnTable(target, `Dropping ${table}...`, async () => {
    await removeTable(target);
    return `Table ${table} dropped`;
  });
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

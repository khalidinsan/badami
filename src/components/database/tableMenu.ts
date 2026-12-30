import { Columns3, Eraser, Eye, Rows3, Table2, Trash2 } from "lucide-react";
import type { MenuDef } from "@/components/ui/menu";
import type { TableInfo } from "@/hooks/useDbSchema";
import { confirmDropTable, confirmTruncateTable } from "@/lib/dbTableActions";
import { useDbStore } from "@/stores/dbStore";

/** The menu of a table or view, in the sidebar and in Objects. */
export function tableMenu(poolId: string, database: string, table: TableInfo): MenuDef {
  const { name, row_count: rowCount } = table;
  const isView = table.table_type === "view";
  const connected = useDbStore.getState().activePoolIds.has(poolId);
  const open = (type: "table" | "structure", title: string) =>
    useDbStore.getState().openTab({ type, title, connectionId: poolId, tableName: name, database });
  const target = { poolId, database, table: name, rowCount };
  return {
    header: {
      lead: isView ? Eye : Table2,
      title: name,
      subtitle: isView
        ? `View in ${database}`
        : rowCount === null || rowCount === undefined
          ? `Table in ${database}`
          : `${rowCount.toLocaleString()} ${rowCount === 1 ? "row" : "rows"} in ${database}`,
    },
    groups: [
      {
        items: [
          { label: "Open data", icon: Rows3, onSelect: () => open("table", name) },
          { label: "View structure", icon: Columns3, onSelect: () => open("structure", `Structure: ${name}`) },
        ],
      },
    ],
    danger: isView
      ? []
      : [
          {
            label: "Delete all rows",
            icon: Eraser,
            disabled: !connected,
            onSelect: () => void confirmTruncateTable(target),
          },
          { label: "Drop table", icon: Trash2, disabled: !connected, onSelect: () => void confirmDropTable(target) },
        ],
  };
}

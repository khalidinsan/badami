import { memo } from "react";
import { Handle, Position, type NodeProps } from "reactflow";
import { Key, Table2 } from "lucide-react";
import { cn } from "@/lib/utils";

interface ColumnData {
  name: string;
  data_type: string;
  is_primary_key: boolean;
  is_nullable: boolean;
}

interface TableNodeData {
  label: string;
  columns: ColumnData[];
}

function TableNodeComponent({ data }: NodeProps<TableNodeData>) {
  return (
    <div className="elev-raised min-w-[200px] rounded-xl bg-card">
      {/* Table header */}
      <div className="flex items-center gap-1.5 rounded-t-xl border-b border-border bg-blue-soft px-3 py-1.5 text-blue-ink">
        <Table2 className="size-3 shrink-0" />
        <span className="text-xs font-semibold">{data.label}</span>
      </div>

      {/* Columns */}
      <div className="divide-y divide-border py-0.5">
        {data.columns.map((col) => (
          <div
            key={col.name}
            className="relative flex items-center gap-1.5 px-3 py-1"
          >
            {/* Handle for incoming edges */}
            <Handle
              type="target"
              position={Position.Left}
              id={col.name}
              className="!h-2 !w-2 !border-card !bg-primary"
              style={{ top: "auto" }}
            />

            {col.is_primary_key && (
              <Key role="img" aria-label="Primary key" className="size-3 shrink-0 text-almond" />
            )}

            <span
              className={cn(
                "text-[11px]",
                col.is_primary_key ? "font-semibold" : "font-normal",
              )}
            >
              {col.name}
            </span>

            <span className="ml-auto pl-3 font-mono text-[11px] text-muted-foreground">
              {col.data_type}
              {!col.is_nullable && (
                <span className="ml-1 text-danger-ink" title="Required">*</span>
              )}
            </span>

            {/* Handle for outgoing edges */}
            <Handle
              type="source"
              position={Position.Right}
              id={col.name}
              className="!h-2 !w-2 !border-card !bg-primary"
              style={{ top: "auto" }}
            />
          </div>
        ))}
      </div>

      {/* Footer with column count */}
      <div className="rounded-b-xl border-t border-border px-3 py-0.5">
        <span className="block text-[11px] leading-[15px] text-muted-foreground">
          {data.columns.length} {data.columns.length === 1 ? "column" : "columns"}
        </span>
      </div>
    </div>
  );
}

export const TableNode = memo(TableNodeComponent);

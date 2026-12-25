import { memo, useEffect, useRef } from "react";
import { Copy, Loader2, Pencil, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useApiStore } from "@/stores/apiStore";
import { METHOD_COLORS, type HttpMethod } from "@/types/api";
import type { ApiRequestRow } from "@/types/db";
import type { ApiTreeActions } from "./useApiTreeActions";
import { TreeRow } from "./TreeRow";
import { startRequestDrag } from "./useRequestDrop";

interface RequestItemProps {
  request: ApiRequestRow;
  actions: ApiTreeActions;
}

export const RequestItem = memo(function RequestItem({ request, actions }: RequestItemProps) {
  const isSelected = useApiStore((s) => s.selectedRequestId === request.id);
  const method = useApiStore((s) => s.drafts[request.id]?.method) ?? request.method;
  const sending = useApiStore((s) => s.runs[request.id]?.sending ?? false);
  const selectRequest = useApiStore((s) => s.selectRequest);
  const buttonRef = useRef<HTMLButtonElement>(null);

  // It can be selected from Quick Search or History.
  useEffect(() => {
    if (isSelected) buttonRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [isSelected]);

  return (
    <TreeRow
      name={request.name}
      menu={[
        { label: "Rename", icon: Pencil, onSelect: () => actions.renameRequest(request) },
        { label: "Duplicate", icon: Copy, onSelect: () => actions.duplicateRequest(request) },
        {
          label: "Delete",
          icon: Trash2,
          onSelect: () => actions.deleteRequest(request),
          destructive: true,
        },
      ]}
    >
      <button
        ref={buttonRef}
        type="button"
        draggable
        onDragStart={(e) => startRequestDrag(e, request)}
        onClick={() => selectRequest(request.id)}
        aria-current={isSelected}
        className={cn(
          "flex flex-1 items-center gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors",
          isSelected ? "bg-accent font-medium" : "text-muted-foreground hover:text-foreground",
        )}
      >
        <span
          className="shrink-0 rounded px-1 py-0.5 text-[10px] font-bold leading-none"
          style={{ color: METHOD_COLORS[method as HttpMethod] || "#6b7280" }}
        >
          {method.substring(0, 3)}
        </span>
        <span className="whitespace-nowrap">{request.name}</span>
        {sending && <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-label="Sending" />}
      </button>
    </TreeRow>
  );
});

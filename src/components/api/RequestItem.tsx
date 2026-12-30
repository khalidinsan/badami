import { memo, useEffect, useRef } from "react";
import { Copy, Pencil, Trash2 } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { useApiStore } from "@/stores/apiStore";
import type { ApiRequestRow } from "@/types/db";
import { MethodBadge } from "./badges";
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
      selected={isSelected}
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
        title={request.name}
        className={cn(
          "flex min-w-0 flex-1 items-center gap-2 rounded-xl px-1.5 py-1.5 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring",
          isSelected && "font-semibold",
        )}
      >
        <span className="flex w-[50px] shrink-0">
          <MethodBadge method={method} short />
        </span>
        <span className="truncate">{request.name}</span>
        {sending && (
          <span className="ml-auto shrink-0 text-blue-ink" title="Sending">
            <Spinner className="size-3.5" />
            <span className="sr-only">Sending</span>
          </span>
        )}
      </button>
    </TreeRow>
  );
});

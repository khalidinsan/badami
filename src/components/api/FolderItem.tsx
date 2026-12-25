import { ChevronDown, ChevronRight, Folder, Pencil, Plus, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useApiStore } from "@/stores/apiStore";
import type { ApiFolderRow, ApiRequestRow } from "@/types/db";
import { RequestItem } from "./RequestItem";
import { TreeRow } from "./TreeRow";
import type { ApiTreeActions } from "./useApiTreeActions";
import { useRequestDrop } from "./useRequestDrop";

interface FolderItemProps {
  folder: ApiFolderRow;
  requests: ApiRequestRow[];
  /** Search results are always unfolded. */
  searching: boolean;
  actions: ApiTreeActions;
}

export function FolderItem({ folder, requests, searching, actions }: FolderItemProps) {
  const collapsed = useApiStore((s) => s.collapsed[folder.id] ?? false);
  const toggleCollapsed = useApiStore((s) => s.toggleCollapsed);
  const expanded = searching || !collapsed;
  const { isOver, dropProps } = useRequestDrop(folder.collection_id, (id) =>
    actions.moveRequest(id, folder.id),
  );

  return (
    <div {...dropProps}>
      <TreeRow
        name={folder.name}
        menu={[
          {
            label: "New Request",
            icon: Plus,
            onSelect: () => actions.addRequest(folder.collection_id, folder.id),
          },
          { label: "Rename", icon: Pencil, onSelect: () => actions.renameFolder(folder) },
          {
            label: "Delete",
            icon: Trash2,
            onSelect: () => actions.deleteFolder(folder),
            destructive: true,
          },
        ]}
      >
        <button
          type="button"
          onClick={() => toggleCollapsed(folder.id)}
          aria-expanded={expanded}
          className={cn(
            "flex flex-1 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground",
            isOver && "bg-[#007AFF]/10 ring-1 ring-[#007AFF]/30",
          )}
        >
          {expanded ? (
            <ChevronDown className="h-3 w-3 shrink-0" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0" />
          )}
          <Folder className="h-3.5 w-3.5 shrink-0 text-[#007AFF]/70" />
          <span className="whitespace-nowrap">{folder.name}</span>
          <span className="ml-auto pl-2 text-[10px] text-muted-foreground/50">
            {requests.length}
          </span>
        </button>
      </TreeRow>

      {expanded && (
        <div className="ml-3 space-y-0.5 border-l border-border/40 pl-2">
          {requests.map((request) => (
            <RequestItem key={request.id} request={request} actions={actions} />
          ))}
          {requests.length === 0 && (
            <p className="py-1 text-[10px] text-muted-foreground/50">No requests</p>
          )}
        </div>
      )}
    </div>
  );
}

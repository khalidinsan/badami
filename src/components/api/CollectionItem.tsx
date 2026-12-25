import { memo, useEffect, useRef } from "react";
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FolderOpen,
  FolderPlus,
  FolderSymlink,
  Pencil,
  Plus,
  Trash2,
  Variable,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useApiStore } from "@/stores/apiStore";
import type { ApiCollectionRow, ApiFolderRow, ApiRequestRow } from "@/types/db";
import { FolderItem } from "./FolderItem";
import { RequestItem } from "./RequestItem";
import { TreeRow, type MenuEntry } from "./TreeRow";
import type { ApiTreeActions } from "./useApiTreeActions";
import { useRequestDrop } from "./useRequestDrop";

interface CollectionItemProps {
  collection: ApiCollectionRow;
  folders: ApiFolderRow[];
  requests: ApiRequestRow[];
  /** Search results are always unfolded. */
  searching: boolean;
  /** Offer moving the collection to another project */
  assignable: boolean;
  actions: ApiTreeActions;
}

export const CollectionItem = memo(function CollectionItem({
  collection,
  folders,
  requests,
  searching,
  assignable,
  actions,
}: CollectionItemProps) {
  const collapsed = useApiStore((s) => s.collapsed[collection.id] ?? false);
  const toggleCollapsed = useApiStore((s) => s.toggleCollapsed);
  const isRevealed = useApiStore((s) => s.revealId === collection.id);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const expanded = searching || !collapsed;
  const { isOver, dropProps } = useRequestDrop(collection.id, (id) =>
    actions.moveRequest(id, null),
  );
  const rootRequests = requests.filter((r) => !r.folder_id);

  useEffect(() => {
    if (!isRevealed) return;
    buttonRef.current?.scrollIntoView({ block: "start", inline: "nearest" });
    buttonRef.current?.focus({ preventScroll: true });
    useApiStore.getState().reveal(null);
  }, [isRevealed]);

  const menu: MenuEntry[] = [
    {
      label: "New Request",
      icon: Plus,
      onSelect: () => actions.addRequest(collection.id, null),
    },
    { label: "New Folder", icon: FolderPlus, onSelect: () => actions.addFolder(collection) },
    "separator",
    { label: "Rename", icon: Pencil, onSelect: () => actions.renameCollection(collection) },
    { label: "Duplicate", icon: Copy, onSelect: () => actions.duplicateCollection(collection) },
    { label: "Export Postman", icon: Download, onSelect: () => actions.exportCollection(collection) },
    {
      label: "Collection Variables",
      icon: Variable,
      onSelect: () => actions.editVariables(collection),
    },
  ];
  if (assignable) {
    menu.push({
      label: "Assign to Project",
      icon: FolderSymlink,
      onSelect: () => actions.assignToProject(collection),
    });
  }
  menu.push("separator", {
    label: "Delete",
    icon: Trash2,
    onSelect: () => actions.deleteCollection(collection),
    destructive: true,
  });

  return (
    <div className="mb-1">
      <TreeRow name={collection.name} menu={menu}>
        <button
          ref={buttonRef}
          type="button"
          onClick={() => toggleCollapsed(collection.id)}
          aria-expanded={expanded}
          className="flex flex-1 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-semibold text-foreground"
        >
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          )}
          <FolderOpen className="h-4 w-4 shrink-0 text-[#007AFF]" />
          <span className="whitespace-nowrap">{collection.name}</span>
        </button>
      </TreeRow>

      {expanded && (
        <div className="ml-2 space-y-0.5 border-l border-border/40 pl-2">
          {folders.map((folder) => (
            <FolderItem
              key={folder.id}
              folder={folder}
              requests={requests.filter((r) => r.folder_id === folder.id)}
              searching={searching}
              actions={actions}
            />
          ))}

          {/* Requests that are in no folder */}
          <div
            {...dropProps}
            className={cn("rounded", isOver && "bg-[#007AFF]/10 ring-1 ring-[#007AFF]/30")}
          >
            {rootRequests.map((request) => (
              <RequestItem key={request.id} request={request} actions={actions} />
            ))}
            {folders.length === 0 && rootRequests.length === 0 && (
              <button
                type="button"
                onClick={() => actions.addRequest(collection.id, null)}
                className="px-2 py-2 text-[10px] text-muted-foreground transition-colors hover:text-foreground"
              >
                No requests yet. Add one
              </button>
            )}
            {folders.length > 0 && rootRequests.length === 0 && isOver && (
              <p className="px-2 py-1 text-[10px] text-muted-foreground">Move out of the folder</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
});

import { memo, useEffect, useRef } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ChevronRight,
  Copy,
  Download,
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
      label: "New request",
      icon: Plus,
      onSelect: () => actions.addRequest(collection.id, null),
    },
    { label: "New folder", icon: FolderPlus, onSelect: () => actions.addFolder(collection) },
    "separator",
    { label: "Rename", icon: Pencil, onSelect: () => actions.renameCollection(collection) },
    { label: "Duplicate", icon: Copy, onSelect: () => actions.duplicateCollection(collection) },
    { label: "Export for Postman", icon: Download, onSelect: () => actions.exportCollection(collection) },
    {
      label: "Collection variables",
      icon: Variable,
      onSelect: () => actions.editVariables(collection),
    },
  ];
  if (assignable) {
    menu.push({
      label: "Assign to project",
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
          title={collection.name}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-xl px-1.5 py-1.5 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRight
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
              expanded && "rotate-90",
            )}
          />
          <span className="truncate font-display">{collection.name}</span>
        </button>
      </TreeRow>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.16, ease: "easeOut" }}
            className="space-y-0.5 pl-2"
          >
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
              className={cn("space-y-0.5 rounded-xl", isOver && "bg-blue-soft ring-1 ring-primary/40")}
            >
              {rootRequests.map((request) => (
                <RequestItem key={request.id} request={request} actions={actions} />
              ))}
              {folders.length === 0 && rootRequests.length === 0 && (
                <p className="px-2 py-1.5 text-xs text-muted-foreground">
                  No requests yet.{" "}
                  <button
                    type="button"
                    onClick={() => actions.addRequest(collection.id, null)}
                    className="font-semibold text-blue-ink hover:underline"
                  >
                    Add one
                  </button>
                </p>
              )}
              {/* Always there, so a request can be dragged out of its folder. */}
              {folders.length > 0 && rootRequests.length === 0 && (
                <p className={cn("px-2 text-xs text-blue-ink", isOver ? "py-1.5" : "h-2")}>
                  {isOver && "Move out of the folder"}
                </p>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});

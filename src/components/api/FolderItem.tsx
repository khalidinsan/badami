import { useContext } from "react";
import { AnimatePresence } from "framer-motion";
import { ChevronRight, Folder, Pencil, Plus, Trash2 } from "lucide-react";
import { Collapse, ListRow } from "@/components/ui/motion";
import { cn } from "@/lib/utils";
import { useApiStore } from "@/stores/apiStore";
import type { ApiFolderRow, ApiRequestRow } from "@/types/db";
import { RequestItem } from "./RequestItem";
import { RenamingContext, TreeRow } from "./TreeRow";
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
  const { rename } = useContext(RenamingContext);
  const expanded = searching || !collapsed;
  const { isOver, dropProps } = useRequestDrop(folder.collection_id, (id) =>
    actions.moveRequest(id, folder.id),
  );

  return (
    <div {...dropProps}>
      <TreeRow
        id={folder.id}
        name={folder.name}
        nameLabel="Folder name"
        onRename={(name) => actions.renameFolder(folder, name)}
        lead={<Folder className="size-4 shrink-0 text-ink-2" />}
        menu={() => ({
          header: {
            lead: Folder,
            title: folder.name,
            subtitle: `${requests.length} ${requests.length === 1 ? "request" : "requests"}`,
          },
          groups: [
            {
              items: [
                {
                  label: "New request",
                  icon: Plus,
                  onSelect: () => void actions.addRequest(folder.collection_id, folder.id),
                },
                { label: "Rename", icon: Pencil, takesFocus: true, onSelect: () => rename(folder.id) },
              ],
            },
          ],
          danger: [{ label: "Delete", icon: Trash2, onSelect: () => void actions.deleteFolder(folder) }],
        })}
      >
        <button
          type="button"
          onClick={() => toggleCollapsed(folder.id)}
          aria-expanded={expanded}
          className={cn(
            "flex min-w-0 flex-1 items-center gap-1.5 rounded-xl px-1.5 py-1.5 text-[13px] font-semibold transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
            isOver && "bg-blue-soft ring-1 ring-primary/40",
          )}
        >
          <ChevronRight
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 ease-out-quint",
              expanded && "rotate-90",
            )}
          />
          <span className="truncate" title={folder.name}>
            {folder.name}
          </span>
          <span className="ml-auto pl-2 text-[11px] font-medium text-muted-foreground tabular-nums">
            {requests.length}
          </span>
        </button>
      </TreeRow>

      <Collapse open={expanded}>
        <div className="space-y-0.5 pb-1 pl-2">
          <AnimatePresence initial={false}>
            {requests.map((request) => (
              <ListRow key={request.id}>
                <RequestItem request={request} actions={actions} />
              </ListRow>
            ))}
          </AnimatePresence>
          {requests.length === 0 && (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">
              No requests. Drag one here, or add one from the menu.
            </p>
          )}
        </div>
      </Collapse>
    </div>
  );
}

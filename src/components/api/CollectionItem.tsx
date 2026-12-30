import { memo, useContext, useEffect, useRef, useState } from "react";
import { AnimatePresence } from "framer-motion";
import {
  Braces,
  ChevronRight,
  Copy,
  FolderPlus,
  FolderSymlink,
  Layers,
  Minus,
  Pencil,
  Plus,
  Share,
  Trash2,
} from "lucide-react";
import { ProjectPlate } from "@/components/projects/ProjectCard";
import type { MenuDef } from "@/components/ui/menu";
import { Collapse, ListRow } from "@/components/ui/motion";
import { Plate } from "@/components/ui/plate";
import { useProjectStore } from "@/stores/projectStore";
import { cn } from "@/lib/utils";
import { useApiStore } from "@/stores/apiStore";
import type { ApiCollectionRow, ApiFolderRow, ApiRequestRow } from "@/types/db";
import { FolderItem } from "./FolderItem";
import { RequestItem } from "./RequestItem";
import { RenamingContext, TreeRow } from "./TreeRow";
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
  const { rename } = useContext(RenamingContext);
  const expanded = searching || !collapsed;
  /** Just made or found */
  const [lit, setLit] = useState(false);
  const { isOver, dropProps } = useRequestDrop(collection.id, (id) =>
    actions.moveRequest(id, null),
  );
  const rootRequests = requests.filter((r) => !r.folder_id);

  useEffect(() => {
    if (!isRevealed) return;
    buttonRef.current?.scrollIntoView({ block: "start", inline: "nearest" });
    buttonRef.current?.focus({ preventScroll: true });
    useApiStore.getState().reveal(null);
    setLit(true);
  }, [isRevealed]);

  const menu = (): MenuDef => {
    const { projects } = useProjectStore.getState();
    const project = projects.find((p) => p.id === collection.project_id);
    return {
      header: {
        lead: Layers,
        title: collection.name,
        subtitle: `${requests.length} ${requests.length === 1 ? "request" : "requests"}${project ? `, in ${project.name}` : ""}`,
      },
      tiles: [
        { label: "New request", icon: Plus, onSelect: () => void actions.addRequest(collection.id, null) },
        { label: "New folder", icon: FolderPlus, onSelect: () => actions.addFolder(collection) },
        { label: "Export", icon: Share, onSelect: () => void actions.exportCollection(collection) },
      ],
      groups: [
        {
          items: [
            { label: "Rename", icon: Pencil, takesFocus: true, onSelect: () => rename(collection.id) },
            { label: "Duplicate", icon: Copy, onSelect: () => void actions.duplicateCollection(collection) },
            { label: "Collection variables", icon: Braces, onSelect: () => actions.editVariables(collection) },
            assignable && {
              label: "Assign to project",
              icon: FolderSymlink,
              groups: [
                {
                  items: [
                    {
                      label: "No project",
                      icon: <Plate icon={Minus} tone="neutral" className="size-6 rounded-lg" />,
                      checked: !collection.project_id,
                      onSelect: () => void actions.assignToProject(collection, null),
                    },
                  ],
                },
                {
                  items: projects.map((p) => ({
                    label: p.name,
                    icon: <ProjectPlate icon={p.icon} color={p.color} className="size-6 rounded-lg" />,
                    checked: p.id === collection.project_id,
                    onSelect: () => void actions.assignToProject(collection, p.id),
                  })),
                },
              ],
            },
          ],
        },
      ],
      danger: [{ label: "Delete", icon: Trash2, onSelect: () => void actions.deleteCollection(collection) }],
    };
  };

  return (
    <div className={cn("mb-1 rounded-xl", lit && "motion-glow")} onAnimationEnd={(e) => e.target === e.currentTarget && setLit(false)}>
      <TreeRow
        id={collection.id}
        name={collection.name}
        nameLabel="Collection name"
        menu={menu}
        onRename={(name) => actions.renameCollection(collection, name)}
        lead={<Layers className="size-4 shrink-0 text-ink-2" />}
      >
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
              "size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 ease-out-quint",
              expanded && "rotate-90",
            )}
          />
          <span className="truncate font-display">{collection.name}</span>
          <span className="ml-auto pl-2 font-sans text-[11px] font-medium text-muted-foreground tabular-nums">
            {requests.length}
          </span>
        </button>
      </TreeRow>

      <Collapse open={expanded}>
        <div className="space-y-0.5 pl-2">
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
              <AnimatePresence initial={false}>
                {rootRequests.map((request) => (
                  <ListRow key={request.id}>
                    <RequestItem request={request} actions={actions} />
                  </ListRow>
                ))}
              </AnimatePresence>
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
        </div>
      </Collapse>
    </div>
  );
});

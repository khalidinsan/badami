import { Archive, ArchiveRestore, ExternalLink, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ContextMenuContent } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { MenuDef } from "@/components/ui/menu";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { ProjectRow } from "@/types/db";
import { ProjectPlate } from "./ProjectCard";
import { projectStatus } from "./projectStatus";

/** The menu of a right click. Goes into a `ContextMenu`. */
export function ActionContextMenu({ menu }: { menu: () => MenuDef }) {
  return <ContextMenuContent className="w-56" menu={menu} />;
}

/** The same menu behind a visible button. */
export function ActionMenuButton({
  label,
  menu,
  className,
}: {
  label: string;
  menu: () => MenuDef;
  className?: string;
}) {
  return (
    <DropdownMenu>
      <Tip label="More actions">
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={label} className={cn("aria-expanded:bg-track", className)}>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="end" className="w-56" menu={menu} />
    </DropdownMenu>
  );
}

export function projectMenu(
  project: ProjectRow,
  {
    openTasks,
    onOpen,
    onEdit,
    onArchive,
    onDelete,
  }: {
    /** Left out until it is known */
    openTasks?: number;
    /** Left out where the project is open */
    onOpen?: () => void;
    onEdit: () => void;
    /** Archive it, or restore it when it is archived */
    onArchive: () => void;
    onDelete: () => void;
  },
): MenuDef {
  const status = projectStatus(project.status).label;
  return {
    header: {
      lead: <ProjectPlate icon={project.icon} color={project.color} className="size-8 rounded-[10px]" />,
      title: project.name,
      subtitle: openTasks ? `${status}, ${openTasks} open ${openTasks === 1 ? "task" : "tasks"}` : status,
    },
    groups: [
      {
        items: [
          onOpen && { label: "Open", icon: ExternalLink, onSelect: onOpen },
          { label: "Edit", icon: Pencil, takesFocus: true, onSelect: onEdit },
          project.status === "archived"
            ? { label: "Restore", icon: ArchiveRestore, onSelect: onArchive }
            : { label: "Archive", icon: Archive, onSelect: onArchive },
        ],
      },
    ],
    danger: [{ label: "Delete project", icon: Trash2, onSelect: onDelete }],
  };
}

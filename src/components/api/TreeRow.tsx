import { createContext, useContext, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { InlineNameForm } from "@/components/database/InlineNameForm";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { MenuDef } from "@/components/ui/menu";
import { cn } from "@/lib/utils";

/** The one item of the tree whose name is being typed */
export const RenamingContext = createContext<{
  id: string | null;
  rename: (id: string | null) => void;
}>({ id: null, rename: () => {} });

interface TreeRowProps {
  id: string;
  /** Name of the item */
  name: string;
  /** "Request name", for the field that renames it */
  nameLabel: string;
  menu: () => MenuDef;
  selected?: boolean;
  /** False when it wasn't saved */
  onRename: (name: string) => Promise<boolean>;
  /** Stays in front of the field while the item is renamed */
  lead?: ReactNode;
  children: ReactNode;
}

/** A sidebar row with the same menu on right-click and behind its "..." button. */
export function TreeRow({ id, name, nameLabel, menu, selected, onRename, lead, children }: TreeRowProps) {
  const renaming = useContext(RenamingContext);
  if (renaming.id === id) {
    return (
      <div className="flex items-center gap-1.5 rounded-xl bg-well py-0.5 pr-1 pl-1.5">
        {lead}
        <InlineNameForm
          label={nameLabel}
          submitLabel="Rename"
          initial={name}
          onSubmit={async (next) => {
            if (await onRename(next)) renaming.rename(null);
          }}
          onCancel={() => renaming.rename(null)}
        />
      </div>
    );
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          onDoubleClick={() => renaming.rename(id)}
          className={cn(
            "group/row flex items-center rounded-xl transition-colors",
            selected ? "bg-blue-soft" : "hover:bg-well",
          )}
        >
          {children}
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`Actions for ${name}`}
                onDoubleClick={(e) => e.stopPropagation()}
                className="mr-1.5 grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground opacity-0 transition-[opacity,background-color] outline-none hover:bg-track hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-focus-within/row:opacity-100 group-hover/row:opacity-100 data-[state=open]:bg-track data-[state=open]:opacity-100"
              >
                <MoreHorizontal className="size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" menu={menu} />
          </DropdownMenu>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent menu={menu} />
    </ContextMenu>
  );
}

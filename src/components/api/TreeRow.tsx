import type { ComponentType, ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

export type MenuEntry =
  | {
      label: string;
      icon: ComponentType<{ className?: string }>;
      onSelect: () => void;
      destructive?: boolean;
    }
  | "separator";

interface TreeRowProps {
  /** Name of the item, for the menu button */
  name: string;
  menu: MenuEntry[];
  selected?: boolean;
  children: ReactNode;
}

/** A sidebar row with the same menu on right-click and behind its "..." button. */
export function TreeRow({ name, menu, selected, children }: TreeRowProps) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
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
                className="mr-1.5 grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground opacity-0 transition-[opacity,background-color] outline-none hover:bg-track hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-focus-within/row:opacity-100 group-hover/row:opacity-100 data-[state=open]:opacity-100"
              >
                <MoreHorizontal className="h-3.5 w-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {menu.map((entry, i) =>
                entry === "separator" ? (
                  <DropdownMenuSeparator key={i} />
                ) : (
                  <DropdownMenuItem
                    key={i}
                    variant={entry.destructive ? "destructive" : "default"}
                    onSelect={entry.onSelect}
                  >
                    <entry.icon />
                    {entry.label}
                  </DropdownMenuItem>
                ),
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        {menu.map((entry, i) =>
          entry === "separator" ? (
            <ContextMenuSeparator key={i} />
          ) : (
            <ContextMenuItem
              key={i}
              variant={entry.destructive ? "destructive" : "default"}
              onSelect={entry.onSelect}
            >
              <entry.icon />
              {entry.label}
            </ContextMenuItem>
          ),
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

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
  children: ReactNode;
}

/** A sidebar row with the same menu on right-click and behind its "..." button. */
export function TreeRow({ name, menu, children }: TreeRowProps) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div className="group/row flex items-center rounded-md transition-colors hover:bg-accent">
          {children}
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`Actions for ${name}`}
                className="sticky right-0 mr-1 shrink-0 rounded bg-accent p-0.5 text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-focus-within/row:opacity-100 group-hover/row:opacity-100 data-[state=open]:opacity-100"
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
                    className="text-xs"
                    variant={entry.destructive ? "destructive" : "default"}
                    onSelect={entry.onSelect}
                  >
                    <entry.icon className="size-3" />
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

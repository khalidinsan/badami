import { Fragment, type ComponentType } from "react";
import { MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ContextMenuContent, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export interface MenuAction {
  label: string;
  icon: ComponentType<{ className?: string }>;
  run: () => void;
  /** Shown in red, below a line */
  destructive?: boolean;
}

/** The menu of a right click. Goes into a `ContextMenu`. */
export function ActionContextMenu({ actions }: { actions: MenuAction[] }) {
  return (
    <ContextMenuContent>
      {actions.map(({ label, icon: Icon, run, destructive }) => (
        <Fragment key={label}>
          {destructive && <ContextMenuSeparator />}
          <ContextMenuItem variant={destructive ? "destructive" : "default"} onClick={run}>
            <Icon /> {label}
          </ContextMenuItem>
        </Fragment>
      ))}
    </ContextMenuContent>
  );
}

/** The same actions behind a visible button. */
export function ActionMenuButton({
  label,
  actions,
  className,
}: {
  label: string;
  actions: MenuAction[];
  className?: string;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={label} title={label} className={className}>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {actions.map(({ label, icon: Icon, run, destructive }) => (
          <Fragment key={label}>
            {destructive && <DropdownMenuSeparator />}
            <DropdownMenuItem variant={destructive ? "destructive" : "default"} onClick={run}>
              <Icon /> {label}
            </DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

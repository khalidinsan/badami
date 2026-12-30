import { Fragment, useRef, type ReactNode } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { MenuAction } from "./fileMenus";

export function MenuItems({ groups }: { groups: MenuAction[][] }) {
  return groups.map((group, i) => (
    <Fragment key={i}>
      {i > 0 && <DropdownMenuSeparator />}
      {group.map(({ label, icon: Icon, run, shortcut, destructive, disabled }) => (
        <DropdownMenuItem
          key={label}
          variant={destructive ? "destructive" : "default"}
          disabled={disabled}
          onSelect={run}
        >
          <Icon />
          {label}
          {shortcut && <DropdownMenuShortcut className="pl-6">{shortcut}</DropdownMenuShortcut>}
        </DropdownMenuItem>
      ))}
    </Fragment>
  ));
}

/** The one menu of the list, at the pointer or beside the row. */
export function FileMenu({
  at,
  groups,
  onClose,
  onClosed,
}: {
  at: { x: number; y: number } | null;
  groups: MenuAction[][];
  onClose: () => void;
  /** Take the focus back */
  onClosed: () => void;
}) {
  // It stays where it was while it fades out.
  const place = useRef({ x: 0, y: 0 });
  if (at) place.current = at;
  return (
    <DropdownMenu open={at !== null} onOpenChange={(open) => !open && onClose()}>
      <DropdownMenuTrigger asChild>
        <span aria-hidden className="pointer-events-none fixed size-0" style={{ left: place.current.x, top: place.current.y }} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        sideOffset={2}
        className="min-w-52"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          onClosed();
        }}
      >
        <MenuItems groups={groups} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A button of the toolbar with a menu */
export function MenuButton({
  children,
  groups,
  onClosed,
}: {
  children: ReactNode;
  groups: MenuAction[][];
  onClosed: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="min-w-52"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          onClosed();
        }}
      >
        <MenuItems groups={groups} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

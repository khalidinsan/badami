import { useRef, type ReactNode } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { MenuDef } from "@/components/ui/menu";
import { Tip } from "@/components/ui/tooltip";

/** One menu for many things, at the pointer or beside what it is about. */
export function FileMenu({
  at,
  menu,
  console,
  onClose,
  onClosed,
}: {
  at: { x: number; y: number } | null;
  menu: () => MenuDef;
  /** Dark, for over the text of an editor */
  console?: boolean;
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
        console={console}
        className="min-w-60"
        menu={menu}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          onClosed();
        }}
      />
    </DropdownMenu>
  );
}

/** A button of the toolbar with a menu */
export function MenuButton({
  children,
  tip,
  menu,
  onClosed,
}: {
  children: ReactNode;
  /** For a button without words */
  tip?: string;
  menu: () => MenuDef;
  onClosed: () => void;
}) {
  // The content keeps the function it opened with. Switches in an open menu have to follow.
  const latest = useRef(menu);
  latest.current = menu;
  const trigger = <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>;
  return (
    <DropdownMenu>
      {tip ? <Tip label={tip}>{trigger}</Tip> : trigger}
      <DropdownMenuContent
        align="end"
        className="min-w-56"
        menu={() => latest.current()}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          onClosed();
        }}
      />
    </DropdownMenu>
  );
}

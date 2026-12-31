import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { popupSurface } from "@/components/ui/menu";
import { cn } from "@/lib/utils";
import { MenuRoomContext } from "./menuRoom";

const GAP = 10;
const EDGE = 8;

/**
 * A menu at a place in the text. It is above the whole window, so no card, drawer, or small
 * scroll area cuts it off. Below the line, or above it when there is more room.
 */
export function FloatingBox({
  rect,
  width,
  room,
  className,
  children,
  ...props
}: {
  /** Where the line or block is now, or null when it is gone */
  rect: () => DOMRect | null | undefined;
  width: number;
  /** The height it needs to open below */
  room: number;
} & Omit<React.ComponentProps<"div">, "children"> & { children: ReactNode }) {
  const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number; maxHeight: number } | null>(null);

  const askRoom = useContext(MenuRoomContext);
  const asked = useRef(0);
  useEffect(() => {
    if (asked.current) askRoom(asked.current);
    return () => askRoom(null);
  }, [askRoom]);

  // On every render: the text above it can move the line
  useLayoutEffect(() => {
    const update = () => {
      const line = rect();
      if (!line) return;
      const needed = Math.ceil(line.bottom + GAP + room + EDGE);
      if (needed !== asked.current) {
        asked.current = needed;
        askRoom(needed);
      }
      const below = window.innerHeight - line.bottom - GAP - EDGE;
      const above = line.top - GAP - EDGE;
      const isAbove = below < room && above > below;
      const next = {
        left: Math.max(
          EDGE,
          Math.min(line.left, window.innerWidth - Math.min(width, window.innerWidth - 2 * EDGE) - EDGE),
        ),
        ...(isAbove ? { bottom: window.innerHeight - line.top + GAP } : { top: line.bottom + GAP }),
        maxHeight: Math.max(isAbove ? above : below, 120),
      };
      setPlace((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
    };
    update();
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  });

  return createPortal(
    <div
      {...props}
      data-state="open"
      data-side={place?.bottom === undefined ? "bottom" : "top"}
      style={{ ...place, width, opacity: place ? undefined : 0 }}
      className={cn(
        popupSurface(),
        "motion-popup fixed z-[60] flex max-w-[calc(100vw-16px)] flex-col overflow-hidden p-1.5",
        place?.bottom === undefined ? "origin-top-left" : "origin-bottom-left",
        className,
      )}
    >
      {children}
    </div>,
    document.body,
  );
}

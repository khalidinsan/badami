import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export type IdeMenuItem =
  | { label: string; onSelect: () => void; destructive?: boolean }
  | "separator";

interface Props {
  x: number;
  y: number;
  items: IdeMenuItem[];
  onClose: () => void;
}

/** Context menu of the IDE, opened at the pointer. */
export function IdeMenu({ x, y, items, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const { width, height } = ref.current!.getBoundingClientRect();
    setPosition({
      left: Math.max(4, Math.min(x, window.innerWidth - width - 4)),
      top: Math.max(4, Math.min(y, window.innerHeight - height - 4)),
    });
  }, [x, y]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close.current();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  return (
    <div
      ref={ref}
      role="menu"
      className="glass fixed z-[300] min-w-[9rem] animate-in rounded-2xl p-1.5 fade-in-0 zoom-in-95"
      style={position}
    >
      {items.map((item, i) =>
        item === "separator" ? (
          <div key={i} className="-mx-1 my-1 h-px bg-border" />
        ) : (
          <button
            key={item.label}
            role="menuitem"
            className={cn(
              "w-full rounded-lg px-2 py-1.5 text-left text-[13px] outline-none transition-colors",
              item.destructive
                ? "text-danger-ink hover:bg-danger-soft focus-visible:bg-danger-soft"
                : "hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent",
            )}
            onClick={() => {
              onClose();
              item.onSelect();
            }}
          >
            {item.label}
          </button>
        ),
      )}
    </div>
  );
}

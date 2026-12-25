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
      className="fixed z-[300] rounded border border-[#454545] bg-[#252526] py-1 shadow-lg"
      style={position}
    >
      {items.map((item, i) =>
        item === "separator" ? (
          <div key={i} className="my-0.5 h-px bg-[#454545]" />
        ) : (
          <button
            key={item.label}
            role="menuitem"
            className={cn(
              "w-full px-3 py-1 text-left text-xs hover:bg-[#37373d]",
              item.destructive ? "text-[#e55]" : "text-[#ccc]",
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

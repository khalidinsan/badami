import { useRef, type PointerEvent } from "react";
import { cn } from "@/lib/utils";
import type { Divider } from "./panes";

const percent = (fraction: number) => `${fraction * 100}%`;

/** The line between two panes. Drag it, use the arrow keys, or double-click for equal halves. */
export function PaneDivider({
  divider: { direction, ratio, box },
  onChange,
}: {
  divider: Divider;
  onChange: (ratio: number) => void;
}) {
  const vertical = direction === "right";
  const area = useRef<DOMRect | null>(null);
  const move = (e: PointerEvent) => {
    const whole = area.current;
    if (!whole) return;
    onChange(
      vertical
        ? ((e.clientX - whole.left) / whole.width - box.x) / box.width
        : ((e.clientY - whole.top) / whole.height - box.y) / box.height,
    );
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation={vertical ? "vertical" : "horizontal"}
      aria-label="Resize the panes"
      aria-valuenow={Math.round(ratio * 100)}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        area.current = e.currentTarget.parentElement!.getBoundingClientRect();
      }}
      onPointerMove={move}
      onLostPointerCapture={() => (area.current = null)}
      onDoubleClick={() => onChange(0.5)}
      onKeyDown={(e) => {
        const step = { ArrowLeft: -0.05, ArrowUp: -0.05, ArrowRight: 0.05, ArrowDown: 0.05 }[e.key];
        if (!step || e.metaKey || e.ctrlKey || e.altKey) return;
        e.preventDefault();
        onChange(ratio + step);
      }}
      style={
        vertical
          ? { left: percent(box.x + box.width * ratio), top: percent(box.y), height: percent(box.height) }
          : { top: percent(box.y + box.height * ratio), left: percent(box.x), width: percent(box.width) }
      }
      className={cn(
        "group absolute z-20 touch-none outline-none",
        vertical ? "w-2 -translate-x-1 cursor-col-resize" : "h-2 -translate-y-1 cursor-row-resize",
      )}
    >
      <span
        className={cn(
          "absolute bg-white/14 transition-colors duration-150 group-hover:bg-[#8fb4ff] group-focus-visible:bg-[#8fb4ff] group-active:bg-[#8fb4ff]",
          vertical ? "inset-y-0 left-[3.5px] w-px" : "inset-x-0 top-[3.5px] h-px",
        )}
      />
    </div>
  );
}

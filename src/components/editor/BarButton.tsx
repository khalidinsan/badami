import type { ComponentProps, ComponentType } from "react";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** An icon in one of the bars of the editor */
export function BarButton({
  label,
  keys,
  icon: Icon,
  active,
  danger,
  className,
  children,
  ...props
}: Omit<ComponentProps<"button">, "aria-label"> & {
  label: string;
  /** The shortcut that does the same */
  keys?: string;
  icon?: ComponentType<{ className?: string }>;
  /** Leave it out for a button that inserts or opens something */
  active?: boolean;
  danger?: boolean;
}) {
  return (
    <Tip label={label} keys={keys} side="top">
      <button
        type="button"
        aria-label={label}
        aria-pressed={active}
        {...props}
        className={cn(
          "press grid h-8 min-w-8 shrink-0 place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 [&_svg]:size-[17px]",
          active
            ? "bg-blue-soft text-blue-ink"
            : danger
              ? "text-danger-ink hover:bg-danger-soft"
              : "text-ink-2 hover:bg-track hover:text-foreground aria-expanded:bg-track",
          className,
        )}
      >
        {Icon && <Icon />}
        {children}
      </button>
    </Tip>
  );
}

export const BarLine = () => <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-border" />;

/** For `note-fade-x`: fades the ends of a bar while there is more in that direction */
export function watchSideEdges(node: HTMLElement | null) {
  if (!node) return;
  const update = () => {
    node.toggleAttribute("data-more-left", node.scrollLeft > 1);
    node.toggleAttribute("data-more-right", node.scrollWidth - node.clientWidth - node.scrollLeft > 1);
  };
  update();
  node.addEventListener("scroll", update, { passive: true });
  const sizes = new ResizeObserver(update);
  sizes.observe(node);
  return () => {
    node.removeEventListener("scroll", update);
    sizes.disconnect();
  };
}

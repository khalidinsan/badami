import { useRef, useState, type ComponentProps, type ReactNode } from "react";
import { ChevronDown, type LucideIcon } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { MenuGroup } from "@/components/ui/menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/** One property of a task: its name on the left, the value on the right. */
export function PropertyRow({
  icon: Icon,
  label,
  children,
}: {
  icon: LucideIcon;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start gap-2">
      <span className="flex h-8 w-24 shrink-0 items-center gap-2 text-[13px] text-muted-foreground">
        <Icon className="size-4 shrink-0" />
        {label}
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/**
 * How a value looks that opens its picker.
 * row: plain text until it is pointed at. chip: on its own, small.
 */
export type ValueLook = "row" | "chip";

export function ValueButton({
  look = "row",
  arrow = look === "row",
  isEmpty,
  className,
  children,
  ...props
}: ComponentProps<"button"> & {
  look?: ValueLook;
  arrow?: boolean;
  isEmpty?: boolean;
}) {
  return (
    <button
      type="button"
      className={cn(
        "group/value press flex min-w-0 items-center text-left font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:shrink-0",
        look === "row"
          ? "min-h-8 w-full gap-2 rounded-[10px] px-2 text-[13px] hover:bg-well aria-expanded:bg-well [&_svg]:size-4"
          : "h-7 max-w-full gap-1.5 rounded-full bg-well px-2.5 text-xs text-ink-2 hover:bg-track aria-expanded:bg-track [&_svg]:size-3.5",
        isEmpty && "text-muted-foreground",
        className,
      )}
      {...props}
    >
      {children}
      {arrow && (
        <ChevronDown className="ml-auto size-3.5! text-ink-2 opacity-0 transition-[opacity,rotate] duration-200 group-hover/value:opacity-100 group-focus-visible/value:opacity-100 group-aria-expanded/value:rotate-180 group-aria-expanded/value:opacity-100" />
      )}
    </button>
  );
}

type ValueProps = {
  look?: ValueLook;
  arrow?: boolean;
  /** Name of the property, for screen readers */
  label: string;
  isEmpty?: boolean;
  className?: string;
  /** What is set now */
  children: ReactNode;
};

/** A value that is chosen from a list */
export function ValueMenu({
  groups,
  label,
  ...button
}: ValueProps & { groups: () => MenuGroup[] }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <ValueButton {...button} aria-label={label} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-56"
        menu={() => ({ groups: groups() })}
      />
    </DropdownMenu>
  );
}

/** A value with a picker of its own */
export function ValuePopover({
  picker,
  label,
  focus,
  height,
  ...button
}: ValueProps & {
  /** How much the picker needs. In a low window, without that room, it goes to the middle. */
  height: number;
  picker: (close: () => void) => ReactNode;
  /** Selector of what gets the focus, when it isn't the first */
  focus?: string;
}) {
  const [open, setOpen] = useState(false);
  const [centered, setCentered] = useState(false);
  const field = useRef<HTMLButtonElement>(null);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          const { top, bottom } = field.current!.getBoundingClientRect();
          setCentered(Math.max(top, window.innerHeight - bottom) < height + 14);
        }
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <ValueButton {...button} ref={field} aria-label={label} />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className={cn("w-auto p-1.5", centered && "popup-centered")}
        onOpenAutoFocus={(e) => {
          const target =
            focus &&
            (e.currentTarget as HTMLElement).querySelector<HTMLElement>(focus);
          if (!target) return;
          e.preventDefault();
          target.focus();
        }}
      >
        {picker(() => setOpen(false))}
      </PopoverContent>
    </Popover>
  );
}

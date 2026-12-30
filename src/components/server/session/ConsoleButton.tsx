import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A round icon button on the dark terminal */
export function ConsoleButton({
  label,
  title = label,
  pressed,
  small,
  disabled,
  onClick,
  children,
}: {
  label: string;
  title?: string;
  pressed?: boolean;
  small?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      aria-disabled={disabled}
      title={title}
      onClick={() => !disabled && onClick()}
      className={cn(
        "grid shrink-0 place-items-center rounded-full text-[#a9b8dd] outline-none transition-[color,background-color,transform] duration-150 hover:bg-white/12 hover:text-white focus-visible:ring-2 focus-visible:ring-ring active:scale-95 aria-disabled:opacity-45 aria-disabled:hover:bg-transparent aria-disabled:active:scale-100 [&_svg]:size-3.5",
        small ? "size-5 [&_svg]:size-3" : "size-7",
        pressed && "bg-white/15 text-white",
      )}
    >
      {children}
    </button>
  );
}

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Pick one of a few things that have a picture. Arrow keys move and choose. */
export function ChoiceTiles<T extends string>({
  label,
  value,
  onChange,
  options,
  disabled,
  className,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string; lead: ReactNode; sub?: string }[];
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn("grid auto-cols-fr grid-flow-col gap-2", className)}
      onKeyDown={(e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!step || disabled) return;
        e.preventDefault();
        const at = options.findIndex((o) => o.value === value);
        const next = (at + step + options.length) % options.length;
        onChange(options[next].value);
        e.currentTarget.querySelectorAll("button")[next].focus();
      }}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            className={cn(
              "press flex min-w-0 flex-col items-center justify-center gap-1.5 rounded-2xl px-2 py-2.5 text-xs font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
              selected ? "bg-blue-soft text-blue-ink shadow-[inset_0_0_0_1.5px_var(--color-primary)]" : "bg-well text-ink-2 hover:bg-track",
            )}
          >
            {option.lead}
            <span className="max-w-full truncate">{option.label}</span>
            {option.sub && <span className="max-w-full truncate font-normal text-muted-foreground">{option.sub}</span>}
          </button>
        );
      })}
    </div>
  );
}

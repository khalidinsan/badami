import { useId, type ReactNode } from "react";
import { motion } from "framer-motion";
import { GLIDE } from "@/components/ui/motion";
import { cn } from "@/lib/utils";

interface SegmentedProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: ReactNode; disabled?: boolean }[];
  /** What is being chosen, for screen readers */
  label: string;
  className?: string;
}

/** Pick one of a few views or options. The selection slides to the new one. */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  className,
}: SegmentedProps<T>) {
  const id = useId();
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn(
        "elev-card inline-flex h-[34px] shrink-0 items-center rounded-full bg-card p-[3px]",
        className,
      )}
      onKeyDown={(e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const usable = options.filter((o) => !o.disabled);
        const at = usable.findIndex((o) => o.value === value);
        const next = usable[(at + step + usable.length) % usable.length];
        onChange(next.value);
        e.currentTarget.querySelector<HTMLElement>(`[data-value="${CSS.escape(next.value)}"]`)?.focus();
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
            data-value={option.value}
            tabIndex={selected ? 0 : -1}
            disabled={option.disabled}
            onClick={() => onChange(option.value)}
            className={cn(
              "relative inline-flex h-7 items-center rounded-full px-3.5 text-[13px] whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40",
              selected ? "font-semibold text-blue-ink" : "font-medium text-ink-2 hover:text-foreground",
            )}
          >
            {selected && (
              <motion.span
                layoutId={id}
                layoutDependency={value}
                className="absolute inset-0 rounded-full bg-blue-soft"
                transition={GLIDE}
              />
            )}
            <span className="relative inline-flex items-center gap-1.5">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}

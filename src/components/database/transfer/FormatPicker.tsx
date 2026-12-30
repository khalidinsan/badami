import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export function FormatPicker<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: readonly { value: T; label: string; icon: LucideIcon }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-medium text-muted-foreground">Format</p>
      <div className="flex gap-2">
        {options.map(({ value: option, label, icon: Icon }) => (
          <button
            key={option}
            type="button"
            aria-pressed={value === option}
            onClick={() => onChange(option)}
            className={cn(
              "flex flex-1 items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-[13px] font-medium transition-[color,background-color,transform] duration-150 active:scale-[0.97]",
              value === option
                ? "bg-blue-soft font-semibold text-blue-ink"
                : "bg-well text-ink-2 hover:bg-track",
            )}
          >
            <Icon className="size-4" />
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

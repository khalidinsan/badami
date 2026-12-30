import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

/** Where the user is in a short setup. `current` counts from 0. */
export function Steps({ steps, current, label }: { steps: string[]; current: number; label: string }) {
  return (
    <ol aria-label={label} className="flex flex-wrap items-center gap-x-5 gap-y-2">
      {steps.map((step, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <li
            key={step}
            aria-current={active ? "step" : undefined}
            className={cn(
              "flex items-center gap-2 text-[13px]",
              active ? "font-semibold" : "text-muted-foreground",
            )}
          >
            <span
              className={cn(
                "grid size-[22px] shrink-0 place-items-center rounded-full text-xs font-semibold transition-colors duration-150",
                done && "bg-success text-white",
                active && "bg-blue-soft text-blue-ink",
                !done && !active && "bg-track text-ink-2",
              )}
            >
              {done ? <Check className="size-3" strokeWidth={3} /> : i + 1}
            </span>
            {step}
            {done && <span className="sr-only">, done</span>}
          </li>
        );
      })}
    </ol>
  );
}

import { Fragment } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

/** Where the user is in a dialog with several pages. Only for pages that exist. */
export function Stepper({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="flex items-center gap-2 text-xs">
      {steps.map((label, i) => (
        <Fragment key={label}>
          {i > 0 && (
            <li aria-hidden className={cn("h-px min-w-3 flex-1", i <= current ? "bg-primary" : "bg-border")} />
          )}
          <li
            aria-current={i === current ? "step" : undefined}
            className={cn(
              "flex shrink-0 items-center gap-1.5 font-medium",
              i === current ? "font-semibold text-blue-ink" : "text-muted-foreground",
            )}
          >
            <span
              className={cn(
                "grid size-5 place-items-center rounded-full text-[11px] font-semibold transition-colors",
                i < current
                  ? "bg-success-soft text-success-ink"
                  : i === current
                    ? "bg-blue-soft text-blue-ink"
                    : "bg-track text-ink-2",
              )}
            >
              {i < current ? <Check aria-label="Done" className="size-3" strokeWidth={3} /> : i + 1}
            </span>
            {label}
          </li>
        </Fragment>
      ))}
    </ol>
  );
}

import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { Collapse } from "@/components/ui/motion";
import { cn } from "@/lib/utils";

export interface Step {
  title: ReactNode;
  /** Beside the title, such as "Accepted" */
  aside?: ReactNode;
  /** Fields and buttons of the step. They open and close with it. */
  content?: ReactNode;
}

/** A few numbered steps, with what belongs to each. `current` counts from 0. */
export function Steps({ steps, current, label, className }: { steps: Step[]; current: number; label?: string; className?: string }) {
  return (
    <ol aria-label={label} className={cn("space-y-3", className)}>
      {steps.map(({ title, aside, content }, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <li key={i} aria-current={active ? "step" : undefined} className="flex gap-3 text-[13px]">
            <span
              key={done ? "done" : "number"}
              className={cn(
                "grid size-[22px] shrink-0 place-items-center rounded-full text-xs font-semibold transition-colors duration-200",
                done ? "motion-mark bg-success-soft text-success-ink" : active ? "bg-primary text-white" : "bg-track text-ink-2",
              )}
            >
              {done ? <Check className="size-3" strokeWidth={3} /> : i + 1}
            </span>
            <div className="min-w-0 flex-1">
              <div className={cn("min-h-[22px] pt-px leading-5", active || done ? "font-medium" : "text-ink-2")}>
                {title}
                {done && <span className="sr-only">, done</span>}
                {aside && <span className="ml-2 text-xs text-success-ink">{aside}</span>}
              </div>
              <Collapse open={!!content}>
                <div className="space-y-3 pt-2">{content}</div>
              </Collapse>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

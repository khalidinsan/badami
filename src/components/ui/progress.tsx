import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

const percent = (value: number) => Math.round(Math.min(Math.max(value, 0), 1) * 100);

/** `value` is 0 to 1. Leave it out while the total isn't known. */
export function ProgressBar({
  value,
  label,
  className,
}: {
  value?: number;
  label: string;
  className?: string;
}) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value === undefined ? undefined : percent(value)}
      className={cn("h-1.5 w-full overflow-hidden rounded-full bg-track", className)}
    >
      <div
        className={cn(
          "bg-lead h-full rounded-full",
          value === undefined ? "progress-unknown w-2/5" : "transition-[width] duration-500 ease-out",
        )}
        style={value === undefined ? undefined : { width: `${percent(value)}%` }}
      />
    </div>
  );
}

/** `value` is 0 to 1. Set the size with a class. */
export function ProgressRing({
  value,
  label,
  strokeWidth = 9,
  className,
  children,
}: {
  value: number;
  label: string;
  strokeWidth?: number;
  className?: string;
  children?: ReactNode;
}) {
  const r = 50 - strokeWidth / 2;
  const length = 2 * Math.PI * r;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent(value)}
      className={cn("relative grid size-20 shrink-0 place-items-center text-primary", className)}
    >
      <svg viewBox="0 0 100 100" className="absolute inset-0 -rotate-90" fill="none" strokeWidth={strokeWidth}>
        <circle cx={50} cy={50} r={r} className="stroke-track" />
        <circle
          cx={50}
          cy={50}
          r={r}
          stroke="currentColor"
          strokeLinecap="round"
          strokeDasharray={length}
          strokeDashoffset={length * (1 - percent(value) / 100)}
          className="transition-[stroke-dashoffset] duration-500 ease-out"
        />
      </svg>
      <span className="relative">{children}</span>
    </div>
  );
}

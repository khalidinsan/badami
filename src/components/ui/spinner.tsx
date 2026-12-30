import { cn } from "@/lib/utils";

/** Always put it next to words that say what is running. */
export function Spinner({ className }: { className?: string }) {
  return (
    <svg
      data-spinner=""
      aria-hidden
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      className={cn("size-4 shrink-0 animate-spin", className)}
    >
      <circle cx={8} cy={8} r={6.5} opacity={0.22} />
      <path d="M8 1.5A6.5 6.5 0 0 1 14.5 8" strokeLinecap="round" />
    </svg>
  );
}

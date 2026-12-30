import { cn } from "@/lib/utils";

/** Keys of a shortcut, one cap each. */
export function Keys({ keys, className }: { keys: string[]; className?: string }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1", className)}>
      {keys.map((key) => (
        <kbd
          key={key}
          className="min-w-5 rounded-md bg-track px-1.5 py-0.5 text-center font-sans text-[11px] font-semibold text-ink-2"
        >
          {key}
        </kbd>
      ))}
    </span>
  );
}

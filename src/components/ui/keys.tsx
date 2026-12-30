import { cn } from "@/lib/utils";

/** "⇧⌘T" and "Ctrl+Shift+T" as single keys */
export function splitKeys(shortcut: string): string[] {
  if (shortcut.length > 1 && shortcut.includes("+")) return shortcut.split("+");
  return shortcut.match(/[⌘⇧⌥⌃]|[^⌘⇧⌥⌃]+/g) ?? [];
}

/** Keys of a shortcut, one cap each. */
export function Keys({ keys, className }: { keys: string | string[]; className?: string }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1", className)}>
      {(typeof keys === "string" ? splitKeys(keys) : keys).map((key) => (
        <kbd
          key={key}
          className="grid h-5 min-w-5 place-items-center rounded-[6px] bg-track px-1.5 font-sans text-[11px] leading-none font-semibold text-ink-2"
        >
          {key}
        </kbd>
      ))}
    </span>
  );
}

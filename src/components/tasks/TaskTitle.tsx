import { cn } from "@/lib/utils";

/** A task title on one line. The line through it draws itself when the task is closed. */
export function TaskTitle({
  children,
  closed,
  className,
}: {
  children: string;
  closed: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "relative min-w-0 transition-colors duration-300",
        closed && "text-muted-foreground",
        className,
      )}
    >
      <span className="block truncate">{children}</span>
      <span
        aria-hidden
        className={cn(
          "absolute inset-x-0 top-1/2 h-px origin-left bg-current transition-transform duration-300 ease-out",
          closed ? "scale-x-100" : "scale-x-0",
        )}
      />
    </span>
  );
}

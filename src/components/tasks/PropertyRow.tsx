import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

/** One property of a task: its name on the left, the control on the right. */
export function PropertyRow({
  icon: Icon,
  label,
  children,
}: {
  icon: LucideIcon;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start gap-3">
      <span className="flex h-8 w-24 shrink-0 items-center gap-2 text-[13px] text-muted-foreground">
        <Icon className="size-4 shrink-0" />
        {label}
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** Looks like plain text until it is pointed at or focused */
export const quietControl =
  "h-8 w-full rounded-lg border-transparent bg-transparent px-2 text-[13px] font-medium shadow-none hover:bg-well dark:bg-transparent dark:hover:bg-well md:text-[13px]";

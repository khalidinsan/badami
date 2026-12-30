import type { ReactNode } from "react";
import { CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react";
import { Collapse } from "@/components/ui/motion";
import { renderIcon, TONE, type IconLike } from "@/components/ui/plate";
import { cn } from "@/lib/utils";

const ICONS = { danger: CircleAlert, warning: TriangleAlert, success: CircleCheck, blue: Info };

/** An answer in place: a soft strip in a dialog, panel, or list. Errors are read aloud at once. */
export function Notice({
  tone = "danger",
  icon,
  title,
  children,
  raw,
  action,
  className,
}: {
  tone?: keyof typeof ICONS;
  icon?: IconLike;
  title: ReactNode;
  children?: ReactNode;
  /** The untouched message of a server or program */
  raw?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cn("flex items-start gap-2.5 rounded-2xl px-3.5 py-3 text-[13px] leading-[18px]", TONE[tone], "[&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:translate-y-px", className)}
    >
      {renderIcon(icon ?? ICONS[tone])}
      <div className="min-w-0 flex-1">
        <div className="font-semibold [overflow-wrap:anywhere]">{title}</div>
        {children && <div className="text-ink-2 [overflow-wrap:anywhere]">{children}</div>}
        {raw && <div className="mt-1 max-h-24 overflow-y-auto font-mono text-xs leading-4 break-words whitespace-pre-wrap text-ink-2">{raw}</div>}
      </div>
      {action}
    </div>
  );
}

/** A `Notice` that opens and closes. Give null when there is nothing to say. */
export function NoticeSlot({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <Collapse open={!!children} className="shrink-0">
      <div className={className}>{children}</div>
    </Collapse>
  );
}

import type { ReactNode } from "react";
import { CircleAlert, Hourglass } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

export type StatusTone = "ok" | "working" | "slow" | "failed" | "idle" | "new";

const TONES: Record<StatusTone, { className: string; mark: ReactNode }> = {
  ok: {
    className: "bg-success-soft text-success-ink",
    mark: <span className="size-2 rounded-full bg-success" />,
  },
  working: { className: "bg-blue-soft text-blue-ink", mark: <Spinner className="size-3" /> },
  slow: { className: "bg-warning-soft text-warning-ink", mark: <Hourglass className="size-3" /> },
  failed: { className: "bg-danger-soft text-danger-ink", mark: <CircleAlert className="size-3" /> },
  idle: {
    className: "bg-track text-ink-2",
    mark: <span className="size-2 rounded-full border-[1.5px] border-current opacity-70" />,
  },
  new: {
    className: "bg-almond-soft text-almond-ink",
    mark: <span className="size-2 rounded-full bg-almond" />,
  },
};

/** The state of something that runs or connects. The words carry it, not only the colour. */
export function StatusPill({
  tone,
  children,
  className,
}: {
  tone: StatusTone;
  children: ReactNode;
  className?: string;
}) {
  const { className: toneClass, mark } = TONES[tone];
  return (
    <span
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full pr-2.5 pl-2 text-xs font-semibold whitespace-nowrap transition-colors duration-300",
        toneClass,
        className,
      )}
    >
      {mark}
      {children}
    </span>
  );
}

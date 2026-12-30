import type { ReactNode } from "react";
import { AlertTriangle, Check, X } from "lucide-react";
import { cn } from "@/lib/utils";

/** One card of the Doctor and Settings tabs. */
export function Section({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="surface-card space-y-4 p-5">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-60 flex-1">
          <h2 className="font-display text-[17px] font-semibold">{title}</h2>
          {description && <p className="mt-0.5 text-[13px] text-pretty text-ink-2">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** One checked fact. `ok` is null when it is only off, not wrong. */
export function Fact({
  ok,
  title,
  detail,
  className,
}: {
  ok: boolean | null;
  title: string;
  detail?: string;
  className?: string;
}) {
  return (
    <div className={cn("flex items-start gap-2.5 rounded-xl bg-well px-3.5 py-2.5", className)}>
      <span
        className={cn(
          "mt-0.5 grid size-[18px] shrink-0 place-items-center rounded-full [&_svg]:size-3",
          ok ? "bg-success-soft text-success-ink" : ok === null ? "bg-track text-ink-2" : "bg-warning-soft text-warning-ink",
        )}
      >
        {ok ? <Check aria-label="OK" /> : ok === null ? <X aria-label="Not set" /> : <AlertTriangle aria-label="Needs attention" />}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium">{title}</p>
        {detail && (
          <p className="line-clamp-2 text-xs break-words text-muted-foreground" title={detail}>
            {detail}
          </p>
        )}
      </div>
    </div>
  );
}

/** Commands and paths, as they are. */
export function CodeBlock({ children }: { children: ReactNode }) {
  return (
    <pre className="max-h-40 overflow-auto rounded-xl bg-console p-3 font-mono text-xs text-[#dce6ff]">
      {children}
    </pre>
  );
}

/** A calm explanation or a step the user should know about. */
export function Hint({ tone = "well", children }: { tone?: "well" | "warning"; children: ReactNode }) {
  return (
    <div
      className={cn(
        "rounded-xl px-3.5 py-2.5 text-xs",
        tone === "warning" ? "bg-warning-soft text-warning-ink" : "bg-well text-ink-2",
      )}
    >
      {children}
    </div>
  );
}

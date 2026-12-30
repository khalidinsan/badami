import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Top of a page: its name, one line about what is in it, and its main actions. */
export function PageHeader({
  title,
  subtitle,
  actions,
  className,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("flex min-h-14 shrink-0 flex-wrap items-center gap-3 px-6 py-2.5", className)}>
      <div className="min-w-0 flex-1">
        <h1 className="truncate font-display text-xl leading-7 font-bold">{title}</h1>
        {subtitle && <p className="truncate text-xs text-muted-foreground">{subtitle}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

/** The state of a whole page in one card: picture, headline, and what to do next. */
export function HeroCard({
  art,
  title,
  description,
  actions,
  children,
  className,
}: {
  art: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("elev-card flex items-center gap-7 rounded-3xl bg-card px-7 py-5", className)}>
      <div className="hidden shrink-0 sm:block">{art}</div>
      <div className="min-w-0 flex-1 space-y-1.5" aria-live="polite">
        <h2 className="font-display text-[26px] leading-8 font-bold">{title}</h2>
        {description && <div className="text-sm text-ink-2">{description}</div>}
        {children}
        {actions && <div className="flex flex-wrap items-center gap-2.5 pt-2.5">{actions}</div>}
      </div>
    </section>
  );
}

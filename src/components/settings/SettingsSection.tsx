import type { ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, type LucideIcon } from "lucide-react";
import { Label } from "@/components/ui/label";

/** A card of settings. */
export function SettingsSection({
  title,
  icon: Icon,
  desc,
  actions,
  children,
}: {
  title: string;
  icon: LucideIcon;
  /** One plain line about the whole card */
  desc?: ReactNode;
  /** Beside the title */
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="surface-card p-5">
      <div className="mb-4 flex min-h-8 items-center gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 font-display text-[17px] leading-6 font-semibold">
            <Icon className="size-4 shrink-0 text-muted-foreground" />
            {title}
          </h2>
          {desc && <p className="text-xs text-muted-foreground">{desc}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

/** The soft square in front of a row */
export function IconPlate({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span className="grid size-9 shrink-0 place-items-center rounded-md bg-blue-soft text-blue-ink">
      <Icon className="size-4" />
    </span>
  );
}

export function SettingsRow({
  label,
  desc,
  icon,
  htmlFor,
  saved = false,
  children,
}: {
  label: string;
  desc?: ReactNode;
  icon?: LucideIcon;
  htmlFor?: string;
  /** Just saved: shows a short check beside the control. See `useSaved`. */
  saved?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-9 items-center gap-3">
      {icon && <IconPlate icon={icon} />}
      <div className="min-w-0 flex-1">
        <Label htmlFor={htmlFor} className="text-sm">{label}</Label>
        {desc && <div className="text-xs break-words text-muted-foreground">{desc}</div>}
      </div>
      <SaveMark saved={saved} />
      {children}
    </div>
  );
}

export function SaveMark({ saved }: { saved: boolean }) {
  return (
    <span role="status" className="shrink-0">
      <AnimatePresence>
        {saved && (
          <motion.span
            initial={{ opacity: 0, scale: 0.7 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0 }}
            transition={{ type: "spring", stiffness: 480, damping: 18 }}
            className="flex items-center gap-1 text-xs font-medium text-success-ink"
          >
            <Check className="size-3.5" />
            Saved
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  );
}

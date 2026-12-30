import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { SavedMark } from "@/components/ui/motion";
import { Plate, type Tone } from "@/components/ui/plate";
import { cn } from "@/lib/utils";

/** A card of settings. */
export function SettingsSection({
  title,
  desc,
  actions,
  children,
}: {
  title: string;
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
          <h2 className="font-display text-[17px] leading-6 font-semibold">{title}</h2>
          {desc && <p className="text-xs text-muted-foreground">{desc}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

/** Last on a page: what turns something off or loses something. */
export function DangerZone({ children }: { children: ReactNode }) {
  return (
    <section
      aria-label="Danger zone"
      className="surface-card border border-danger/60 px-5 py-1 *:py-3.5 [&>*+*]:border-t [&>*+*]:border-border"
    >
      {children}
    </section>
  );
}

/** The soft square in front of a row */
export function IconPlate({ icon, tone }: { icon: LucideIcon; tone?: Tone }) {
  return <Plate icon={icon} tone={tone} className="size-9" />;
}

export interface SettingFailure {
  text: string;
  retry?: () => void;
}

export function SettingsRow({
  label,
  desc,
  icon,
  htmlFor,
  saved = false,
  failure,
  indent,
  children,
}: {
  label: string;
  desc?: ReactNode;
  icon?: LucideIcon;
  htmlFor?: string;
  /** Just saved: shows a short check beside the control. See `useSettingAction`. */
  saved?: boolean;
  /** Takes the place of `desc` */
  failure?: SettingFailure | null;
  /** Depends on the row above */
  indent?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={cn("flex min-h-9 flex-wrap items-center gap-x-3 gap-y-2", indent && "pl-12")}>
      {icon && <IconPlate icon={icon} />}
      <div className="min-w-44 flex-1">
        <Label htmlFor={htmlFor} className="text-sm">{label}</Label>
        {failure ? (
          <div role="alert" className="text-xs break-words text-danger-ink">{failure.text}</div>
        ) : (
          desc && <div className="text-xs break-words text-muted-foreground">{desc}</div>
        )}
      </div>
      <SavedMark saved={saved} />
      {failure?.retry && (
        <Button size="sm" variant="secondary" onClick={failure.retry}>
          Try again
        </Button>
      )}
      {children}
    </div>
  );
}

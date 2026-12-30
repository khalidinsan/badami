import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Notice as BaseNotice } from "@/components/ui/notice";

/** Something to know, inside a page or card: what happened and what to do next, with its buttons below. */
export function Notice({
  tone,
  icon,
  title,
  children,
  actions,
  className,
}: {
  tone: "info" | "success" | "warning" | "danger";
  icon?: LucideIcon;
  title?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <BaseNotice
      tone={tone === "info" ? "blue" : tone}
      icon={icon}
      title={title ?? <span className="font-normal text-ink-2">{children}</span>}
      className={className}
    >
      {(title ? children : null) || actions ? (
        <>
          {title && children}
          {actions && <div className="flex flex-wrap gap-2 pt-2.5">{actions}</div>}
        </>
      ) : null}
    </BaseNotice>
  );
}

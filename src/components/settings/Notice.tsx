import type { ReactNode } from "react";
import { motion } from "framer-motion";
import { CircleAlert, CircleCheck, Info, TriangleAlert, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

const TONES = {
  info: { className: "bg-well text-ink-2", iconClass: "text-blue-ink", icon: Info },
  success: { className: "bg-success-soft text-success-ink", iconClass: "", icon: CircleCheck },
  warning: { className: "bg-warning-soft text-warning-ink", iconClass: "", icon: TriangleAlert },
  danger: { className: "bg-danger-soft text-danger-ink", iconClass: "", icon: CircleAlert },
};

/** Something to know, inside a page or card: what happened and what to do next. */
export function Notice({
  tone,
  icon,
  title,
  children,
  actions,
  className,
}: {
  tone: keyof typeof TONES;
  icon?: LucideIcon;
  title?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  const look = TONES[tone];
  const Icon = icon ?? look.icon;
  return (
    <motion.div
      role={tone === "danger" ? "alert" : tone === "success" ? "status" : undefined}
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ type: "spring", stiffness: 420, damping: 34 }}
      className={cn("flex items-start gap-3 rounded-2xl px-4 py-3 text-[13px]", look.className, className)}
    >
      <Icon className={cn("mt-0.5 size-4 shrink-0", look.iconClass)} />
      <div className="min-w-0 flex-1 space-y-0.5 break-words">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div>{children}</div>}
        {actions && <div className="flex flex-wrap gap-2 pt-2">{actions}</div>}
      </div>
    </motion.div>
  );
}

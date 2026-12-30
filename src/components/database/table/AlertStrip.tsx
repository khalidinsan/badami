import type { ReactNode } from "react";
import { motion } from "framer-motion";
import { CircleAlert } from "lucide-react";

/** Something failed, while what is already there stays usable. `children` are the ways out. */
export function AlertStrip({
  title,
  message,
  children,
}: {
  title: string;
  message: ReactNode;
  children?: ReactNode;
}) {
  return (
    <motion.div
      role="alert"
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ type: "spring", stiffness: 420, damping: 34 }}
      className="mx-4 mb-2 flex shrink-0 items-start gap-2.5 rounded-2xl bg-danger-soft px-3.5 py-2.5 text-[13px]"
    >
      <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger-ink" />
      <div className="max-h-32 min-w-0 flex-1 overflow-y-auto">
        <p className="font-semibold text-danger-ink">{title}</p>
        <p className="mt-0.5 break-words text-ink-2">{message}</p>
      </div>
      {children && <div className="flex shrink-0 items-center gap-1.5">{children}</div>}
    </motion.div>
  );
}

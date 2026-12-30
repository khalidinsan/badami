import { useEffect, useRef, type ReactNode } from "react";
import { motion, useAnimationControls } from "framer-motion";
import { cn } from "@/lib/utils";

/** Panels, list changes, and sliding selections */
export const SETTLE = { type: "spring", stiffness: 420, damping: 34 } as const;
/** Something is finished */
const SPRING_IN = { type: "spring", stiffness: 480, damping: 18 } as const;

export const isDoneStatus = (status: string) => status === "done" || status === "cancelled";

/** Springs its checkbox in when the task gets done. */
export function TaskTick({ done, children }: { done: boolean; children: ReactNode }) {
  const controls = useAnimationControls();
  const wasDone = useRef(done);
  useEffect(() => {
    if (done && !wasDone.current) void controls.start({ scale: [0.6, 1], transition: SPRING_IN });
    wasDone.current = done;
  }, [done, controls]);
  return (
    <motion.span animate={controls} className="flex shrink-0">
      {children}
    </motion.span>
  );
}

/** A title on one line. A line is drawn through it when the task gets done. */
export function TaskTitle({ done, children }: { done: boolean; children: ReactNode }) {
  return (
    <span
      className={cn(
        "relative inline-block max-w-full truncate align-middle text-sm transition-colors",
        done && "text-muted-foreground",
      )}
    >
      {children}
      <motion.span
        aria-hidden
        className="absolute inset-x-0 top-1/2 h-px origin-left bg-current"
        initial={false}
        animate={{ scaleX: done ? 1 : 0 }}
        transition={{ duration: 0.2, ease: "easeOut" }}
      />
    </span>
  );
}

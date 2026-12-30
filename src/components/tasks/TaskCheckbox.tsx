import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { TaskStatus } from "@/types/task";

/** The status that a click on the checkbox moves to */
export function nextStatus(current: TaskStatus): TaskStatus {
  if (current === "todo") return "in_progress";
  if (current === "in_progress") return "done";
  return "todo"; // done & cancelled → todo
}

const FINISH = { type: "spring", stiffness: 480, damping: 18 } as const;

const DOTS = Array.from({ length: 7 }, (_, i) => {
  const angle = (i / 7) * 2 * Math.PI - Math.PI / 2;
  const distance = i % 2 === 0 ? 20 : 15;
  return {
    x: Math.cos(angle) * distance,
    y: Math.sin(angle) * distance,
    color: i % 2 === 0 ? "bg-primary" : "bg-almond",
  };
});

function Burst({ onEnd }: { onEnd: () => void }) {
  return (
    <span aria-hidden className="pointer-events-none absolute top-1/2 left-1/2">
      {DOTS.map(({ x, y, color }, i) => (
        <motion.span
          key={i}
          className={cn("absolute -top-0.5 -left-0.5 size-1 rounded-full", color)}
          initial={{ x: 0, y: 0, scale: 1, opacity: 1 }}
          animate={{ x, y, scale: 0.4, opacity: 0 }}
          transition={{ duration: 0.55, ease: "easeOut" }}
          onAnimationComplete={i === 0 ? onEnd : undefined}
        />
      ))}
    </span>
  );
}

interface TaskCheckboxProps {
  status: TaskStatus;
  onChange: (newStatus: TaskStatus) => void;
  className?: string;
  /** Name for screen readers, usually the task title */
  label?: string;
  /** The task was completed just before this checkbox appeared, such as in another column */
  justCompleted?: boolean;
}

export function TaskCheckbox({
  status,
  onChange,
  className,
  label = "Task status",
  justCompleted = false,
}: TaskCheckboxProps) {
  const isClosed = status === "done" || status === "cancelled";
  const isInProgress = status === "in_progress";
  const reducedMotion = useReducedMotion();
  const [bursting, setBursting] = useState(justCompleted);

  const previous = useRef(status);
  useEffect(() => {
    if (previous.current === status) return;
    previous.current = status;
    setBursting(status === "done");
  }, [status]);

  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={isInProgress ? "mixed" : isClosed}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onChange(nextStatus(status));
      }}
      className={cn(
        "group/check relative flex size-[18px] shrink-0 items-center justify-center rounded-full outline-none transition-transform duration-150 ease-out before:absolute before:-inset-1 focus-visible:ring-2 focus-visible:ring-ring active:scale-90",
        className,
      )}
    >
      <span
        className={cn(
          "absolute inset-0 rounded-full border-2 transition-colors duration-150",
          isInProgress ? "border-primary" : "border-muted-foreground group-hover/check:border-primary",
        )}
      />
      <AnimatePresence initial={justCompleted}>
        {isInProgress && (
          <motion.svg
            key="half"
            viewBox="0 0 18 18"
            className="absolute inset-0 size-full text-primary"
            initial={{ scale: 0.4, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
            transition={FINISH}
          >
            <path d="M9 4a5 5 0 0 1 0 10Z" fill="currentColor" />
          </motion.svg>
        )}
        {isClosed && (
          <motion.span
            key="closed"
            className={cn(
              "absolute inset-0 flex items-center justify-center rounded-full text-white",
              status === "done" ? "bg-lead" : "bg-muted-foreground",
            )}
            initial={{ scale: 0.4, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.4, opacity: 0, transition: { duration: 0.12 } }}
            transition={FINISH}
          >
            {status === "done" ? (
              <svg viewBox="0 0 24 24" className="size-3" fill="none" stroke="currentColor">
                <motion.path
                  d="M6 12.5l4 4 8-9"
                  strokeWidth={3.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  initial={{ pathLength: 0 }}
                  animate={{ pathLength: 1 }}
                  transition={{ duration: 0.22, ease: "easeOut", delay: 0.06 }}
                />
              </svg>
            ) : (
              <X className="size-3" strokeWidth={3} />
            )}
          </motion.span>
        )}
      </AnimatePresence>
      {bursting && !reducedMotion && <Burst onEnd={() => setBursting(false)} />}
    </button>
  );
}

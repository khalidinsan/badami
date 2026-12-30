import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion, type Transition } from "framer-motion";
import { Check, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";

/** The curves of motion.css, for framer-motion */
export const EASE_OUT = [0.16, 1, 0.3, 1] as const;
export const EASE_LEAVE = [0.4, 0, 1, 1] as const;
/** The pill of tabs, segments, and the sidebar */
export const GLIDE: Transition = { type: "spring", stiffness: 420, damping: 34 };

/** Spread on a `motion.div` in an `AnimatePresence`: a panel that comes from the edge. */
export const drawerMotion = (edge: "left" | "right" = "right") => {
  const x = edge === "right" ? "100%" : "-100%";
  return {
    initial: { x },
    animate: { x: 0, transition: { duration: 0.44, ease: EASE_OUT } },
    exit: { x, transition: { duration: 0.22, ease: EASE_LEAVE } },
  };
};

/** True for a moment after `flash()`: 1.2 s, as long as every small answer. */
export function useFlash(ms = 1200): [on: boolean, flash: () => void] {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (count === 0) return;
    const timer = setTimeout(() => setCount(0), ms);
    return () => clearTimeout(timer);
  }, [count, ms]);
  return [count > 0, () => setCount((n) => n + 1)];
}

/** "Saved" beside the control that changed. Use it with `useFlash`. */
export function SavedMark({ saved, label = "Saved", className }: { saved: boolean; label?: string; className?: string }) {
  return (
    <span role="status" className={cn("shrink-0", className)}>
      <AnimatePresence>
        {saved && (
          <motion.span
            exit={{ opacity: 0 }}
            transition={{ duration: 0.12 }}
            className="motion-mark flex items-center gap-1 text-xs font-semibold text-success-ink"
          >
            <Check className="size-3.5" />
            {label}
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  );
}

/** A short section that opens and closes. Not for long lists. */
export function Collapse({ open, children, className }: { open: boolean; children: ReactNode; className?: string }) {
  const still = useReducedMotion();
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          initial={{ height: 0, opacity: 0, overflow: "hidden" }}
          // Visible at the end, so focus rings are not cut
          animate={{ height: "auto", opacity: 1, transitionEnd: { overflow: "visible" } }}
          exit={{ height: 0, opacity: 0, overflow: "hidden", transition: { duration: still ? 0 : 0.2, ease: EASE_OUT } }}
          transition={{ duration: still ? 0 : 0.26, ease: EASE_OUT, opacity: { duration: 0.16 } }}
          className={className}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/**
 * A row of a short list: a new one opens, a removed one fades and then closes.
 * Put the rows in `<AnimatePresence initial={false}>`. Not for virtualized lists.
 */
export function ListRow({ children, className }: { children: ReactNode; className?: string }) {
  const still = useReducedMotion();
  return (
    <motion.div
      initial={{ height: 0, opacity: 0, overflow: "hidden" }}
      animate={{ height: "auto", opacity: 1, transitionEnd: { overflow: "visible" } }}
      exit={{
        height: 0,
        opacity: 0,
        overflow: "hidden",
        transition: { opacity: { duration: 0.1 }, height: { delay: still ? 0 : 0.08, duration: still ? 0 : 0.2, ease: EASE_OUT } },
      }}
      transition={{ duration: still ? 0 : 0.26, ease: EASE_OUT }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

/** A number that rolls up when it grows and down when it shrinks. */
export function RollingNumber({
  value,
  format = String,
  className,
}: {
  value: number;
  format?: (value: number) => string;
  className?: string;
}) {
  const before = useRef(value);
  const [direction, setDirection] = useState(1);
  if (before.current !== value) {
    const next = value > before.current ? 1 : -1;
    before.current = value;
    if (next !== direction) setDirection(next);
  }
  return (
    <span className={cn("relative inline-flex overflow-hidden tabular-nums", className)}>
      <AnimatePresence mode="popLayout" initial={false} custom={direction}>
        <motion.span
          key={value}
          custom={direction}
          variants={{
            enter: (d: number) => ({ y: `${d * 100}%`, opacity: 0 }),
            rest: { y: 0, opacity: 1 },
            leave: (d: number) => ({ y: `${d * -100}%`, opacity: 0 }),
          }}
          initial="enter"
          animate="rest"
          exit="leave"
          transition={{ duration: 0.22, ease: EASE_OUT }}
        >
          {format(value)}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/** From the skeleton to the content: both in the same place, in 200 ms. */
export function SkeletonSwap({
  loading,
  skeleton,
  children,
  className,
}: {
  loading: boolean;
  skeleton: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("grid grid-cols-1 *:[grid-area:1/1] *:min-w-0", className)}>
      <AnimatePresence initial={false}>
        <motion.div
          key={loading ? "skeleton" : "content"}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: "none" }}
          transition={{ duration: 0.2, ease: "easeOut" }}
        >
          {loading ? skeleton : children}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

/** Steps of a wizard, or pages inside one frame. `step` counts up: back slides the other way. */
export function StepSlide({ step, children, className }: { step: number; children: ReactNode; className?: string }) {
  const [shown, setShown] = useState({ step, back: false, moved: false });
  if (shown.step !== step) setShown({ step, back: step < shown.step, moved: true });
  return (
    <div key={step} data-back={shown.back || undefined} className={cn(shown.moved && "motion-step", className)}>
      {children}
    </div>
  );
}

/** Turns once per press, and goes on only while it is `busy`. */
export function RefreshIcon({
  busy,
  icon: Icon = RefreshCw,
  className,
}: {
  busy: boolean;
  icon?: ComponentType<{ className?: string; onAnimationIteration?: () => void }>;
  className?: string;
}) {
  const [turning, setTurning] = useState(busy);
  if (busy && !turning) setTurning(true);
  return (
    <Icon
      className={cn(turning && "animate-spin", className)}
      onAnimationIteration={() => {
        if (!busy) setTurning(false);
      }}
    />
  );
}

/** A form that can't be sent yet: moves once and puts the focus on the first field with an error. */
export function showFirstError(form: HTMLElement | null) {
  const field = form?.querySelector<HTMLElement>('[aria-invalid="true"]');
  field?.scrollIntoView({ block: "nearest" });
  field?.focus();
  const frame = form?.closest<HTMLElement>('[role="dialog"]') ?? form;
  if (!frame || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  frame.animate(
    [0, -4, 4, -2, 0].map((x) => ({ transform: `translateX(${x}px)` })),
    { duration: 240, easing: "ease-out" },
  );
}

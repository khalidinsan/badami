import type { ReactNode } from "react";
import { motion } from "framer-motion";
import { Check, Hourglass, X } from "lucide-react";
import { Art, type ArtName } from "@/components/ui/art";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

export type StepState = "waiting" | "active" | "slow" | "done" | "failed";

export interface ConnectionStep {
  label: string;
  detail?: ReactNode;
  state: StepState;
  /** How long it took, or has taken so far */
  time?: string;
}

const MARK = "grid size-[22px] shrink-0 place-items-center rounded-full";
const MARKS: Record<StepState, ReactNode> = {
  waiting: <span className={cn(MARK, "border-2 border-input")} />,
  active: <Spinner className="size-[22px] text-primary" />,
  slow: (
    <span className={cn(MARK, "bg-warning-soft text-warning-ink")}>
      <Hourglass className="size-3" />
    </span>
  ),
  done: (
    <motion.span
      initial={{ scale: 0.4 }}
      animate={{ scale: 1 }}
      transition={{ type: "spring", stiffness: 520, damping: 18 }}
      className={cn(MARK, "bg-success text-white")}
    >
      <Check className="size-3" strokeWidth={3} />
    </motion.span>
  ),
  failed: (
    <span className={cn(MARK, "bg-danger text-white")}>
      <X className="size-3" strokeWidth={3} />
    </span>
  ),
};

/** Show only steps that the code really knows about. Never time them to look busy. */
export function StepList({ steps, className }: { steps: ConnectionStep[]; className?: string }) {
  return (
    <ol className={cn("w-full rounded-2xl bg-well px-4 py-2 text-left", className)}>
      {steps.map((step) => (
        <li key={step.label} aria-current={step.state === "active" ? "step" : undefined} className="flex items-center gap-3 py-2">
          <span key={step.state}>{MARKS[step.state]}</span>
          <div className="min-w-0 flex-1">
            <p className={cn("text-sm", step.state === "waiting" ? "text-muted-foreground" : "font-medium")}>
              {step.label}
            </p>
            {step.detail && (
              <p
                className={cn(
                  "text-xs break-words text-muted-foreground",
                  step.state === "slow" && "text-warning-ink",
                  step.state === "failed" && "text-danger-ink",
                )}
              >
                {step.detail}
              </p>
            )}
          </div>
          {step.time && <span className="font-mono text-xs text-muted-foreground tabular-nums">{step.time}</span>}
        </li>
      ))}
    </ol>
  );
}

const SHORT_WINDOW = "[@media(max-height:640px)]:gap-2.5 [@media(max-height:640px)]:py-3.5";

export type ConnectionState = "connecting" | "slow" | "connected" | "failed";

/** Two plugs that look for each other, and join when it works. */
function Plugs({ state }: { state: ConnectionState }) {
  const joined = state === "connected";
  const gap = { connecting: [10, 4, 10], slow: [12, 9, 12], failed: 22, connected: -3 }[state];
  const transition = Array.isArray(gap)
    ? { duration: state === "slow" ? 3 : 1.6, repeat: Infinity, ease: "easeInOut" as const }
    : { type: "spring" as const, stiffness: 420, damping: 16 };
  const left = Array.isArray(gap) ? gap.map((g) => -g) : -gap;
  return (
    <div className="relative flex h-24 items-center justify-center">
      <motion.div
        aria-hidden
        className="absolute size-32 rounded-full bg-[radial-gradient(circle,#ffb45e,transparent_65%)]"
        initial={false}
        animate={joined ? { opacity: [0, 0.9, 0.45], scale: [0.4, 1.4, 1] } : { opacity: 0, scale: 0.4 }}
        transition={{ duration: 0.7 }}
      />
      <motion.div className="relative" animate={{ x: left }} transition={transition}>
        <Art name="plug-left" className="h-auto w-36" />
      </motion.div>
      <motion.div className="relative" animate={{ x: gap }} transition={transition}>
        <Art name="plug-right" className="h-auto w-36" />
      </motion.div>
    </div>
  );
}

/**
 * Connecting to something, from start to end. The picture shows the state, the
 * steps show the progress, and every state has a way out in `actions`.
 */
export function ConnectionPanel({
  state,
  art = "plugs",
  title,
  description,
  steps,
  actions,
  className,
}: {
  state: ConnectionState;
  art?: ArtName | "plugs";
  title: string;
  description?: ReactNode;
  steps: ConnectionStep[];
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <motion.section
      initial={{ opacity: 0, y: 12, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: "spring", stiffness: 320, damping: 28 }}
      className={cn(
        "elev-raised mx-auto flex w-full max-w-[500px] flex-col items-center gap-4 rounded-3xl bg-card px-6 pt-5 pb-6 text-center",
        // A short window has no room for the picture: the actions must stay visible
        SHORT_WINDOW,
        className,
      )}
    >
      <div className="[@media(max-height:640px)]:hidden">
        {art === "plugs" ? <Plugs state={state} /> : <Art name={art} />}
      </div>
      <div className="space-y-1" role={state === "failed" ? "alert" : "status"}>
        <h2 className="font-display text-2xl font-bold">{title}</h2>
        {description && <div className="text-sm break-words text-ink-2">{description}</div>}
      </div>
      <StepList steps={steps} />
      {actions && <div className="flex flex-wrap items-center justify-center gap-2.5">{actions}</div>}
    </motion.section>
  );
}

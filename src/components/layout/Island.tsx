import { useEffect, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, Hourglass, Pause, Play, ShieldAlert, X } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { ProgressRing } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { mainActivity, useActivityStore, type Activity } from "@/stores/activityStore";
import { usePomodoroStore } from "@/stores/pomodoroStore";
import { useServerSessionStore } from "@/stores/serverSessionStore";

const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <span className="font-mono text-[11px] text-on-night-2 tabular-nums">
      {clock(Math.max(0, (now - since) / 1000))}
    </span>
  );
}

function RoundButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="grid size-6 shrink-0 place-items-center rounded-full bg-white/12 text-on-night-2 transition-colors hover:bg-white/22 hover:text-white [&_svg]:size-3"
    >
      {children}
    </button>
  );
}

const BADGE = "grid size-[22px] shrink-0 place-items-center rounded-full";

function Mark({ activity }: { activity: Activity }) {
  switch (activity.state) {
    case "success":
      return (
        <motion.span
          initial={{ scale: 0.3 }}
          animate={{ scale: 1 }}
          transition={{ type: "spring", stiffness: 520, damping: 16 }}
          className={cn(BADGE, "bg-[#3bd39b] text-[#06251a]")}
        >
          <Check className="size-3" strokeWidth={3} />
        </motion.span>
      );
    case "failed":
      return (
        <span className={cn(BADGE, "bg-[#ff8a8e] text-[#3b0c0f]")}>
          <X className="size-3" strokeWidth={3} />
        </span>
      );
    case "question":
      return <ShieldAlert className="size-[18px] shrink-0 text-[#ffc98f]" />;
    case "slow":
      return <Hourglass className="size-[18px] shrink-0 text-[#ffc04d]" />;
    default:
      return activity.progress === undefined ? (
        <Spinner className="size-5 text-[#7fb0ff]" />
      ) : (
        <ProgressRing
          value={activity.progress}
          label={activity.title}
          strokeWidth={14}
          className="size-5 text-[#7fb0ff] [&_circle:first-child]:stroke-white/20"
        />
      );
  }
}

function Shell({
  id,
  mark,
  title,
  detail,
  children,
  onOpen,
}: {
  id: string;
  mark: ReactNode;
  title: string;
  detail?: string;
  children?: ReactNode;
  onOpen?: () => void;
}) {
  return (
    <motion.div
      key={id}
      layout
      initial={{ opacity: 0, scale: 0.9 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.9 }}
      transition={{ type: "spring", stiffness: 420, damping: 30 }}
      className="bg-night flex h-10 max-w-[380px] min-w-0 items-center gap-2.5 rounded-full pr-2 pl-2.5 text-on-night shadow-[inset_0_1px_0_#ffffff26,0_8px_24px_#0b143059]"
    >
      {mark}
      <button
        type="button"
        disabled={!onOpen}
        onClick={onOpen}
        className="min-w-0 pr-1 text-left enabled:cursor-pointer disabled:cursor-default"
      >
        <span className="block truncate text-xs leading-4 font-semibold">{title}</span>
        {detail && <span className="block truncate text-[11px] leading-[14px] text-on-night-2">{detail}</span>}
      </button>
      {children}
    </motion.div>
  );
}

/**
 * One place, always at the top, that says what Badami is doing. Start one with
 * `startActivity`. It replaces toasts for the same event.
 */
export function Island() {
  const activities = useActivityStore((s) => s.activities);
  const dismiss = useActivityStore((s) => s.dismissActivity);
  const activity = mainActivity(activities);
  const running = activities.filter((a) => a.state === "working" || a.state === "slow").length;

  return (
    <div role="status" aria-live="polite" className="flex min-w-0 shrink items-center justify-center">
      <AnimatePresence mode="popLayout" initial={false}>
        {activity ? (
          <Shell
            key={activity.id}
            id={activity.id}
            mark={<Mark activity={activity} />}
            title={activity.title}
            detail={
              running > 1 && (activity.state === "working" || activity.state === "slow")
                ? `${activity.detail ?? ""}${activity.detail ? ", " : ""}${running - 1} more running`
                : activity.detail
            }
            onOpen={activity.onOpen}
          >
            {(activity.state === "working" || activity.state === "slow") &&
              activity.progress === undefined && <Elapsed key={activity.startedAt} since={activity.startedAt} />}
            {activity.action && (
              <button
                type="button"
                onClick={() => {
                  dismiss(activity.id);
                  activity.action!.run();
                }}
                className="h-6 shrink-0 rounded-full bg-white/17 px-2.5 text-[11px] font-semibold whitespace-nowrap transition-colors hover:bg-white/28"
              >
                {activity.action.label}
              </button>
            )}
            {activity.onCancel && (
              <RoundButton label="Stop" onClick={activity.onCancel}>
                <X />
              </RoundButton>
            )}
            {(activity.state === "failed" || activity.state === "question") && (
              <RoundButton label="Dismiss" onClick={() => dismiss(activity.id)}>
                <X />
              </RoundButton>
            )}
          </Shell>
        ) : (
          <QuietIsland key="quiet" />
        )}
      </AnimatePresence>
    </div>
  );
}

/** Nothing is happening: the focus timer, or how many connections are open. */
function QuietIsland() {
  const { status, secondsLeft, totalSeconds, pausedFrom, pause, resume } = usePomodoroStore();
  const connected = useServerSessionStore((s) => s.tabs.filter((t) => t.status === "connected").length);

  if (status !== "idle") {
    const isBreak = (pausedFrom ?? status) === "break";
    return (
      <Shell
        id="focus"
        mark={
          <ProgressRing
            value={totalSeconds ? 1 - secondsLeft / totalSeconds : 0}
            label="Focus timer"
            strokeWidth={14}
            className="size-5 text-[#f2b987] [&_circle:first-child]:stroke-white/20"
          />
        }
        title={isBreak ? "Break" : "Focus"}
        detail={`${clock(secondsLeft)} left${status === "paused" ? ", paused" : ""}`}
      >
        {status === "paused" ? (
          <RoundButton label="Continue" onClick={resume}>
            <Play />
          </RoundButton>
        ) : (
          <RoundButton label="Pause" onClick={pause}>
            <Pause />
          </RoundButton>
        )}
      </Shell>
    );
  }
  if (connected === 0) return null;
  return (
    <Shell
      id="quiet"
      mark={<span className="ml-1 size-2 shrink-0 rounded-full bg-[#3bd39b]" />}
      title="All good"
      detail={`${connected} connection${connected === 1 ? "" : "s"} open`}
    />
  );
}

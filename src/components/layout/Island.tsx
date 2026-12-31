import { Fragment, useEffect, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowUpRight, Check, ChevronDown, Hourglass, Pause, Play, ShieldAlert, Square, X } from "lucide-react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { fromToast } from "@/components/ui/dismiss";
import { RollingNumber } from "@/components/ui/motion";
import { Spinner } from "@/components/ui/spinner";
import { ProgressRing } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { sortActivities, useActivityStore, type Activity } from "@/stores/activityStore";
import { useAppTabStore } from "@/stores/appTabStore";
import { usePomodoroStore } from "@/stores/pomodoroStore";
import { shownSession, useServerSessionStore } from "@/stores/serverSessionStore";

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
      className="press grid size-6 shrink-0 place-items-center rounded-full bg-white/12 text-on-night-2 outline-none hover:bg-white/22 hover:text-white focus-visible:ring-2 focus-visible:ring-white/70 [&_svg]:size-3"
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
        <span className={cn(BADGE, "motion-mark bg-[#ff8a8e] text-[#3b0c0f]")}>
          <X className="size-3" strokeWidth={3} />
        </span>
      );
    case "question":
      return <ShieldAlert className="motion-mark size-[18px] shrink-0 text-[#ffc98f]" />;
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
        className="min-w-[72px] pr-1 text-left enabled:cursor-pointer disabled:cursor-default"
      >
        <span className="block truncate text-xs leading-4 font-semibold">{title}</span>
        {detail && <span className="block truncate text-[11px] leading-[14px] text-on-night-2">{detail}</span>}
      </button>
      {children}
    </motion.div>
  );
}

const isRunning = (a: Activity) => a.state === "working" || a.state === "slow";

function Answer({ label, onClick, main }: { label: string; onClick: () => void; main?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "press h-6 shrink-0 rounded-full px-2.5 text-[11px] font-semibold whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-white/70",
        main ? "bg-white/17 hover:bg-white/28" : "text-on-night-2 hover:bg-white/12 hover:text-white",
      )}
    >
      {label}
    </button>
  );
}

/** Time, answers, stop, and dismiss. With `short` only the main answer: the list has the rest. */
function Controls({ activity, short }: { activity: Activity; short?: boolean }) {
  const dismiss = useActivityStore((s) => s.dismissActivity);
  const { id, action, secondary, state, onCancel } = activity;
  return (
    <>
      {isRunning(activity) && activity.progress === undefined && (
        <Elapsed key={activity.startedAt} since={activity.startedAt} />
      )}
      {secondary && !short && (
        <Answer
          label={secondary.label}
          onClick={() => {
            dismiss(id);
            secondary.run?.();
          }}
        />
      )}
      {action && (
        <Answer
          main
          label={action.label}
          onClick={() => {
            dismiss(id);
            action.run();
          }}
        />
      )}
      {onCancel && !short && (
        <RoundButton label={`Stop ${activity.title}`} onClick={onCancel}>
          <Square className="fill-current" />
        </RoundButton>
      )}
      {!short && (state === "failed" || (state === "question" && !secondary)) && (
        <RoundButton label="Dismiss" onClick={() => dismiss(id)}>
          <X />
        </RoundButton>
      )}
    </>
  );
}

/** The server session the user looks at now, or null */
function useSessionOnScreen() {
  const appTab = useAppTabStore((s) => s.activeTabId);
  return useServerSessionStore((s) =>
    s.shownInTab !== null && s.shownInTab === appTab ? shownSession(s, s.place) : null,
  );
}

function detailOf(activity: Activity, others: number, othersRunning: number) {
  if (others === 0) return activity.detail;
  if (!isRunning(activity)) return `${others} more ${others === 1 ? "thing" : "things"}`;
  return [activity.detail, `${othersRunning} more running`].filter(Boolean).join(", ");
}

/**
 * One place, always at the top, that says what Badami is doing. Start one with
 * `startActivity`. It replaces toasts for the same event. With more than one, a click
 * opens the list of all.
 */
export function Island() {
  const all = useActivityStore((s) => s.activities);
  const [open, setOpen] = useState(false);
  const session = useSessionOnScreen();
  const activities = sortActivities(all.filter((a) => a.shownIn === undefined || a.shownIn !== session));
  const activity = activities[0] as Activity | undefined;
  const hasList = activities.length > 1;
  if (open && !activity) setOpen(false);

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Anchor asChild>
        <div role="status" aria-live="polite" className="flex min-w-0 shrink items-center justify-center">
          <AnimatePresence mode="popLayout" initial={false}>
            {activity ? (
              <Shell
                key={activity.id}
                id={activity.id}
                mark={<Mark activity={activity} />}
                title={activity.title}
                detail={detailOf(activity, activities.length - 1, activities.filter(isRunning).length - 1)}
                onOpen={hasList ? () => setOpen(!open) : activity.onOpen}
              >
                <Controls activity={activity} short={hasList} />
                {hasList && (
                  <PopoverPrimitive.Trigger asChild>
                    <button
                      type="button"
                      aria-label="Show everything that runs"
                      className="press grid size-6 shrink-0 place-items-center rounded-full bg-white/12 text-on-night-2 outline-none hover:bg-white/22 hover:text-white focus-visible:ring-2 focus-visible:ring-white/70"
                    >
                      <ChevronDown className={cn("size-3.5 transition-transform duration-200 ease-out-quint", open && "rotate-180")} />
                    </button>
                  </PopoverPrimitive.Trigger>
                )}
              </Shell>
            ) : (
              <QuietIsland key="quiet" />
            )}
          </AnimatePresence>
        </div>
      </PopoverPrimitive.Anchor>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          aria-label="What Badami is doing"
          sideOffset={8}
          collisionPadding={8}
          onInteractOutside={(e) => {
            if (fromToast(e)) e.preventDefault();
          }}
          className="motion-popup bg-night z-50 w-[420px] max-w-[calc(100vw-16px)] rounded-3xl p-2 text-on-night shadow-[inset_0_1px_0_#ffffff26,0_24px_64px_#0b143080] outline-none"
        >
          <ActivityList activities={activities} onClose={() => setOpen(false)} />
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

function ActivityList({ activities, onClose }: { activities: Activity[]; onClose: () => void }) {
  const waiting = activities.filter((a) => a.state === "question").length;
  const firstRunning = activities.findIndex(isRunning);
  return (
    <>
      <div className="flex items-center gap-2 px-2.5 pt-1.5 pb-2 text-xs">
        <span className="flex gap-1 font-semibold">
          <RollingNumber value={activities.length} /> {activities.length === 1 ? "thing" : "things"}
        </span>
        {waiting > 0 && (
          <span className="font-semibold text-[#ffc98f]">{waiting} {waiting === 1 ? "needs" : "need"} you</span>
        )}
        <span className="ml-auto text-on-night-2">Esc closes</span>
      </div>
      {/* Five rows, the rest scrolls */}
      <div className="max-h-[260px] overflow-y-auto">
        {activities.map((activity, i) => (
          <Fragment key={activity.id}>
            {i > 0 && i === firstRunning && <div className="mx-2.5 my-1 h-px bg-white/10" />}
            <div className="flex min-h-[50px] items-center gap-2.5 rounded-2xl px-2.5 py-1.5 transition-colors hover:bg-white/8">
              <span className="grid size-7 shrink-0 place-items-center"><Mark activity={activity} /></span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs leading-4 font-semibold">{activity.title}</div>
                {activity.detail && <div className="truncate text-[11px] leading-[14px] text-on-night-2">{activity.detail}</div>}
              </div>
              <Controls activity={activity} />
              {activity.onOpen && (
                <RoundButton
                  label={`Show ${activity.title}`}
                  onClick={() => {
                    onClose();
                    activity.onOpen!();
                  }}
                >
                  <ArrowUpRight />
                </RoundButton>
              )}
            </div>
          </Fragment>
        ))}
      </div>
    </>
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

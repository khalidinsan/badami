import { createFileRoute } from "@tanstack/react-router";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import dayjs from "dayjs";
import { CheckSquare2, Flame, Timer, TrendingUp } from "lucide-react";
import {
  BarChart,
  Bar,
  Cell,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from "recharts";
import { useTabActive } from "@/components/layout/TabActive";
import { Art } from "@/components/ui/art";
import { Button } from "@/components/ui/button";
import { RollingNumber } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { ProgressBar } from "@/components/ui/progress";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import { useDataChanged } from "@/lib/dataEvents";
import { formatDate } from "@/lib/dateUtils";
import { formatDuration } from "@/lib/duration";
import {
  loadStatistics,
  type DayStats,
  type Statistics,
} from "@/lib/statistics";
import { openTodayWindow } from "@/lib/todayWindow";
import { cn } from "@/lib/utils";
import { loadActivity, type Activity, type ActivityDay } from "./-activity";

export const Route = createFileRoute("/stats/")({
  component: () => null,
});

const plural = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;
const hours = (minutes: number) => formatDuration(minutes) || "0m";

export function StatsPage() {
  const { isActive } = useTabActive();
  const [data, setData] = useState<
    (Statistics & { activity: Activity }) | null
  >(null);
  const [error, setError] = useState<unknown>(null);
  const latestLoad = useRef(0);

  const loadStats = useCallback(async () => {
    const load = ++latestLoad.current;
    setError(null);
    try {
      const [statistics, activity] = await Promise.all([
        loadStatistics(),
        loadActivity(),
      ]);
      if (load === latestLoad.current) setData({ ...statistics, activity });
    } catch (err) {
      if (load === latestLoad.current) setError(err);
    }
  }, []);

  useEffect(() => {
    if (isActive) void loadStats();
  }, [isActive, loadStats]);
  useDataChanged(["tasks"], () => {
    if (isActive) void loadStats();
  });

  const hasTasks = useMemo(
    () => data?.days.some((d) => d.tasks > 0) ?? false,
    [data],
  );

  return (
    <div className="@container flex h-full flex-col">
      <PageHeader
        title="Statistics"
        subtitle="Your focus sessions and finished tasks"
      />
      {!data ? (
        error !== null ? (
          <ErrorState
            className="flex-1 pb-24"
            title="Couldn't load your statistics"
            error={error}
            onRetry={() => void loadStats()}
          />
        ) : (
          <StatsSkeleton />
        )
      ) : data.overall.totalSessions === 0 && !hasTasks ? (
        <EmptyState
          className="flex-1 pb-24"
          art="calendar"
          title="No statistics yet"
          description="Finish a focus session or a task and your progress shows up here. The timer is in the Today window."
          action={
            <Button onClick={() => void openTodayWindow()}>
              <Timer /> Open Today
            </Button>
          }
        />
      ) : (
        <div className="motion-page min-h-0 flex-1 space-y-4 overflow-y-auto px-6 pt-1 pb-24">
          <NoticeSlot>
            {error !== null && (
              <Notice
                tone="danger"
                title="Couldn't refresh"
                action={
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void loadStats()}
                  >
                    Try again
                  </Button>
                }
              >
                These numbers may be out of date.
              </Notice>
            )}
          </NoticeSlot>
          <Numbers overall={data.overall} days={data.days} />
          <div className="grid grid-cols-1 gap-4 @4xl:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)]">
            <DayChart days={data.days} />
            <TimeByProject projects={data.activity.projects} />
          </div>
          <div className="grid grid-cols-1 gap-4 @4xl:grid-cols-2">
            <ActivityGrid days={data.activity.days} />
            <BestWeekday days={data.activity.days} />
          </div>
        </div>
      )}
    </div>
  );
}

function StatsSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading statistics"
      className="view-state-delayed space-y-4 px-6 pt-1"
    >
      <div className="grid grid-cols-2 gap-4 @4xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-28 rounded-2xl" />
        ))}
      </div>
      <Skeleton className="h-80 rounded-2xl" />
    </div>
  );
}

function Numbers({
  overall,
  days,
}: {
  overall: Statistics["overall"];
  days: DayStats[];
}) {
  const sessions = days.reduce((sum, d) => sum + d.sessions, 0);
  const minutes = days.reduce((sum, d) => sum + d.minutes, 0);
  return (
    <div className="grid grid-cols-2 gap-4 @4xl:grid-cols-4">
      <StatCard
        icon={CheckSquare2}
        label="Sessions, all time"
        value={overall.totalSessions}
        caption={`${sessions} in the last 30 days`}
      />
      <StatCard
        icon={TrendingUp}
        label="Focus time, all time"
        value={overall.totalMinutes}
        format={(total) => `${Math.floor(total / 60)}h ${total % 60}m`}
        caption={`${hours(minutes)} in the last 30 days`}
      />
      <StatCard
        icon={Timer}
        label="Average session"
        value={overall.averageDuration}
        format={(minutes) => `${minutes}m`}
        caption="Finished sessions only"
      />
      <StatCard
        icon={Flame}
        label="Streak"
        value={overall.streak}
        format={(days) => plural(days, "day")}
        caption={
          overall.streak > 0
            ? "In a row with a session"
            : "Finish a session to start one"
        }
      />
    </div>
  );
}

function StatCard({
  icon: Icon,
  label,
  value,
  format,
  caption,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: number;
  format?: (value: number) => string;
  caption: string;
}) {
  // Rolls up once when the page opens
  const [shown, setShown] = useState(0);
  useEffect(() => setShown(value), [value]);
  return (
    <section className="surface-card p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="truncate text-[13px] text-ink-2">{label}</h2>
        <Icon className="size-4 shrink-0 text-primary" />
      </div>
      <p className="mt-1 truncate font-display text-[28px] leading-9 font-bold">
        <RollingNumber value={shown} format={format} />
      </p>
      <p className="mt-1 text-xs text-muted-foreground">{caption}</p>
    </section>
  );
}

type Metric = "minutes" | "sessions" | "tasks";

const METRICS: Record<
  Metric,
  { label: string; format: (value: number) => string }
> = {
  minutes: { label: "Focus", format: hours },
  sessions: { label: "Sessions", format: (value) => plural(value, "session") },
  tasks: { label: "Tasks", format: (value) => plural(value, "task") },
};
const METRIC_OPTIONS = (Object.keys(METRICS) as Metric[]).map((value) => ({
  value,
  label: METRICS[value].label,
}));

const TICK = { fontSize: 11, fill: "var(--color-muted-foreground)" };

function DayChart({ days }: { days: DayStats[] }) {
  const [metric, setMetric] = useState<Metric>(() =>
    days.some((d) => d.minutes > 0) ? "minutes" : "tasks",
  );
  const gradient = `best-day-${useId().replace(/\W/g, "")}`;
  const { format } = METRICS[metric];
  const best = days.reduce((a, b) => (b[metric] > a[metric] ? b : a));

  return (
    <section className="surface-card min-w-0 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4">
        <div>
          <h2 className="font-display text-[17px] font-semibold">By day</h2>
          <p className="text-xs text-muted-foreground">
            {best[metric] > 0
              ? `Best day: ${dayjs(best.date).format("dddd, MMM D")}, ${format(best[metric])}`
              : "Nothing in the last 30 days"}
          </p>
        </div>
        <Segmented
          label="What to count"
          value={metric}
          onChange={setMetric}
          options={METRIC_OPTIONS}
          className="bg-well shadow-none!"
        />
      </div>
      <ResponsiveContainer width="100%" height={260}>
        <BarChart data={days} margin={{ top: 5, right: 5, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#2c68ff" />
              <stop offset="100%" stopColor="#1747ea" />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="var(--color-border)" />
          <XAxis
            dataKey="date"
            tickFormatter={(date: string) => dayjs(date).format("MMM D")}
            tick={TICK}
            tickLine={false}
            axisLine={false}
            minTickGap={16}
            interval="preserveStartEnd"
          />
          <YAxis
            tick={TICK}
            tickLine={false}
            axisLine={false}
            width={metric === "minutes" ? 56 : 32}
            allowDecimals={false}
            tickFormatter={(value: number) =>
              metric === "minutes" ? hours(value) : String(value)
            }
          />
          <Tooltip
            cursor={{ fill: "var(--color-well)" }}
            content={({ active, payload }) => {
              const day = payload?.[0]?.payload as DayStats | undefined;
              return active && day ? <DayCard day={day} /> : null;
            }}
          />
          <Bar
            dataKey={metric}
            radius={[6, 6, 0, 0]}
            maxBarSize={36}
            animationDuration={300}
          >
            {days.map((day) => (
              <Cell
                key={day.date}
                fill={
                  day.date === best.date
                    ? `url(#${gradient})`
                    : "var(--color-ice)"
                }
              />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </section>
  );
}

/** What happened on one day: over the bars and over the squares */
function DayCard({
  day,
}: {
  day: Pick<DayStats, "date" | "minutes" | "sessions" | "tasks">;
}) {
  return (
    <div className="glass rounded-xl px-3 py-2 text-xs whitespace-nowrap text-popover-foreground">
      <p className="font-semibold">{formatDate(day.date)}</p>
      <p className="text-ink-2">{hours(day.minutes)} of focus</p>
      <p className="text-ink-2">{plural(day.sessions, "session")}</p>
      <p className="text-ink-2">{plural(day.tasks, "task")} finished</p>
    </div>
  );
}

function TimeByProject({ projects }: { projects: Activity["projects"] }) {
  const total = projects.reduce((sum, p) => sum + p.minutes, 0);
  return (
    <section className="surface-card flex min-w-0 flex-col p-4">
      <h2 className="font-display text-[17px] font-semibold">
        Where the time went
      </h2>
      <p className="text-xs text-muted-foreground">Focus time, last 30 days</p>
      {projects.length === 0 ? (
        <EmptyState
          compact
          icon={Timer}
          className="my-auto"
          title="No focus time yet"
          description="Finished focus sessions of the last 30 days show up here."
        />
      ) : (
        <ul className="mt-4 flex flex-1 flex-col justify-evenly gap-4">
          {projects.map((project, i) => (
            <li key={i}>
              <div className="flex items-baseline justify-between gap-3 pb-1.5 text-[13px]">
                <span className="truncate font-medium">{project.name}</span>
                <span className="shrink-0 text-ink-2 tabular-nums">
                  {hours(project.minutes)}
                </span>
              </div>
              <ProgressBar
                value={project.minutes / total}
                label={`${project.name}, share of focus time`}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const LEVELS = [
  "bg-track",
  "bg-primary/25",
  "bg-primary/50",
  "bg-primary/75",
  "bg-primary",
];

function ActivityGrid({ days }: { days: ActivityDay[] }) {
  const most = Math.max(1, ...days.map((d) => d.sessions + d.tasks));
  const active = days.filter((d) => d.sessions + d.tasks > 0).length;
  const [hovered, setHovered] = useState<{
    day: ActivityDay;
    x: number;
    y: number;
    flip: boolean;
  } | null>(null);
  return (
    <section className="surface-card min-w-0 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-4">
        <h2 className="font-display text-[17px] font-semibold">
          The last six months
        </h2>
        <div
          className="flex items-center gap-1 text-xs text-muted-foreground"
          aria-hidden
        >
          <span className="pr-1">Less</span>
          {LEVELS.map((level) => (
            <span key={level} className={cn("size-3 rounded-[4px]", level)} />
          ))}
          <span className="pl-1">More</span>
        </div>
      </div>
      <div className="relative" onPointerLeave={() => setHovered(null)}>
        <div
          role="img"
          aria-label={`Sessions and finished tasks per day. ${plural(active, "active day")} in the last six months.`}
          className="grid grid-flow-col grid-rows-7 gap-1"
          style={{
            gridTemplateColumns: `repeat(${Math.ceil(days.length / 7)}, minmax(0, 1fr))`,
          }}
        >
          {days.map((day) => {
            const level = Math.ceil(
              ((day.sessions + day.tasks) / most) * (LEVELS.length - 1),
            );
            return (
              <span
                key={day.date}
                onPointerEnter={(e) => {
                  const {
                    offsetLeft: x,
                    offsetTop: y,
                    offsetWidth: size,
                    offsetParent,
                  } = e.currentTarget;
                  setHovered({
                    day,
                    x: x + size / 2,
                    y,
                    flip: x > (offsetParent?.clientWidth ?? 0) / 2,
                  });
                }}
                className={cn("aspect-square rounded-[4px]", LEVELS[level])}
              />
            );
          })}
        </div>
        {hovered && (
          <div
            aria-hidden
            className="pointer-events-none absolute z-10 pb-1.5 transition-[left,top] duration-100"
            style={{
              left: hovered.x,
              top: hovered.y,
              transform: `translate(${hovered.flip ? "-100%" : "0"}, -100%)`,
            }}
          >
            <DayCard day={hovered.day} />
          </div>
        )}
      </div>
    </section>
  );
}

/** The weekday with the most focus time, or the most finished tasks without any sessions. */
function BestWeekday({ days }: { days: ActivityDay[] }) {
  const focused = days.some((d) => d.minutes > 0);
  const totals = Array.from({ length: 7 }, () => 0);
  for (const day of days)
    totals[dayjs(day.date).day()] += focused ? day.minutes : day.tasks;
  const most = Math.max(...totals);
  if (most === 0) return null;
  const weekday = dayjs().day(totals.indexOf(most)).format("dddd");
  return (
    <section className="surface-card flex min-w-0 items-center gap-6 p-5">
      <Art name="calendar" className="size-28" />
      <div className="min-w-0 space-y-1">
        <h2 className="font-display text-[17px] font-semibold">
          {weekday}s are your best day
        </h2>
        <p className="text-sm text-ink-2">
          {focused
            ? `${hours(most)} of focus`
            : `${plural(most, "task")} finished`}{" "}
          on {weekday}s in the last six months.
        </p>
      </div>
    </section>
  );
}

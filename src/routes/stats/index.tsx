import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dayjs from "dayjs";
import { Timer, CheckSquare2, TrendingUp, Flame } from "lucide-react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  Legend,
} from "recharts";
import * as pomodoroQueries from "@/db/queries/pomodoro";
import type { PomodoroStats } from "@/db/queries/pomodoro";
import { useTabActive } from "@/components/layout/TabActive";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import { useDataChanged } from "@/lib/dataEvents";

const DAYS = 30;

export const Route = createFileRoute("/stats/")({
  component: () => null,
});

interface StatsData {
  overall: PomodoroStats;
  chart: ReturnType<typeof mergeChartData>;
}

export function StatsPage() {
  const { isActive } = useTabActive();
  const [data, setData] = useState<StatsData | null>(null);
  const [error, setError] = useState<unknown>(null);
  const latestLoad = useRef(0);

  const loadStats = useCallback(async () => {
    const load = ++latestLoad.current;
    setError(null);
    try {
      const [overall, sessions, tasks] = await Promise.all([
        pomodoroQueries.getOverallStats(),
        pomodoroQueries.getDailySessionCounts(DAYS),
        pomodoroQueries.getCompletedTasksCountByDay(DAYS),
      ]);
      if (load === latestLoad.current) {
        setData({ overall, chart: mergeChartData(sessions, tasks, DAYS) });
      }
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

  const hasTasks = useMemo(() => data?.chart.some((d) => d.tasks > 0) ?? false, [data]);

  if (!data) {
    return error !== null ? (
      <ErrorState
        className="h-full"
        title="Couldn't load your statistics"
        error={error}
        onRetry={() => void loadStats()}
      />
    ) : (
      <LoadingState className="h-full" label="Loading statistics..." />
    );
  }

  const { overall, chart: chartData } = data;
  if (overall.totalSessions === 0 && !hasTasks) {
    return (
      <EmptyState
        className="h-full"
        icon={Timer}
        title="No statistics yet"
        description="Finish a Pomodoro session or complete a task to see your progress here. The Pomodoro timer is in the Today window, which you can open from the sidebar."
      />
    );
  }

  return (
    <div className="mx-auto max-w-4xl p-6">
      <h1 className="text-2xl font-bold">Statistics</h1>
      {error !== null && (
        <p role="alert" className="mt-1 text-xs text-destructive">
          Couldn&apos;t refresh. These numbers may be out of date.{" "}
          <button className="underline" onClick={() => void loadStats()}>
            Retry
          </button>
        </p>
      )}

      <h2 className="mb-3 mt-6 text-sm font-semibold">All time</h2>
      <div className="mb-8 grid grid-cols-2 gap-4 md:grid-cols-4">
        <StatCard
          icon={Timer}
          label="Total Sessions"
          value={overall.totalSessions}
        />
        <StatCard
          icon={TrendingUp}
          label="Total Focus"
          value={`${Math.floor(overall.totalMinutes / 60)}h ${overall.totalMinutes % 60}m`}
        />
        <StatCard
          icon={CheckSquare2}
          label="Avg Duration"
          value={`${overall.averageDuration}m`}
        />
        <StatCard
          icon={Flame}
          label="Day Streak"
          value={overall.streak}
        />
      </div>

      {/* Pomodoro chart */}
      <div className="mb-8">
        <h2 className="mb-3 text-sm font-semibold">Sessions and completed tasks (last 30 days)</h2>
        <div className="rounded-xl border border-border/60 bg-muted/10 p-4">
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={chartData} margin={{ top: 5, right: 5, bottom: 5, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 10, fill: "var(--color-muted-foreground)" }}
                interval="preserveStartEnd"
              />
              <YAxis tick={{ fontSize: 10, fill: "var(--color-muted-foreground)" }} allowDecimals={false} />
              <Tooltip
                cursor={{ fill: "var(--color-muted)" }}
                contentStyle={{
                  backgroundColor: "var(--color-background)",
                  border: "1px solid var(--color-border)",
                  borderRadius: 8,
                  fontSize: 12,
                }}
              />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Bar dataKey="sessions" name="Pomodoro Sessions" fill="#007AFF" radius={[3, 3, 0, 0]} />
              <Bar dataKey="tasks" name="Tasks Completed" fill="#34C759" radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Focus minutes chart */}
      <div>
        <h2 className="mb-3 text-sm font-semibold">Focus minutes (last 30 days)</h2>
        <div className="rounded-xl border border-border/60 bg-muted/10 p-4">
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={chartData} margin={{ top: 5, right: 5, bottom: 5, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 10, fill: "var(--color-muted-foreground)" }}
                interval="preserveStartEnd"
              />
              <YAxis tick={{ fontSize: 10, fill: "var(--color-muted-foreground)" }} allowDecimals={false} />
              <Tooltip
                cursor={{ fill: "var(--color-muted)" }}
                contentStyle={{
                  backgroundColor: "var(--color-background)",
                  border: "1px solid var(--color-border)",
                  borderRadius: 8,
                  fontSize: 12,
                }}
              />
              <Bar dataKey="minutes" name="Focus Minutes" fill="#FF9500" radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}

function StatCard({
  icon: Icon,
  label,
  value,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: string | number;
}) {
  return (
    <div className="rounded-xl border border-border/60 bg-muted/10 p-4">
      <div className="mb-2 flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
        <Icon className="h-4 w-4 text-primary" />
      </div>
      <p className="text-2xl font-bold tabular-nums">{value}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}

function mergeChartData(
  sessions: Array<{ date: string; count: number; minutes: number }>,
  tasks: Array<{ date: string; count: number }>,
  days: number,
) {
  const map = new Map<string, { sessions: number; tasks: number; minutes: number }>();

  // Fill all days
  for (let i = days - 1; i >= 0; i--) {
    map.set(dayjs().subtract(i, "day").format("YYYY-MM-DD"), { sessions: 0, tasks: 0, minutes: 0 });
  }

  for (const s of sessions) {
    const entry = map.get(s.date);
    if (entry) {
      entry.sessions = s.count;
      entry.minutes = s.minutes;
    }
  }

  for (const t of tasks) {
    const entry = map.get(t.date);
    if (entry) {
      entry.tasks = t.count;
    }
  }

  return [...map.entries()].map(([date, data]) => ({
    date,
    label: dayjs(date).format("MMM D"),
    ...data,
  }));
}

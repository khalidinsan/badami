import dayjs from "dayjs";
import { sql } from "kysely";
import { db } from "@/db/client";
import { getCompletedTasksCountByDay, getDailySessionCounts } from "@/db/queries/pomodoro";

const WEEKS = 26;
const SHOWN_PROJECTS = 5;

export interface ActivityDay {
  date: string;
  sessions: number;
  minutes: number;
  tasks: number;
}

export interface ProjectTime {
  name: string;
  minutes: number;
}

export interface Activity {
  /** Whole weeks up to today, oldest first. Starts on the first day of a week. */
  days: ActivityDay[];
  /** Focus time of the last 30 days, most first */
  projects: ProjectTime[];
}

export async function loadActivity(): Promise<Activity> {
  const today = dayjs().startOf("day");
  const start = today.startOf("week").subtract(WEEKS - 1, "week");
  const count = Math.round(today.diff(start, "day", true)) + 1;
  // The same 30 days as the chart
  const since = today.subtract(29, "day").format("YYYY-MM-DD");

  const [sessions, tasks, projects] = await Promise.all([
    getDailySessionCounts(count),
    getCompletedTasksCountByDay(count),
    sql<{ name: string | null; minutes: number }>`
      SELECT p.name as name, SUM(s.duration_min) as minutes
      FROM pomodoro_sessions s
      LEFT JOIN tasks t ON t.id = s.task_id
      LEFT JOIN projects p ON p.id = t.project_id
      WHERE s.completed = 1 AND DATE(s.started_at, 'localtime') >= ${since}
      GROUP BY p.id
      ORDER BY minutes DESC
    `.execute(db),
  ]);

  const days = new Map<string, ActivityDay>();
  for (let i = 0; i < count; i++) {
    const date = start.add(i, "day").format("YYYY-MM-DD");
    days.set(date, { date, sessions: 0, minutes: 0, tasks: 0 });
  }
  for (const { date, count: finished, minutes } of sessions) {
    const day = days.get(date);
    if (day) Object.assign(day, { sessions: finished, minutes });
  }
  for (const { date, count: finished } of tasks) {
    const day = days.get(date);
    if (day) day.tasks = finished;
  }

  const rows = projects.rows.map((r) => ({
    name: r.name ?? "No project",
    minutes: Number(r.minutes),
  }));
  const rest = rows.slice(SHOWN_PROJECTS).reduce((sum, r) => sum + r.minutes, 0);
  return {
    days: [...days.values()],
    projects: [
      ...rows.slice(0, SHOWN_PROJECTS),
      ...(rest > 0 ? [{ name: "Everything else", minutes: rest }] : []),
    ],
  };
}

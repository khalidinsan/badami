import dayjs from "dayjs";
import {
  getCompletedTasksCountByDay,
  getDailySessionCounts,
  getOverallStats,
  type PomodoroStats,
} from "@/db/queries/pomodoro";

const DAYS = 30;

export interface DayStats {
  date: string;
  sessions: number;
  tasks: number;
  minutes: number;
}

export interface Statistics {
  overall: PomodoroStats;
  /** The last 30 days, oldest first */
  days: DayStats[];
}

/** The numbers on the Statistics page. */
export async function loadStatistics(): Promise<Statistics> {
  const [overall, sessions, tasks] = await Promise.all([
    getOverallStats(),
    getDailySessionCounts(DAYS),
    getCompletedTasksCountByDay(DAYS),
  ]);
  const days = new Map<string, DayStats>();
  for (let i = DAYS - 1; i >= 0; i--) {
    const date = dayjs().subtract(i, "day").format("YYYY-MM-DD");
    days.set(date, { date, sessions: 0, tasks: 0, minutes: 0 });
  }
  for (const { date, count, minutes } of sessions) {
    const day = days.get(date);
    if (day) Object.assign(day, { sessions: count, minutes });
  }
  for (const { date, count } of tasks) {
    const day = days.get(date);
    if (day) day.tasks = count;
  }
  return { overall, days: [...days.values()] };
}

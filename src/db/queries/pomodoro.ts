import { db } from "@/db/client";
import { sql } from "kysely";
import { v4 as uuidv4 } from "uuid";
import dayjs from "dayjs";
import { now, today } from "@/lib/dateUtils";
import type { PomodoroSessionRow } from "@/types/db";

export async function createPomodoroSession(data: {
  task_id?: string | null;
  duration_min: number;
  break_min: number;
}): Promise<PomodoroSessionRow> {
  const id = uuidv4();
  const started_at = now();

  await db
    .insertInto("pomodoro_sessions")
    .values({
      id,
      task_id: data.task_id ?? null,
      duration_min: data.duration_min,
      break_min: data.break_min,
      started_at,
      completed: 0,
    })
    .execute();

  return (await db
    .selectFrom("pomodoro_sessions")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst())!;
}

/** Finish a session. A session that already ended stays as it is. */
export async function endPomodoroSession(
  id: string,
  endedAt: string,
  completed: boolean,
): Promise<void> {
  await db
    .updateTable("pomodoro_sessions")
    .set({ ended_at: endedAt, completed: completed ? 1 : 0 })
    .where("id", "=", id)
    .where("ended_at", "is", null)
    .execute();
}

export async function setPomodoroSessionTask(id: string, taskId: string): Promise<void> {
  await db
    .updateTable("pomodoro_sessions")
    .set({ task_id: taskId })
    .where("id", "=", id)
    .execute();
}

export async function getTodaySessions(): Promise<PomodoroSessionRow[]> {
  return await db
    .selectFrom("pomodoro_sessions")
    .selectAll()
    .where("started_at", ">=", dayjs().startOf("day").toISOString())
    .orderBy("started_at", "desc")
    .execute();
}

// ─── Stats Queries ──────────────────────────────────────────────────

export async function getSessionsForTask(taskId: string): Promise<PomodoroSessionRow[]> {
  return await db
    .selectFrom("pomodoro_sessions")
    .selectAll()
    .where("task_id", "=", taskId)
    .where("completed", "=", 1)
    .orderBy("started_at", "desc")
    .execute();
}

export interface PomodoroStats {
  totalSessions: number;
  totalMinutes: number;
  averageDuration: number;
  /** Days in a row with a session, up to today, or up to yesterday while today has none yet */
  streak: number;
}

/** `days` are the local dates with a session, newest first. */
export function countStreak(days: string[], today: string): number {
  let expected = dayjs(today);
  if (days[0] !== today) expected = expected.subtract(1, "day");
  let streak = 0;
  for (const day of days) {
    if (day !== expected.format("YYYY-MM-DD")) break;
    streak++;
    expected = expected.subtract(1, "day");
  }
  return streak;
}

export async function getOverallStats(): Promise<PomodoroStats> {
  const result = await sql<{
    count: number;
    total_min: number;
    avg_min: number;
  }>`
    SELECT
      COUNT(*) as count,
      COALESCE(SUM(duration_min), 0) as total_min,
      COALESCE(AVG(duration_min), 0) as avg_min
    FROM pomodoro_sessions
    WHERE completed = 1
  `.execute(db);

  const row = result.rows[0] ?? { count: 0, total_min: 0, avg_min: 0 };

  const days = await sql<{ day: string }>`
    SELECT DISTINCT DATE(started_at, 'localtime') as day
    FROM pomodoro_sessions
    WHERE completed = 1
    ORDER BY day DESC
  `.execute(db);

  return {
    totalSessions: Number(row.count),
    totalMinutes: Number(row.total_min),
    averageDuration: Math.round(Number(row.avg_min)),
    streak: countStreak(
      days.rows.map((r) => r.day),
      today(),
    ),
  };
}

export async function getDailySessionCounts(days: number = 30): Promise<Array<{ date: string; count: number; minutes: number }>> {
  const since = dayjs().subtract(days, "day").format("YYYY-MM-DD");

  const result = await sql<{ day: string; count: number; minutes: number }>`
    SELECT DATE(started_at, 'localtime') as day, COUNT(*) as count, SUM(duration_min) as minutes
    FROM pomodoro_sessions
    WHERE completed = 1 AND DATE(started_at, 'localtime') >= ${since}
    GROUP BY day
    ORDER BY day ASC
  `.execute(db);

  return result.rows.map((r) => ({ date: r.day, count: Number(r.count), minutes: Number(r.minutes) }));
}

export async function getCompletedTasksCountByDay(days: number = 30): Promise<Array<{ date: string; count: number }>> {
  const since = dayjs().subtract(days, "day").format("YYYY-MM-DD");

  const result = await sql<{ day: string; count: number }>`
    SELECT DATE(completed_at, 'localtime') as day, COUNT(*) as count
    FROM tasks
    WHERE status = 'done' AND DATE(completed_at, 'localtime') >= ${since}
    GROUP BY day
    ORDER BY day ASC
  `.execute(db);

  return result.rows.map((r) => ({ date: r.day, count: Number(r.count) }));
}

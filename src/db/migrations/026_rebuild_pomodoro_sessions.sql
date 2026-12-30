-- Migration 026: Drop the reference to daily_plans from pomodoro_sessions.
-- 003 removed daily_plans, and 019 changed nothing because the table already
-- existed. With foreign keys on, every new focus session failed since then.
DROP TABLE IF EXISTS pomodoro_sessions_new;

CREATE TABLE pomodoro_sessions_new (
  id            TEXT PRIMARY KEY,
  task_id       TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  duration_min  INTEGER NOT NULL DEFAULT 25,
  break_min     INTEGER NOT NULL DEFAULT 5,
  started_at    TEXT NOT NULL,
  ended_at      TEXT,
  completed     INTEGER DEFAULT 0
);

INSERT INTO pomodoro_sessions_new (id, task_id, duration_min, break_min, started_at, ended_at, completed)
SELECT id, CASE WHEN task_id IN (SELECT id FROM tasks) THEN task_id END,
  duration_min, break_min, started_at, ended_at, completed
FROM pomodoro_sessions;

DROP TABLE pomodoro_sessions;

ALTER TABLE pomodoro_sessions_new RENAME TO pomodoro_sessions;

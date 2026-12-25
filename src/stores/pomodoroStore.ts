import { create } from "zustand";
import { sendNotification } from "@tauri-apps/plugin-notification";
import type { PomodoroSessionRow } from "@/types/db";
import * as pomodoroQueries from "@/db/queries/pomodoro";
import * as settingsQueries from "@/db/queries/settings";
import { toastError } from "@/lib/errors";

type Phase = "working" | "break";
type TimerStatus = "idle" | Phase | "paused";

interface EndedSession {
  id: string;
  endedAt: string;
  completed: boolean;
}

/** Survives closing the window. Times are timestamps, so sleep and slow timers don't matter. */
interface SavedTimer {
  status: TimerStatus;
  pausedFrom: Phase | null;
  /** When the running phase ends, in ms since the epoch */
  endsAt: number | null;
  secondsLeft: number;
  totalSeconds: number;
  breakMin: number;
  sessionId: string | null;
  /** The task in focus */
  linkedTaskId: string | null;
  /** The task whose focus session just ended, until the user answers what's next */
  finishedTaskId: string | null;
  /** Ended sessions that are not in the database yet */
  unsaved: EndedSession[];
}

interface PomodoroState extends SavedTimer {
  workMin: number;
  todaySessions: PomodoroSessionRow[];

  loadSettings: () => Promise<void>;
  /** Start a focus session. It replaces a break. */
  start: (taskId?: string | null) => Promise<void>;
  pause: () => void;
  resume: () => void;
  /** Stop, without counting the session */
  reset: () => void;
  /** Focus: go to the break without counting the session. Break: end it. */
  skip: () => void;
  /** Update the time that is left, and move on when the phase is over */
  tick: () => void;
  /** Focus on a task, starting the timer when no focus session runs. Null stops focusing. */
  focusTask: (taskId: string | null) => Promise<void>;
  dismissFinished: () => void;
  saveEndedSessions: () => Promise<void>;
  loadTodaySessions: () => Promise<void>;
}

const STORAGE_KEY = "badami_pomodoro";
const DEFAULT_WORK_MIN = 25;
const DEFAULT_BREAK_MIN = 5;

const STOPPED: SavedTimer = {
  status: "idle",
  pausedFrom: null,
  endsAt: null,
  secondsLeft: DEFAULT_WORK_MIN * 60,
  totalSeconds: DEFAULT_WORK_MIN * 60,
  breakMin: DEFAULT_BREAK_MIN,
  sessionId: null,
  linkedTaskId: null,
  finishedTaskId: null,
  unsaved: [],
};

function restoreTimer(): SavedTimer {
  try {
    return { ...STOPPED, ...JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") };
  } catch {
    return STOPPED;
  }
}

/** A setting in whole minutes, or the default when it holds something else. */
export function parseMinutes(value: string | undefined, fallback: number): number {
  const minutes = /^\s*\d+\s*$/.test(value ?? "") ? Number(value) : 0;
  return minutes >= 1 && minutes <= 24 * 60 ? minutes : fallback;
}

const secondsUntil = (time: number) => Math.max(0, Math.ceil((time - Date.now()) / 1000));

function notify(title: string, body: string) {
  try {
    sendNotification({ title, body });
  } catch (err) {
    console.error("Couldn't send the notification", err);
  }
}

export const usePomodoroStore = create<PomodoroState>((set, get) => {
  let starting = false;

  const idle = (workMin: number) => ({
    status: "idle" as const,
    pausedFrom: null,
    endsAt: null,
    secondsLeft: workMin * 60,
    totalSeconds: workMin * 60,
    sessionId: null,
    linkedTaskId: null,
  });

  const breakFrom = (time: number, breakMin: number) => {
    const endsAt = time + breakMin * 60_000;
    return {
      status: "break" as const,
      pausedFrom: null,
      endsAt,
      secondsLeft: secondsUntil(endsAt),
      totalSeconds: breakMin * 60,
      sessionId: null,
    };
  };

  /** Queue the current session to be saved. Merge it into the same update that ends it. */
  const endSession = (state: PomodoroState, time: number, completed: boolean) => ({
    unsaved: state.sessionId
      ? [
          ...state.unsaved,
          { id: state.sessionId, endedAt: new Date(time).toISOString(), completed },
        ]
      : state.unsaved,
  });

  return {
    ...restoreTimer(),
    workMin: DEFAULT_WORK_MIN,
    todaySessions: [],

    loadSettings: async () => {
      const settings = await settingsQueries.getSettings([
        "pomodoro_work_min",
        "pomodoro_break_min",
      ]);
      const workMin = parseMinutes(settings.pomodoro_work_min, DEFAULT_WORK_MIN);
      const breakMin = parseMinutes(settings.pomodoro_break_min, DEFAULT_BREAK_MIN);
      set((s) =>
        // A running timer keeps the lengths it started with.
        s.status === "idle" ? { workMin, breakMin, ...idle(workMin) } : { workMin },
      );
    },

    start: async (taskId = null) => {
      const { status, pausedFrom } = get();
      if (starting || status === "working" || pausedFrom === "working") return;
      starting = true;
      try {
        // End the break first, so the new settings apply.
        if (status !== "idle") set((s) => idle(s.workMin));
        await get().loadSettings();
        const { workMin, breakMin } = get();
        const session = await pomodoroQueries.createPomodoroSession({
          task_id: taskId,
          duration_min: workMin,
          break_min: breakMin,
        });
        const endsAt = Date.now() + workMin * 60_000;
        set({
          status: "working",
          endsAt,
          secondsLeft: workMin * 60,
          totalSeconds: workMin * 60,
          sessionId: session.id,
          linkedTaskId: taskId,
          finishedTaskId: null,
        });
      } catch (err) {
        toastError("Couldn't start the timer", err);
      } finally {
        starting = false;
      }
    },

    pause: () => {
      get().tick();
      const { status, endsAt } = get();
      if ((status !== "working" && status !== "break") || endsAt === null) return;
      set({ status: "paused", pausedFrom: status, endsAt: null, secondsLeft: secondsUntil(endsAt) });
    },

    resume: () => {
      const { pausedFrom, secondsLeft } = get();
      if (!pausedFrom) return;
      set({ status: pausedFrom, pausedFrom: null, endsAt: Date.now() + secondsLeft * 1000 });
    },

    reset: () => {
      get().tick();
      set((s) => ({ ...idle(s.workMin), ...endSession(s, Date.now(), false) }));
      void get().saveEndedSessions();
    },

    skip: () => {
      get().tick();
      const { status, pausedFrom } = get();
      const phase = pausedFrom ?? status;
      if (phase === "working") {
        const now = Date.now();
        set((s) => ({ ...breakFrom(now, s.breakMin), ...endSession(s, now, false) }));
        void get().saveEndedSessions();
      } else if (phase === "break") {
        set((s) => idle(s.workMin));
      }
    },

    tick: () => {
      const { status, endsAt } = get();
      if (endsAt === null) return;
      const now = Date.now();
      if (endsAt > now) {
        const secondsLeft = secondsUntil(endsAt);
        if (secondsLeft !== get().secondsLeft) set({ secondsLeft });
        return;
      }

      // Each update ends the phase, so a second tick can't record it again.
      if (status === "working") {
        set((s) => ({
          ...breakFrom(endsAt, s.breakMin),
          ...endSession(s, endsAt, true),
          finishedTaskId: s.linkedTaskId,
        }));
        void get().saveEndedSessions();
        // After a long sleep the break can be over too.
        if (get().endsAt! > now) notify("Focus session done", "Great work! Time for a break.");
        else get().tick();
      } else {
        set((s) => idle(s.workMin));
        notify("Break over", "Ready for another round?");
        void get().loadSettings().catch(console.error);
      }
    },

    focusTask: async (taskId) => {
      const { status, pausedFrom, sessionId } = get();
      if (!taskId) {
        set({ linkedTaskId: null });
        return;
      }
      if ((pausedFrom ?? status) !== "working" || !sessionId) return get().start(taskId);
      const previous = get().linkedTaskId;
      set({ linkedTaskId: taskId, finishedTaskId: null });
      try {
        await pomodoroQueries.setPomodoroSessionTask(sessionId, taskId);
      } catch (err) {
        if (get().linkedTaskId === taskId) set({ linkedTaskId: previous });
        toastError("Couldn't focus on this task", err);
      }
    },

    dismissFinished: () => set({ finishedTaskId: null }),

    saveEndedSessions: async () => {
      try {
        for (const session of get().unsaved) {
          await pomodoroQueries.endPomodoroSession(session.id, session.endedAt, session.completed);
          set((s) => ({ unsaved: s.unsaved.filter((u) => u.id !== session.id) }));
        }
      } catch (err) {
        toastError("Couldn't save the focus session", err, () => void get().saveEndedSessions());
      }
      await get().loadTodaySessions();
    },

    loadTodaySessions: async () => {
      try {
        set({ todaySessions: await pomodoroQueries.getTodaySessions() });
      } catch (err) {
        toastError("Couldn't load today's focus sessions", err);
      }
    },
  };
});

const SAVED_KEYS = Object.keys(STOPPED) as (keyof SavedTimer)[];

usePomodoroStore.subscribe((state, previous) => {
  // The time that is left follows from `endsAt`, so plain ticks need no write.
  if (SAVED_KEYS.every((k) => k === "secondsLeft" || state[k] === previous[k])) return;
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify(Object.fromEntries(SAVED_KEYS.map((k) => [k, state[k]]))),
  );
});

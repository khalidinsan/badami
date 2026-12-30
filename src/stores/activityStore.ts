import { create } from "zustand";

/** Something that Badami is doing for the user, shown in the Island. */
export interface Activity {
  /** Same id = same activity. A retry replaces the failed one. */
  id: string;
  state: "working" | "slow" | "success" | "failed" | "question";
  title: string;
  detail?: string;
  /** 0 to 1, when the total is known */
  progress?: number;
  startedAt: number;
  /** The server session that tells it itself. The Island leaves it out while that is on screen. */
  shownIn?: string;
  /** Stop it. Only when it can really be stopped. */
  onCancel?: () => void;
  /** Click on the Island: show where it happens */
  onOpen?: () => void;
  /** The one next step, for "failed" and "question" */
  action?: { label: string; run: () => void };
  /** A second, quiet answer, such as "Later". Without `run` it only dismisses. */
  secondary?: { label: string; run?: () => void };
}

type Ending = Pick<Activity, "title" | "detail" | "action" | "secondary" | "onOpen">;

interface ActivityState {
  /** Newest last */
  activities: Activity[];
  startActivity: (
    activity: Omit<Activity, "state" | "startedAt"> & { slowAfterMs?: number; slowDetail?: string },
  ) => void;
  /** Ignored when the activity has ended or was dismissed */
  updateActivity: (id: string, changes: Partial<Pick<Activity, "title" | "detail" | "progress">>) => void;
  /** Shown for a moment, then gone */
  finishActivity: (id: string, ending: Ending) => void;
  /** Stays until it is dismissed, retried, or acted on */
  failActivity: (id: string, ending: Ending) => void;
  /** Waits for an answer from the user */
  askActivity: (id: string, ending: Ending) => void;
  dismissActivity: (id: string) => void;
}

const SLOW_AFTER_MS = 5000;
export const SUCCESS_SHOWN_MS = 2600;

const timers = new Map<string, ReturnType<typeof setTimeout>>();
function setTimer(id: string, run: () => void, ms: number) {
  clearTimeout(timers.get(id));
  timers.set(id, setTimeout(run, ms));
}

export const useActivityStore = create<ActivityState>((set, get) => {
  const isRunning = (a: Activity) => a.state === "working" || a.state === "slow";
  const patch = (id: string, change: (a: Activity) => Activity) =>
    set((s) => ({ activities: s.activities.map((a) => (a.id === id ? change(a) : a)) }));
  const end = (id: string, state: Activity["state"], ending: Ending) => {
    clearTimeout(timers.get(id));
    const before = get().activities.find((a) => a.id === id);
    const startedAt = before?.startedAt ?? Date.now();
    set((s) => ({
      activities: [...s.activities.filter((a) => a.id !== id), { ...ending, id, state, startedAt, shownIn: before?.shownIn }],
    }));
  };

  return {
    activities: [],
    startActivity: ({ slowAfterMs = SLOW_AFTER_MS, slowDetail, ...activity }) => {
      set((s) => ({
        activities: [
          ...s.activities.filter((a) => a.id !== activity.id),
          { ...activity, state: "working", startedAt: Date.now() },
        ],
      }));
      setTimer(
        activity.id,
        () =>
          patch(activity.id, (a) =>
            // With a known progress the user can already see how it goes.
            a.state === "working" && a.progress === undefined
              ? { ...a, state: "slow", detail: slowDetail ?? "Taking longer than usual" }
              : a,
          ),
        slowAfterMs,
      );
    },
    updateActivity: (id, changes) => patch(id, (a) => (isRunning(a) ? { ...a, ...changes } : a)),
    finishActivity: (id, ending) => {
      end(id, "success", ending);
      setTimer(id, () => get().dismissActivity(id), SUCCESS_SHOWN_MS);
    },
    failActivity: (id, ending) => end(id, "failed", ending),
    askActivity: (id, ending) => end(id, "question", ending),
    dismissActivity: (id) => {
      clearTimeout(timers.get(id));
      timers.delete(id);
      set((s) => ({ activities: s.activities.filter((a) => a.id !== id) }));
    },
  };
});

const ORDER: Record<Activity["state"], number> = { question: 0, failed: 1, success: 2, working: 3, slow: 3 };

/** Questions first, then failures, what just ended, and what runs. The newest of each kind is first. */
export function sortActivities(activities: Activity[]): Activity[] {
  return [...activities].reverse().sort((a, b) => ORDER[a.state] - ORDER[b.state]);
}

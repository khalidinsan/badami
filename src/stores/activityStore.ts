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
  /** Stop it. Only when it can really be stopped. */
  onCancel?: () => void;
  /** Click on the Island: show where it happens */
  onOpen?: () => void;
  /** The one next step, for "failed" and "question" */
  action?: { label: string; run: () => void };
}

type Ending = Pick<Activity, "title" | "detail" | "action" | "onOpen">;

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
    const startedAt = get().activities.find((a) => a.id === id)?.startedAt ?? Date.now();
    set((s) => ({
      activities: [...s.activities.filter((a) => a.id !== id), { ...ending, id, state, startedAt }],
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

/** The one to show: a question first, then what runs, then what ended last. */
export function mainActivity(activities: Activity[]): Activity | undefined {
  const last = (states: Activity["state"][]) => {
    const matching = activities.filter((a) => states.includes(a.state));
    return matching[matching.length - 1] as Activity | undefined;
  };
  return last(["question"]) ?? last(["failed"]) ?? last(["success"]) ?? last(["working", "slow"]);
}

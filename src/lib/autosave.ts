import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

export type AutosaveStatus = "idle" | "pending" | "saving" | "saved" | "error";

interface Job {
  save: (value: any) => Promise<unknown>;
  /** Reads the newest unsaved value. Absent when everything is saved. */
  read?: () => unknown;
  timer?: ReturnType<typeof setTimeout>;
  running?: Promise<void>;
  /** The value being saved is no longer wanted, so a failure must not bring it back */
  cancelled?: boolean;
  status: AutosaveStatus;
  error?: unknown;
  listeners: Set<() => void>;
}

// Jobs outlive the component that made them, so leaving a screen, or a failed
// save, does not lose what was typed.
const jobs = new Map<string, Job>();

function getJob(key: string): Job {
  let job = jobs.get(key);
  if (!job) {
    job = { save: async () => {}, status: "idle", listeners: new Set() };
    jobs.set(key, job);
  }
  return job;
}

function setStatus(job: Job, status: AutosaveStatus, error?: unknown) {
  job.status = status;
  job.error = error;
  for (const listener of [...job.listeners]) listener();
}

/** Save now. Runs one save at a time per key and finishes with the newest value. */
export function flushAutosave(key: string): Promise<void> {
  const job = jobs.get(key);
  if (!job) return Promise.resolve();
  clearTimeout(job.timer);
  if (job.running) return job.running;
  if (!job.read) return Promise.resolve();

  job.running = (async () => {
    while (job.read) {
      const read = job.read;
      const value = read();
      // From here on a newer edit sets `read` again and gets its own save.
      job.read = undefined;
      setStatus(job, "saving");
      try {
        await job.save(value);
      } catch (err) {
        if (job.cancelled) break;
        job.read ??= () => value;
        setStatus(job, "error", err);
        return;
      }
    }
    clearTimeout(job.timer);
    setStatus(job, job.cancelled ? "idle" : "saved");
  })().finally(() => {
    job.running = undefined;
  });
  return job.running;
}

/** Save everything that is pending. Resolves to false when something could not be saved. */
export async function flushAllAutosaves(): Promise<boolean> {
  await Promise.all([...jobs.keys()].map(flushAutosave));
  return [...jobs.values()].every((job) => !job.read);
}

/** Drop a pending save, for example because the record was deleted. */
export function cancelAutosave(key: string) {
  const job = jobs.get(key);
  if (!job) return;
  clearTimeout(job.timer);
  job.read = undefined;
  job.cancelled = true;
  setStatus(job, "idle");
}

/** Whether an edit is still waiting to be saved. */
export function hasPendingAutosave(key: string): boolean {
  const job = jobs.get(key);
  return !!job && (!!job.read || !!job.running);
}

/** Queue a save outside React. Prefer `useAutosave` in components. */
export function scheduleAutosave<T>(
  key: string,
  read: () => T,
  save: (value: T) => Promise<unknown>,
  delay = 600,
) {
  const job = getJob(key);
  job.save = save;
  job.read = read;
  job.cancelled = false;
  if (job.status !== "saving") setStatus(job, "pending");
  clearTimeout(job.timer);
  job.timer = setTimeout(() => void flushAutosave(key), delay);
}

/**
 * Save edits shortly after the user stops typing.
 *
 * - `key` names the record and field, such as `page:${id}:content`. Use one key
 *   per value that is saved on its own.
 * - Edits are flushed on unmount and when `key` changes, always to the record
 *   they were made in.
 * - `save` has to reject when nothing was saved.
 */
export function useAutosave<T>(key: string, save: (value: T) => Promise<unknown>, delay = 600) {
  const saveRef = useRef(save);
  saveRef.current = save;

  useEffect(() => () => void flushAutosave(key), [key]);

  const subscribe = useCallback(
    (listener: () => void) => {
      const job = getJob(key);
      job.listeners.add(listener);
      return () => {
        job.listeners.delete(listener);
      };
    },
    [key],
  );
  const status = useSyncExternalStore(subscribe, () => jobs.get(key)?.status ?? "idle");

  /** Pass a function when building the value is expensive; it runs only when saving. */
  const schedule = useCallback(
    (value: T | (() => T)) => {
      const read = typeof value === "function" ? (value as () => T) : () => value;
      // Bound now: after a key change, `saveRef` belongs to another record.
      scheduleAutosave(key, read, saveRef.current, delay);
    },
    [key, delay],
  );
  const flush = useCallback(() => flushAutosave(key), [key]);

  return { status, error: jobs.get(key)?.error, schedule, flush, retry: flush };
}

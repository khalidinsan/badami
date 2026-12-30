import { create } from "zustand";
import { createElement } from "react";
import dayjs from "dayjs";
import { CalendarPlus, CalendarX, Folder } from "lucide-react";
import { toast } from "sonner";
import type { TaskRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";
import * as planningQueries from "@/db/queries/planning";
import * as taskQueries from "@/db/queries/tasks";
import type { CalendarEventData, ScheduledTask } from "@/db/queries/planning";
import { emitDataChanged } from "@/lib/dataEvents";
import { today } from "@/lib/dateUtils";
import { toastError } from "@/lib/errors";
import { saveNotes } from "@/lib/taskActions";
import { countTasks, tickTask, undoAction } from "@/lib/taskChanges";

export const AGENDA_DAYS = 30;
const agendaEnd = () =>
  dayjs()
    .add(AGENDA_DAYS - 1, "day")
    .format("YYYY-MM-DD");

/** The lists of this store. Each loads on its own, and only after a view asked for it. */
type Part = "tasks" | "overdue" | "pool" | "agenda" | "calendarEvents";

type TaskPatch = Partial<
  Pick<TaskRow, "status" | "priority" | "project_id" | "due_date" | "due_time">
>;

/** Lists are null until they have loaded once. Used by Planning and by the Today window. */
interface PlanningState {
  selectedDate: string;
  /** Tasks of the selected date */
  tasks: TaskRow[] | null;
  /** Open tasks that were due before today */
  overdue: TaskRow[] | null;
  /** Open tasks without a date */
  pool: TaskRow[] | null;
  /** Tasks of the next 30 days */
  agenda: TaskRow[] | null;
  calendarEvents: CalendarEventData[] | null;
  calendarRange: { start: string; end: string } | null;
  errors: Partial<Record<Part, unknown>>;

  selectDate: (date: string) => Promise<void>;
  setCalendarRange: (start: string, end: string) => Promise<void>;
  /** Load a list, and keep it up to date from then on */
  load: (part: Part) => Promise<void>;
  /** Quietly reload every list in use */
  refresh: () => Promise<void>;

  // Changes show at once. They roll back, tell the user, and resolve to false on failure.
  setStatus: (taskId: string, status: TaskStatus) => Promise<boolean>;
  updateTask: (taskId: string, patch: TaskPatch) => Promise<boolean>;
  /** Rejects on failure, for the editor to show */
  saveNotes: (taskId: string, content: string) => Promise<void>;
  /** Move a task to a date, or off the plan with null */
  scheduleTask: (taskId: string, date: string | null) => Promise<boolean>;
  createNote: (date: string, note: string, projectId?: string | null) => Promise<boolean>;
  importTasks: (tasks: ScheduledTask[], date: string) => Promise<boolean>;
  reorderTasks: (tasks: TaskRow[]) => Promise<void>;
}

type TaskLists = Pick<PlanningState, "tasks" | "overdue" | "pool" | "agenda">;

/** Put a changed task in the lists it belongs to, and take it out of the others. */
export function placeTask(
  state: TaskLists & Pick<PlanningState, "selectedDate">,
  task: TaskRow,
): TaskLists {
  const due = task.due_date;
  const isOpen = task.status === "todo" || task.status === "in_progress";
  const put = (list: TaskRow[] | null, belongs: boolean) => {
    if (!list) return null;
    if (!belongs) return list.filter((t) => t.id !== task.id);
    return list.some((t) => t.id === task.id)
      ? list.map((t) => (t.id === task.id ? task : t))
      : [...list, task];
  };
  return {
    tasks: put(state.tasks, due === state.selectedDate),
    overdue: put(state.overdue, !!due && due < today() && isOpen),
    pool: put(state.pool, !due && !task.parent_id && isOpen),
    agenda: put(state.agenda, !!due && due >= today() && due <= agendaEnd()),
  };
}

/**
 * New sort orders that make `tasks` keep the order they are in. Reuses the
 * present values, so the tasks keep their place among other lists.
 */
export function sortOrdersFor(
  tasks: Pick<TaskRow, "id" | "sort_order">[],
): { id: string; sort_order: number }[] {
  const orders = tasks.map((t) => t.sort_order).sort((a, b) => a - b);
  for (let i = 1; i < orders.length; i++) orders[i] = Math.max(orders[i], orders[i - 1] + 1);
  return tasks.map((t, i) => ({ id: t.id, sort_order: orders[i] }));
}

export const usePlanningStore = create<PlanningState>((set, get) => {
  // Newest request per list in use. Answers to older ones are ignored.
  const requests = new Map<Part, number>();
  // Writes run in order. While one is waiting, loaded rows would undo what the
  // user already sees, so loading is left to the refresh after the last write.
  let lastWrite: Promise<unknown> = Promise.resolve();
  let pendingWrites = 0;

  const fetchPart: Record<Part, () => Promise<Partial<PlanningState>>> = {
    tasks: async () => ({ tasks: await planningQueries.getTasksForDate(get().selectedDate) }),
    overdue: async () => ({ overdue: await planningQueries.getOverdueTasks(today()) }),
    pool: async () => ({ pool: await planningQueries.getUnscheduledTasks() }),
    agenda: async () => ({ agenda: await planningQueries.getTasksForRange(today(), agendaEnd()) }),
    calendarEvents: async () => {
      const range = get().calendarRange;
      if (!range) return {};
      return { calendarEvents: await planningQueries.getTasksForCalendar(range.start, range.end) };
    },
  };

  const setError = (part: Part, error: unknown) =>
    set((s) => ({ errors: { ...s.errors, [part]: error } }));

  const load = async (part: Part) => {
    const request = (requests.get(part) ?? 0) + 1;
    requests.set(part, request);
    if (pendingWrites > 0) return;
    const isCurrent = () => requests.get(part) === request && pendingWrites === 0;
    if (get().errors[part]) setError(part, undefined);
    try {
      const loaded = await fetchPart[part]();
      if (isCurrent()) set(loaded);
    } catch (err) {
      if (!isCurrent()) return;
      console.error(`Couldn't load ${part}`, err);
      setError(part, err);
    }
  };

  const refresh = async () => {
    if (pendingWrites > 0) return;
    await Promise.all([...requests.keys()].map(load));
  };

  const track = <T>(result: Promise<T>): Promise<T> => {
    pendingWrites++;
    return result.finally(() => {
      pendingWrites--;
      void refresh();
    });
  };

  const write = <T>(action: () => Promise<T>): Promise<T> => {
    const result = lastWrite.then(action);
    lastWrite = result.catch(() => {});
    return track(result);
  };

  const findTask = (id: string) => {
    const { tasks, overdue, pool, agenda } = get();
    for (const list of [tasks, overdue, pool, agenda]) {
      const task = list?.find((t) => t.id === id);
      if (task) return task;
    }
    return get().calendarEvents?.find((e) => e.id === id)?.task;
  };

  const shortDay = (date: string) => dayjs(date).format("MMM D");

  /** Say where a task went, with a way back */
  const answerMove = (task: TaskRow, date: string | null) => {
    toast.success(
      !date
        ? "Removed from this day"
        : task.due_date
          ? `Moved to ${shortDay(date)}`
          : `Added to ${shortDay(date)}`,
      {
        description: date
          ? task.title || "Untitled"
          : task.parent_id
            ? "It has no date now"
            : "It is under Not planned yet",
        icon: createElement(date ? CalendarPlus : CalendarX),
        action: undoAction([
          { id: task.id, from: { due_date: task.due_date }, to: { due_date: date } },
        ]),
      },
    );
  };

  const change = async (
    id: string,
    patch: TaskPatch,
    save: () => Promise<unknown>,
  ): Promise<boolean> => {
    const before = findTask(id);
    if (before) set((s) => placeTask(s, { ...before, ...patch }));
    try {
      await write(save);
      return true;
    } catch (err) {
      if (before) {
        const old = Object.fromEntries(
          Object.keys(patch).map((key) => [key, before[key as keyof TaskPatch]]),
        );
        set((s) => placeTask(s, { ...(findTask(id) ?? before), ...old }));
      }
      toastError("Couldn't update the task", err);
      return false;
    }
  };

  return {
    selectedDate: today(),
    tasks: null,
    overdue: null,
    pool: null,
    agenda: null,
    calendarEvents: null,
    calendarRange: null,
    errors: {},

    selectDate: (date) => {
      if (date !== get().selectedDate) set({ selectedDate: date, tasks: null });
      return load("tasks");
    },

    setCalendarRange: (start, end) => {
      set({ calendarRange: { start, end } });
      return load("calendarEvents");
    },

    load,
    refresh,

    setStatus: (id, status) => change(id, { status }, () => tickTask(id, status)),

    updateTask: (id, patch) =>
      change(id, patch, async () => {
        await taskQueries.updateTask(id, patch);
        emitDataChanged("tasks", id);
      }),

    saveNotes: async (id, content) => {
      const before = findTask(id);
      if (before) set((s) => placeTask(s, { ...before, content }));
      try {
        // Not queued: changing the status saves the notes first, from inside the queue.
        await track(saveNotes(id, content));
      } catch (err) {
        const task = findTask(id);
        if (before && task) set((s) => placeTask(s, { ...task, content: before.content }));
        throw err;
      }
    },

    scheduleTask: async (id, date) => {
      const before = findTask(id);
      const moved = await change(id, { due_date: date }, async () => {
        await planningQueries.setDueDate([id], date);
        emitDataChanged("tasks", id);
      });
      if (moved && before && before.due_date !== date) answerMove(before, date);
      return moved;
    },

    createNote: async (date, note, projectId) => {
      try {
        await write(async () => {
          await planningQueries.createScheduledNote(date, note, projectId);
          emitDataChanged("tasks");
        });
        return true;
      } catch (err) {
        toastError("Couldn't add the task", err);
        return false;
      }
    },

    importTasks: async (tasks, date) => {
      try {
        await write(async () => {
          await planningQueries.setDueDate(
            tasks.map((t) => t.id),
            date,
          );
          emitDataChanged("tasks");
        });
      } catch (err) {
        toastError("Couldn't import the tasks", err);
        return false;
      }

      const undo = async () => {
        try {
          await write(async () => {
            await planningQueries.restoreDueDates(tasks, date);
            emitDataChanged("tasks");
          });
        } catch (err) {
          toastError("Couldn't undo the import", err, undo);
        }
      };
      toast.success(`${countTasks(tasks.length)} moved to ${shortDay(date)}`, {
        icon: createElement(Folder),
        action: { label: "Undo", onClick: undo },
      });
      return true;
    },

    reorderTasks: async (tasks) => {
      const { selectedDate, tasks: before } = get();
      const orders = sortOrdersFor(tasks);
      const changed = orders.filter((o, i) => o.sort_order !== tasks[i].sort_order);
      set({ tasks: tasks.map((t, i) => ({ ...t, sort_order: orders[i].sort_order })) });
      try {
        await write(async () => {
          await taskQueries.reorderTasks(changed);
          emitDataChanged("tasks");
        });
      } catch (err) {
        if (get().selectedDate === selectedDate) set({ tasks: before });
        toastError("Couldn't save the new order", err);
      }
    },
  };
});

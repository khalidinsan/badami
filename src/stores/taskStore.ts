import { create } from "zustand";
import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import type { TaskRow, LabelRow } from "@/types/db";
import type { SmartListType, SmartListCounts, TaskSortBy, TaskStatus } from "@/types/task";
import * as taskQueries from "@/db/queries/tasks";
import * as labelQueries from "@/db/queries/labels";
import { emitDataChanged } from "@/lib/dataEvents";
import { now as nowISO } from "@/lib/dateUtils";
import { toastError } from "@/lib/errors";
import { setTasksStatus, setTaskStatus } from "@/lib/taskActions";

export type ViewMode = "list" | "board";

export interface TaskFilters {
  status?: string;
  priority?: string;
  project_id?: string;
  label_id?: string;
  search?: string;
  smart_list?: SmartListType;
  hide_completed?: boolean;
  date_from?: string;
  date_to?: string;
}

/** Fields that change at once. Text is saved by the task drawer, status by `setStatus`. */
export type TaskPatch = Partial<
  Pick<TaskRow, "priority" | "due_date" | "due_time" | "project_id" | "recurrence_rule">
>;

interface TaskState {
  tasks: TaskRow[];
  labels: LabelRow[];
  taskLabels: Map<string, LabelRow[]>;
  /** Holds only tasks that have subtasks */
  subtaskProgress: Map<string, { done: number; total: number }>;
  /** False until the first load succeeded */
  loaded: boolean;
  /** A load that the user asked for is running */
  loading: boolean;
  /** Why the list for the current filters could not be loaded */
  error: unknown;
  selectedTaskId: string | null;
  selectedIds: Set<string>;
  filters: TaskFilters;
  viewMode: ViewMode;
  sortBy: TaskSortBy;
  smartListCounts: SmartListCounts;

  loadTasks: (filters?: TaskFilters) => Promise<void>;
  /** Refresh after a change elsewhere, without any loading state */
  silentLoadTasks: () => Promise<void>;
  loadLabels: () => Promise<void>;
  /** Load the labels and subtask progress of these tasks */
  loadTaskMeta: (taskIds: string[]) => void;
  loadSmartListCounts: () => Promise<void>;
  setSortBy: (sortBy: TaskSortBy) => void;

  /** Rejects when the task was not added. The user has been told by then. */
  createTask: (data: {
    title: string;
    parent_id?: string | null;
    project_id?: string | null;
    priority?: string;
    due_date?: string | null;
    is_starred?: number;
    depth?: number;
    label_id?: string;
  }) => Promise<TaskRow>;
  // The actions below resolve to false when nothing was changed. They have
  // rolled back and told the user by then.
  updateTask: (id: string, data: TaskPatch) => Promise<boolean>;
  setStatus: (id: string, status: TaskStatus) => Promise<boolean>;
  toggleStar: (id: string) => Promise<boolean>;
  deleteTask: (id: string) => Promise<boolean>;
  reorderTasks: (updates: Array<{ id: string; sort_order: number }>) => Promise<boolean>;
  toggleTaskLabel: (taskId: string, label: LabelRow) => Promise<boolean>;

  setSelectedTaskId: (id: string | null) => void;
  setViewMode: (mode: ViewMode) => void;

  toggleSelectId: (id: string) => void;
  clearSelection: () => void;
  bulkComplete: () => Promise<boolean>;
  bulkDelete: () => Promise<boolean>;
  bulkSetPriority: (priority: string) => Promise<boolean>;
  bulkMoveToProject: (projectId: string | null) => Promise<boolean>;

  createLabel: (data: { name: string; color?: string }) => Promise<LabelRow>;
  deleteLabel: (id: string) => Promise<boolean>;
}

const countTasks = (count: number) => (count === 1 ? "1 task" : `${count} tasks`);

export const useTaskStore = create<TaskState>((set, get) => {
  // Only the newest load may write the list.
  let loadId = 0;
  // While a change is being saved, a load would bring back the old rows.
  let savesRunning = 0;

  async function fetchTasks() {
    const id = ++loadId;
    // The change that is being saved refreshes the list when it is done.
    if (savesRunning > 0) return;
    const { filters, sortBy } = get();
    try {
      const tasks = await taskQueries.getRootTasks({ ...filters, sort_by: sortBy });
      if (id !== loadId) return;
      const ids = new Set(tasks.map((t) => t.id));
      set((state) => ({
        tasks,
        loaded: true,
        loading: false,
        error: null,
        // Bulk actions must not reach tasks that are no longer on screen
        selectedIds: new Set([...state.selectedIds].filter((selected) => ids.has(selected))),
      }));
    } catch (err) {
      if (id !== loadId) return;
      console.error("Failed to load tasks", err);
      // A failed refresh keeps the list that is there.
      if (get().loading || !get().loaded) set({ loading: false, error: err });
    }
  }

  /** Show a change at once, save it, and take it back when saving fails. */
  async function save(
    failed: string,
    optimistic: (state: TaskState) => Partial<TaskState>,
    run: () => Promise<unknown>,
  ): Promise<boolean> {
    const before = get();
    const patch = optimistic(before);
    set(patch);
    savesRunning++;
    loadId++;
    try {
      await run();
      return true;
    } catch (err) {
      set(Object.fromEntries(Object.keys(patch).map((key) => [key, before[key as keyof TaskState]])));
      toastError(failed, err);
      return false;
    } finally {
      savesRunning--;
      void fetchTasks();
    }
  }

  const patchTasks = (state: TaskState, ids: Set<string>, data: Partial<TaskRow>) => ({
    tasks: state.tasks.map((t) => (ids.has(t.id) ? { ...t, ...data } : t)),
  });

  let metaIds = new Set<string>();

  async function fetchTaskMeta() {
    const ids = [...metaIds];
    metaIds = new Set();
    try {
      const [labels, progress] = await Promise.all([
        labelQueries.getLabelsForTasks(ids),
        taskQueries.getSubtaskProgressBatch(ids),
      ]);
      set((state) => {
        const subtaskProgress = new Map(state.subtaskProgress);
        for (const id of ids) {
          const value = progress.get(id);
          if (value) subtaskProgress.set(id, value);
          else subtaskProgress.delete(id);
        }
        return { taskLabels: new Map([...state.taskLabels, ...labels]), subtaskProgress };
      });
    } catch (err) {
      console.error("Failed to load task labels and progress", err);
    }
  }

  return {
    tasks: [],
    labels: [],
    taskLabels: new Map(),
    subtaskProgress: new Map(),
    loaded: false,
    loading: false,
    error: null,
    selectedTaskId: null,
    selectedIds: new Set(),
    filters: {},
    viewMode: "list",
    sortBy: "manual",
    smartListCounts: { inbox: 0, starred: 0, today: 0, tomorrow: 0, next7days: 0, overdue: 0 },

    loadTasks: async (filters) => {
      set({ loading: true, ...(filters && { filters }) });
      await fetchTasks();
    },

    silentLoadTasks: fetchTasks,

    loadLabels: async () => {
      try {
        set({ labels: await labelQueries.getLabels() });
      } catch (err) {
        console.error("Failed to load labels", err);
      }
    },

    loadTaskMeta: (taskIds) => {
      if (taskIds.length === 0) return;
      // Every project group asks for its own tasks. Collect them into one query.
      if (metaIds.size === 0) setTimeout(fetchTaskMeta);
      for (const id of taskIds) metaIds.add(id);
    },

    loadSmartListCounts: async () => {
      try {
        set({ smartListCounts: await taskQueries.getSmartListCounts() });
      } catch (err) {
        console.error("Failed to load smart list counts:", err);
      }
    },

    setSortBy: (sortBy) => {
      set({ sortBy });
      void get().loadTasks();
    },

    createTask: async ({ label_id, ...data }) => {
      const id = uuidv4();
      const timestamp = nowISO();
      const row: TaskRow = {
        id,
        parent_id: data.parent_id ?? null,
        project_id: data.project_id ?? null,
        title: data.title,
        content: null,
        status: "todo",
        priority: data.priority ?? "none",
        due_date: data.due_date ?? null,
        due_time: null,
        estimated_min: null,
        sort_order: get().tasks.reduce((max, t) => Math.max(max, t.sort_order), -1) + 1,
        depth: data.depth ?? 0,
        is_starred: data.is_starred ?? 0,
        recurrence_rule: null,
        recurrence_parent_id: null,
        created_at: timestamp,
        updated_at: timestamp,
        completed_at: null,
      };
      if (!row.parent_id) set((state) => ({ tasks: [...state.tasks, row] }));
      savesRunning++;
      loadId++;
      try {
        const task = await taskQueries.createTask({ ...data, id });
        if (label_id) {
          await labelQueries
            .addLabelToTask(id, label_id)
            .catch((err) => toastError("The task was added, but without its label", err));
        }
        emitDataChanged("tasks", id);
        return task;
      } catch (err) {
        set((state) => ({ tasks: state.tasks.filter((t) => t.id !== id) }));
        toastError(`Couldn't add "${data.title}"`, err);
        throw err;
      } finally {
        savesRunning--;
        void fetchTasks();
      }
    },

    updateTask: (id, data) =>
      save(
        "Couldn't update the task",
        (state) => patchTasks(state, new Set([id]), data),
        async () => {
          await taskQueries.updateTask(id, data);
          emitDataChanged("tasks", id);
        },
      ),

    setStatus: (id, status) =>
      save(
        "Couldn't change the task status",
        (state) =>
          patchTasks(state, new Set([id]), {
            status,
            completed_at: status === "done" || status === "cancelled" ? nowISO() : null,
          }),
        () => setTaskStatus(id, status),
      ),

    toggleStar: async (id) => {
      let starred: boolean;
      try {
        // Subtasks are not in `tasks`
        const task = get().tasks.find((t) => t.id === id) ?? (await taskQueries.getTaskById(id));
        if (!task) return false;
        starred = !task.is_starred;
      } catch (err) {
        toastError("Couldn't update the star", err);
        return false;
      }
      return save(
        "Couldn't update the star",
        (state) => patchTasks(state, new Set([id]), { is_starred: starred ? 1 : 0 }),
        async () => {
          await taskQueries.updateTask(id, { is_starred: starred ? 1 : 0 });
          emitDataChanged("tasks", id);
        },
      );
    },

    deleteTask: async (id) => {
      const deleted = await save(
        "Couldn't delete the task",
        (state) => ({ tasks: state.tasks.filter((t) => t.id !== id) }),
        async () => {
          await taskQueries.deleteTask(id);
          emitDataChanged("tasks", id);
        },
      );
      if (deleted && get().selectedTaskId === id) set({ selectedTaskId: null });
      return deleted;
    },

    reorderTasks: (updates) => {
      const order = new Map(updates.map((u) => [u.id, u.sort_order]));
      return save(
        "Couldn't save the new order",
        (state) => ({
          tasks: state.tasks
            .map((t) => ({ ...t, sort_order: order.get(t.id) ?? t.sort_order }))
            .sort((a, b) => a.sort_order - b.sort_order),
        }),
        async () => {
          await taskQueries.reorderTasks(updates);
          emitDataChanged("tasks");
        },
      );
    },

    toggleTaskLabel: async (taskId, label) => {
      const assigned = (get().taskLabels.get(taskId) ?? []).some((l) => l.id === label.id);
      const show = (on: boolean) =>
        set((state) => {
          const others = (state.taskLabels.get(taskId) ?? []).filter((l) => l.id !== label.id);
          return {
            taskLabels: new Map(state.taskLabels).set(taskId, on ? [...others, label] : others),
          };
        });
      show(!assigned);
      try {
        if (assigned) await labelQueries.removeLabelFromTask(taskId, label.id);
        else await labelQueries.addLabelToTask(taskId, label.id);
        emitDataChanged("tasks", taskId);
        return true;
      } catch (err) {
        show(assigned);
        toastError("Couldn't update the label", err);
        return false;
      }
    },

    setSelectedTaskId: (id) => set({ selectedTaskId: id }),
    setViewMode: (mode) => set({ viewMode: mode }),

    toggleSelectId: (id) =>
      set((state) => {
        const next = new Set(state.selectedIds);
        if (!next.delete(id)) next.add(id);
        return { selectedIds: next };
      }),

    clearSelection: () => set({ selectedIds: new Set() }),

    bulkComplete: async () => {
      const ids = get().selectedIds;
      const done = await save(
        "Couldn't complete the tasks",
        (state) => patchTasks(state, ids, { status: "done", completed_at: nowISO() }),
        () => setTasksStatus([...ids], "done"),
      );
      if (done) {
        get().clearSelection();
        toast.success(`${countTasks(ids.size)} completed`);
      }
      return done;
    },

    bulkDelete: async () => {
      const ids = get().selectedIds;
      const done = await save(
        "Couldn't delete the tasks",
        (state) => ({ tasks: state.tasks.filter((t) => !ids.has(t.id)) }),
        async () => {
          await taskQueries.bulkDeleteTasks([...ids]);
          emitDataChanged("tasks");
        },
      );
      if (done) {
        get().clearSelection();
        toast.success(`${countTasks(ids.size)} deleted`);
      }
      return done;
    },

    bulkSetPriority: async (priority) => {
      const ids = get().selectedIds;
      const done = await save(
        "Couldn't change the priority",
        (state) => patchTasks(state, ids, { priority }),
        async () => {
          await taskQueries.bulkUpdateTasks([...ids], { priority });
          emitDataChanged("tasks");
        },
      );
      if (done) {
        get().clearSelection();
        toast.success(`Priority changed for ${countTasks(ids.size)}`);
      }
      return done;
    },

    bulkMoveToProject: async (projectId) => {
      const ids = get().selectedIds;
      const done = await save(
        "Couldn't move the tasks",
        (state) => patchTasks(state, ids, { project_id: projectId }),
        async () => {
          await taskQueries.bulkUpdateTasks([...ids], { project_id: projectId });
          emitDataChanged("tasks");
        },
      );
      if (done) {
        get().clearSelection();
        toast.success(`${countTasks(ids.size)} moved`);
      }
      return done;
    },

    createLabel: async (data) => {
      const label = await labelQueries.createLabel(data);
      set((state) => ({
        labels: [...state.labels, label].sort((a, b) => a.name.localeCompare(b.name)),
      }));
      emitDataChanged("tasks");
      return label;
    },

    deleteLabel: async (id) => {
      try {
        await labelQueries.deleteLabel(id);
      } catch (err) {
        toastError("Couldn't delete the label", err);
        return false;
      }
      set((state) => ({
        labels: state.labels.filter((l) => l.id !== id),
        taskLabels: new Map(
          [...state.taskLabels].map(([taskId, labels]) => [
            taskId,
            labels.filter((l) => l.id !== id),
          ]),
        ),
      }));
      const { filters } = get();
      if (filters.label_id === id) void get().loadTasks({ ...filters, label_id: undefined });
      emitDataChanged("tasks");
      return true;
    },
  };
});

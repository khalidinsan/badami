import {
  createFileRoute,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { useState, useCallback, useRef, useEffect, useMemo } from "react";
import dayjs from "dayjs";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  Plus,
  List,
  LayoutGrid,
  Tag,
  X,
  Rows3,
  FolderKanban,
  ArrowUpDown,
  EyeOff,
  Eye,
  PanelLeft,
  CheckSquare,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import { useTabActive, useTabKeydown } from "@/components/layout/TabActive";
import { useActiveProjects, useTasks } from "@/hooks/useTasks";
import { TaskTree } from "@/components/tasks/TaskTree";
import { TaskBoard } from "@/components/tasks/TaskBoard";
import { TaskDetailDrawer } from "@/components/tasks/TaskDetailDrawer";
import { TaskFiltersBar } from "@/components/tasks/TaskFilters";
import { TaskSidebar } from "@/components/tasks/TaskSidebar";
import { BulkActionBar } from "@/components/tasks/BulkActionBar";
import { nextStatus } from "@/components/tasks/TaskCheckbox";
import * as labelQueries from "@/db/queries/labels";
import * as taskQueries from "@/db/queries/tasks";
import { confirmAction } from "@/lib/confirm";
import { today } from "@/lib/dateUtils";
import { errorText, toastError } from "@/lib/errors";
import { useOpenIntent } from "@/lib/openIntent";
import { confirmDeleteTask } from "@/lib/taskActions";
import { useTaskStore, type TaskFilters } from "@/stores/taskStore";
import type { LabelRow, ProjectRow, TaskRow } from "@/types/db";
import type { SmartListType, TaskSortBy, TaskStatus } from "@/types/task";

const SMART_LIST_TITLES: Record<SmartListType, string> = {
  inbox: "Inbox",
  starred: "Starred",
  today: "Today",
  tomorrow: "Tomorrow",
  next7days: "Next 7 Days",
  overdue: "Overdue",
};

/** Values that make a new task show up in the list that is on screen */
function defaultsFromFilters(f: TaskFilters) {
  const inRange = (date: string) =>
    (!f.date_from || date >= f.date_from) && (!f.date_to || date <= f.date_to);
  let due_date: string | null = null;
  if (f.smart_list === "today") due_date = today();
  else if (f.smart_list === "tomorrow" || f.smart_list === "next7days") {
    due_date = dayjs().add(1, "day").format("YYYY-MM-DD");
  } else if (f.date_from || f.date_to) {
    due_date = inRange(today()) ? today() : (f.date_from ?? f.date_to ?? null);
  }
  return {
    project_id: f.project_id,
    priority: f.priority,
    label_id: f.label_id,
    is_starred: f.smart_list === "starred" ? 1 : 0,
    due_date,
  };
}

export const Route = createFileRoute("/tasks/")({
  component: () => null,
  validateSearch: (search: Record<string, unknown>) => ({
    selected: typeof search.selected === "string" ? search.selected : undefined,
    list: typeof search.list === "string" ? (search.list as SmartListType) : undefined,
  }),
});

type TasksSearch = {
  selected?: string;
  list?: SmartListType;
};

/**
 * Tasks is rendered inside tab keep-alive (often while the URL is NOT /tasks).
 * `Route.useSearch()` throws "Invariant failed" when `/tasks/` is not an active
 * match — that blanked the whole app. Read search with shouldThrow:false.
 */
export function TasksPage() {
  const navigate = useNavigate();
  const { isActive } = useTabActive();
  // Soft read: undefined when /tasks is not the active match (keep-alive safe).
  const routeSearch = useSearch({
    from: "/tasks/",
    shouldThrow: false,
  }) as TasksSearch | undefined;

  const {
    tasks,
    labels,
    loaded,
    loading,
    error,
    selectedTaskId,
    filters,
    viewMode,
    sortBy,
    createTask,
    setStatus,
    toggleStar,
    updateTask,
    deleteTask,
    setSelectedTaskId,
    setViewMode,
    setSortBy,
    loadTasks,
    createLabel,
    deleteLabel,
    selectedIds,
    toggleSelectId,
    clearSelection,
    bulkComplete,
    bulkDelete,
    bulkSetPriority,
    bulkMoveToProject,
  } = useTasks();

  // The URL only brings requests in, such as a task from Quick Search. The store
  // holds the state, so the request is cleared once it is applied.
  const { selected: requestedTask, list: requestedList } = routeSearch ?? {};
  useEffect(() => {
    if (!isActive || (!requestedTask && !requestedList)) return;
    if (requestedTask) setSelectedTaskId(requestedTask);
    if (requestedList) void loadTasks({ smart_list: requestedList });
    void navigate({
      to: "/tasks",
      search: { selected: undefined, list: undefined },
      replace: true,
    });
  }, [isActive, requestedTask, requestedList, setSelectedTaskId, loadTasks, navigate]);

  const [newTitle, setNewTitle] = useState("");
  const [taskSidebarOpen, setTaskSidebarOpen] = useState(true);
  const [labelDialogOpen, setLabelDialogOpen] = useState(false);
  const [newLabelName, setNewLabelName] = useState("");
  const [newLabelColor, setNewLabelColor] = useState("#6b7280");
  const [labelError, setLabelError] = useState<string | null>(null);
  const [savingLabel, setSavingLabel] = useState(false);
  const [groupBy, setGroupBy] = useState<"none" | "project">("project");
  const projects = useActiveProjects();
  const [isDraggingTask, setIsDraggingTask] = useState(false);
  const [dragHoverTargetId, setDragHoverTargetId] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);

  const listRef = useRef<HTMLDivElement>(null);

  useOpenIntent("tasks", (intent) => {
    if (intent.type === "open") setSelectedTaskId(intent.id);
    else inputRef.current?.focus();
  });

  const handleDeleteTask = useCallback(
    async (task: Pick<TaskRow, "id" | "title">) => {
      try {
        if (await confirmDeleteTask(task.id, task.title)) await deleteTask(task.id);
      } catch (err) {
        toastError("Couldn't delete the task", err);
      }
    },
    [deleteTask],
  );

  // Arrow keys move between the tasks, and the other keys act on the focused one.
  useTabKeydown((e) => {
    if (selectedTaskId || e.defaultPrevented) return;
    if (e.repeat && !e.key.startsWith("Arrow")) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target as HTMLElement;
    if (
      target.isContentEditable ||
      target.closest("input, textarea, select, [role=menu], [role=listbox], [role=dialog], [role=alertdialog]")
    ) {
      return;
    }

    const focusedId = target.closest<HTMLElement>("[data-task-id]")?.dataset.taskId;

    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const rows = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-task-id]") ?? [])];
      if (rows.length === 0) return;
      e.preventDefault();
      const index = rows.findIndex((row) => row.dataset.taskId === focusedId);
      const next = index === -1 ? 0 : index + (e.key === "ArrowDown" ? 1 : -1);
      rows[Math.max(0, Math.min(next, rows.length - 1))].focus();
      return;
    }

    if (focusedId && (e.key === "d" || e.key === "s" || e.key === "Delete")) {
      e.preventDefault();
      if (e.key === "s") {
        void toggleStar(focusedId);
        return;
      }
      const act = (task: TaskRow | undefined) => {
        if (!task) return;
        if (e.key === "d") void setStatus(task.id, nextStatus(task.status as TaskStatus));
        else void handleDeleteTask(task);
      };
      const task = tasks.find((t) => t.id === focusedId);
      if (task) act(task);
      else {
        // Subtasks are not in the list of the store
        taskQueries
          .getTaskById(focusedId)
          .then(act)
          .catch((err) => toastError("Couldn't load the task", err));
      }
      return;
    }

    // "n" starts a new task. So does typing while nothing has the focus.
    if (e.key === "n") {
      e.preventDefault();
      inputRef.current?.focus();
    } else if (e.key.length === 1 && target === document.body) {
      inputRef.current?.focus();
    }
  });

  const handleCreateTask = async () => {
    const title = newTitle.trim();
    if (!title) return;
    // Clear input immediately for snappy UX
    setNewTitle("");
    inputRef.current?.focus();
    let created: TaskRow;
    try {
      created = await createTask({ title, ...defaultsFromFilters(filters) });
    } catch {
      // The store told the user. Give the text back, unless they typed on.
      setNewTitle((current) => current || title);
      return;
    }
    await useTaskStore.getState().silentLoadTasks();
    if (useTaskStore.getState().tasks.some((t) => t.id === created.id)) return;
    toast.success("Task added", {
      description: "It doesn't match the current list, so it isn't shown here.",
      action: { label: "Open", onClick: () => setSelectedTaskId(created.id) },
    });
  };

  const handleFilterChange = useCallback((f: TaskFilters) => void loadTasks(f), [loadTasks]);

  // Choosing a list in the sidebar replaces the other filters
  const showList = (f: TaskFilters) =>
    void loadTasks({ ...f, hide_completed: filters.hide_completed });

  const handleCreateLabel = async () => {
    const name = newLabelName.trim();
    if (!name || savingLabel) return;
    if (labels.some((l) => l.name.toLowerCase() === name.toLowerCase())) {
      setLabelError("A label with this name already exists.");
      return;
    }
    setSavingLabel(true);
    try {
      await createLabel({ name, color: newLabelColor });
      setNewLabelName("");
      setNewLabelColor("#6b7280");
      setLabelError(null);
    } catch (err) {
      setLabelError(
        /unique/i.test(errorText(err))
          ? "A label with this name already exists."
          : `Couldn't add the label. ${errorText(err)}`,
      );
    } finally {
      setSavingLabel(false);
    }
  };

  const handleDeleteLabel = async (label: LabelRow) => {
    try {
      const count = await labelQueries.countTasksWithLabel(label.id);
      const confirmed = await confirmAction({
        title: `Delete the label "${label.name}"?`,
        description:
          count === 0
            ? "No tasks use this label."
            : `It will be removed from ${count === 1 ? "1 task" : `${count} tasks`}. The tasks stay.`,
        confirmLabel: "Delete label",
        destructive: true,
      });
      if (confirmed) await deleteLabel(label.id);
    } catch (err) {
      toastError("Couldn't delete the label", err);
    }
  };

  const isFiltered = Object.values(filters).some(Boolean);
  const activeCount = tasks.filter(
    (t) => t.status !== "done" && t.status !== "cancelled",
  ).length;

  const activeTitle = (() => {
    if (filters.smart_list) return SMART_LIST_TITLES[filters.smart_list];
    if (filters.project_id) return projects.find((p) => p.id === filters.project_id)?.name ?? "Tasks";
    if (filters.label_id) return labels.find((l) => l.id === filters.label_id)?.name ?? "Tasks";
    return "All Tasks";
  })();

  return (
    <div className="flex h-full overflow-hidden">
      {/* Task sidebar */}
      <div
        inert={!taskSidebarOpen}
        className={cn("overflow-hidden transition-[width] duration-200", taskSidebarOpen ? "w-52" : "w-0")}
      >
        <TaskSidebar
          labels={labels}
          projects={projects}
          activeFilter={{
            smart_list: filters.smart_list,
            project_id: filters.project_id,
            label_id: filters.label_id,
          }}
          onSelectSmartList={(list) => showList({ smart_list: list })}
          onSelectProject={(projectId) => showList({ project_id: projectId })}
          onSelectLabel={(labelId) => showList({ label_id: labelId })}
          isDraggingTask={isDraggingTask}
          dragHoverProjectId={dragHoverTargetId}
        />
      </div>

      {/* Main area */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div className="flex-1 overflow-auto p-6">
          {/* Header */}
          <div className="flex items-start justify-between">
            <div className="flex items-start gap-3">
              <button
                onClick={() => setTaskSidebarOpen((o) => !o)}
                className="mt-1 flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                title={taskSidebarOpen ? "Hide sidebar" : "Show sidebar"}
                aria-label={taskSidebarOpen ? "Hide sidebar" : "Show sidebar"}
              >
                <PanelLeft className="h-4 w-4" />
              </button>
              <div>
                <h1 className="text-2xl font-bold">{activeTitle}</h1>
                <p className="mt-1 text-sm text-muted-foreground">
                  {loaded ? `${activeCount} active task${activeCount !== 1 ? "s" : ""}` : "\u00a0"}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {/* View toggle */}
              <Tabs
                value={viewMode}
                onValueChange={(v) => setViewMode(v as "list" | "board")}
              >
                <TabsList className="h-8">
                  <TabsTrigger value="list" aria-label="List view" className="h-6 px-2">
                    <List className="h-3.5 w-3.5" />
                  </TabsTrigger>
                  <TabsTrigger value="board" aria-label="Board view" className="h-6 px-2">
                    <LayoutGrid className="h-3.5 w-3.5" />
                  </TabsTrigger>
                </TabsList>
              </Tabs>

              {/* New Task */}
              <Button size="sm" onClick={() => inputRef.current?.focus()}>
                <Plus className="mr-1.5 h-4 w-4" />
                New Task
              </Button>
            </div>
          </div>

          {/* Toolbar */}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {/* Search + Filters */}
            <TaskFiltersBar
              filters={filters}
              labels={labels}
              projects={projects}
              onFilterChange={handleFilterChange}
            />

            <div className="ml-auto flex flex-wrap items-center gap-1.5">
              {/* Sort */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="sm" className="h-8 gap-1.5 text-muted-foreground hover:text-foreground">
                    <ArrowUpDown className="h-3.5 w-3.5" />
                    {sortBy !== "manual" ? (
                      <span className="text-xs capitalize">{sortBy.replace("_", " ")}</span>
                    ) : (
                      <span className="text-xs">Sort</span>
                    )}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuLabel>Sort by</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuRadioGroup value={sortBy} onValueChange={(v) => setSortBy(v as TaskSortBy)}>
                    <DropdownMenuRadioItem value="manual">Manual</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="due_date">Due Date</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="priority">Priority</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="title">Title (A–Z)</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="created_at">Date Created</DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>

              {/* Group by (list only) */}
              {viewMode === "list" && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="sm" className="h-8 gap-1.5 text-muted-foreground hover:text-foreground">
                      <Rows3 className="h-3.5 w-3.5" />
                      <span className="text-xs">{groupBy === "project" ? "By Project" : "Ungrouped"}</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuRadioGroup value={groupBy} onValueChange={(v) => setGroupBy(v as "none" | "project")}>
                      <DropdownMenuRadioItem value="none">No Grouping</DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="project">By Project</DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}

              {/* Hide done toggle */}
              <Button
                variant={filters.hide_completed ? "secondary" : "ghost"}
                size="sm"
                className="h-8 gap-1.5 text-xs text-muted-foreground hover:text-foreground"
                onClick={() => handleFilterChange({ ...filters, hide_completed: !filters.hide_completed })}
              >
                {filters.hide_completed ? (
                  <EyeOff className="h-3.5 w-3.5" />
                ) : (
                  <Eye className="h-3.5 w-3.5" />
                )}
                <span className="text-xs">{filters.hide_completed ? "Show done" : "Hide done"}</span>
              </Button>

              {/* Manage labels */}
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 text-muted-foreground hover:text-foreground"
                onClick={() => setLabelDialogOpen(true)}
                title="Manage labels"
                aria-label="Manage labels"
              >
                <Tag className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>

          <Separator className="my-4" />

          {/* Inline add task input */}
          <div className="mb-4 flex items-center gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 transition-colors focus-within:border-primary/40 focus-within:bg-background">
            <Plus className="h-4 w-4 shrink-0 text-muted-foreground/60" />
            <input
              ref={inputRef}
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleCreateTask();
              }}
              placeholder="Add a task... press Enter"
              aria-label="Add a task"
              className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground/40"
            />
          </div>

          {/* Task list / board */}
          <div
            ref={listRef}
            aria-busy={loading}
            className={cn(
              "transition-opacity duration-200",
              // Fast loads finish before the list gets dim
              loading && loaded && "opacity-60 delay-150",
            )}
          >
            {error ? (
              <ErrorState title="Couldn't load tasks" error={error} onRetry={() => loadTasks()} />
            ) : !loaded ? (
              <div className="space-y-1.5">
                {Array.from({ length: 7 }).map((_, i) => (
                  <div key={i} className="flex items-center gap-3 rounded-lg px-2 py-2">
                    <Skeleton className="h-4 w-4 rounded" />
                    <Skeleton className="h-4 flex-1" style={{ width: `${60 + (i % 3) * 15}%` }} />
                    <Skeleton className="h-4 w-14 rounded-full" />
                  </div>
                ))}
              </div>
            ) : tasks.length === 0 ? (
              isFiltered ? (
                <EmptyState
                  title="No matching tasks"
                  description="Nothing matches this list and its filters."
                  action={
                    <Button size="sm" variant="outline" onClick={() => loadTasks({})}>
                      Clear filters
                    </Button>
                  }
                />
              ) : (
                <EmptyState
                  icon={CheckSquare}
                  title="No tasks yet"
                  description="Type above and press Enter to create your first task."
                />
              )
            ) : viewMode === "list" ? (
              <GroupedTaskList
                tasks={tasks}
                groupBy={groupBy}
                projects={projects}
                selectedTaskId={selectedTaskId}
                onSelectTask={setSelectedTaskId}
                onDeleteTask={handleDeleteTask}
                pickedIds={selectedIds}
                onTogglePick={toggleSelectId}
                onMoveToProject={(taskId, projectId) => updateTask(taskId, { project_id: projectId })}
                onDragTaskStart={() => setIsDraggingTask(true)}
                onDragTaskEnd={() => { setIsDraggingTask(false); setDragHoverTargetId(null); }}
                onDragHoverChange={setDragHoverTargetId}
                dragHoverTargetId={dragHoverTargetId}
              />
            ) : (
              <TaskBoard
                tasks={tasks}
                selectedTaskId={selectedTaskId}
                onSelectTask={setSelectedTaskId}
                onMoveTask={(id, status) => void setStatus(id, status as TaskStatus)}
              />
            )}
          </div>
        </div>
      </div>

      {/* Detail drawer */}
      {selectedTaskId && (
        <TaskDetailDrawer
          taskId={selectedTaskId}
          onClose={() => setSelectedTaskId(null)}
        />
      )}

      {/* Bulk action bar */}
      <BulkActionBar
        count={selectedIds.size}
        projects={projects}
        onComplete={bulkComplete}
        onDelete={bulkDelete}
        onSetPriority={bulkSetPriority}
        onMoveToProject={bulkMoveToProject}
        onCancel={clearSelection}
      />

      {/* Label manager dialog */}
      <Dialog open={labelDialogOpen} onOpenChange={setLabelDialogOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Manage Labels</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {/* Existing labels */}
            <div className="space-y-1.5">
              {labels.map((label) => (
                <div
                  key={label.id}
                  className="flex items-center justify-between rounded-md px-2 py-1.5"
                >
                  <div className="flex items-center gap-2">
                    <span
                      className="h-3 w-3 rounded-full"
                      style={{ backgroundColor: label.color }}
                    />
                    <span className="text-sm">{label.name}</span>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 text-muted-foreground hover:text-destructive"
                    aria-label={`Delete label ${label.name}`}
                    onClick={() => handleDeleteLabel(label)}
                  >
                    <X className="h-3 w-3" />
                  </Button>
                </div>
              ))}
              {labels.length === 0 && (
                <p className="py-4 text-center text-xs text-muted-foreground">
                  No labels created yet
                </p>
              )}
            </div>

            <Separator />

            {/* Add label */}
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label="Label color"
                value={newLabelColor}
                onChange={(e) => setNewLabelColor(e.target.value)}
                className="h-7 w-7 cursor-pointer rounded border-none bg-transparent"
              />
              <Input
                value={newLabelName}
                onChange={(e) => {
                  setNewLabelName(e.target.value);
                  setLabelError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleCreateLabel();
                }}
                placeholder="Label name"
                aria-label="Label name"
                aria-invalid={!!labelError}
                className="h-7 flex-1 text-sm"
              />
              <Button
                size="sm"
                variant="outline"
                className="h-7"
                onClick={handleCreateLabel}
                disabled={!newLabelName.trim() || savingLabel}
              >
                Add
              </Button>
            </div>
            {labelError && (
              <p role="alert" className="text-xs text-destructive">
                {labelError}
              </p>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ——— Grouped task list component ———

interface GroupedTaskListProps {
  tasks: TaskRow[];
  groupBy: "none" | "project";
  projects: ProjectRow[];
  selectedTaskId: string | null;
  onSelectTask: (id: string) => void;
  onDeleteTask: (task: TaskRow) => void;
  pickedIds: Set<string>;
  onTogglePick: (id: string) => void;
  onMoveToProject: (taskId: string, projectId: string | null) => void;
  onDragTaskStart?: (taskId: string) => void;
  onDragTaskEnd?: () => void;
  onDragHoverChange?: (id: string | null) => void;
  dragHoverTargetId?: string | null;
}

function GroupedTaskList({
  tasks,
  groupBy,
  projects,
  selectedTaskId,
  onSelectTask,
  onDeleteTask,
  pickedIds,
  onTogglePick,
  onMoveToProject,
  onDragTaskStart,
  onDragTaskEnd,
  onDragHoverChange,
  dragHoverTargetId,
}: GroupedTaskListProps) {
  const groups = useMemo(() => {
    if (groupBy === "none") {
      return [{ key: "all", label: null, droppable: false, tasks }];
    }

    const map = new Map<string, TaskRow[]>();
    for (const task of tasks) {
      const key = task.project_id ?? "__none__";
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(task);
    }

    const sorted: { key: string; label: string | null; droppable: boolean; tasks: TaskRow[] }[] = [];

    // Projects first, sorted by name
    for (const project of projects) {
      const groupTasks = map.get(project.id);
      if (groupTasks && groupTasks.length > 0) {
        sorted.push({ key: project.id, label: project.name, droppable: true, tasks: groupTasks });
        map.delete(project.id);
      }
    }

    const noProjectTasks = map.get("__none__");
    if (noProjectTasks) {
      sorted.push({ key: "__none__", label: "No Project", droppable: true, tasks: noProjectTasks });
      map.delete("__none__");
    }

    // What is left belongs to projects that are not active
    const otherTasks = [...map.values()].flat();
    if (otherTasks.length > 0) {
      sorted.push({
        key: "__other__",
        label: "Archived or other project",
        droppable: false,
        tasks: otherTasks,
      });
    }

    return sorted;
  }, [tasks, groupBy, projects]);

  return (
    <div className="space-y-4">
      {groups.map((group) => {
        const isHoverTarget = group.droppable && dragHoverTargetId === group.key;
        return (
          <div
            key={group.key}
            data-droppable-group={group.droppable ? group.key : undefined}
            className={cn(
              "rounded-lg transition-colors",
              isHoverTarget && "bg-primary/5 ring-1 ring-primary/30",
            )}
          >
            {group.label !== null && (
              <div className={cn(
                "mb-1.5 flex items-center gap-2 px-1",
                isHoverTarget && "text-primary",
              )}>
                <FolderKanban className={cn(
                  "h-3.5 w-3.5",
                  isHoverTarget ? "text-primary" : "text-muted-foreground/60",
                )} />
                <span className={cn(
                  "text-xs font-semibold uppercase tracking-wider",
                  isHoverTarget ? "text-primary" : "text-muted-foreground",
                )}>
                  {group.label}
                </span>
                <span className="ml-auto text-[11px] text-muted-foreground/60">
                  {group.tasks.filter((t) => t.status !== "done" && t.status !== "cancelled").length} active
                </span>
              </div>
            )}
            <TaskTree
              tasks={group.tasks}
              selectedTaskId={selectedTaskId}
              onSelectTask={onSelectTask}
              onDeleteTask={onDeleteTask}
              pickedIds={pickedIds}
              onTogglePick={onTogglePick}
              projects={projects}
              onMoveToProject={onMoveToProject}
              onDragTaskStart={onDragTaskStart}
              onDragTaskEnd={onDragTaskEnd}
              onDragHoverChange={onDragHoverChange}
            />
          </div>
        );
      })}
    </div>
  );
}

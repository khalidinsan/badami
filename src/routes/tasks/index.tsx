import { createFileRoute } from "@tanstack/react-router";
import { useState, useCallback, useRef, useMemo } from "react";
import dayjs from "dayjs";
import { motion } from "framer-motion";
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
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { Segmented } from "@/components/ui/segmented";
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
import { ErrorState } from "@/components/ui/view-state";
import { useTabKeydown } from "@/components/layout/TabActive";
import { useActiveProjects, useTasks } from "@/hooks/useTasks";
import { TaskTree } from "@/components/tasks/TaskTree";
import { TaskBoard } from "@/components/tasks/TaskBoard";
import { TaskDetailDrawer } from "@/components/tasks/TaskDetailDrawer";
import { AllDoneCard, NoTasks } from "@/components/tasks/TaskEmptyStates";
import { ActiveFilterChips, SORT_LABELS, TaskFiltersBar, TaskSearch } from "@/components/tasks/TaskFilters";
import { TaskSidebar } from "@/components/tasks/TaskSidebar";
import { BulkActionBar } from "@/components/tasks/BulkActionBar";
import { nextStatus } from "@/components/tasks/TaskCheckbox";
import { isClosed } from "@/components/tasks/taskDisplay";
import { useSettledTasks } from "@/components/tasks/useSettledTasks";
import * as labelQueries from "@/db/queries/labels";
import * as taskQueries from "@/db/queries/tasks";
import { confirmAction } from "@/lib/confirm";
import { useShowing } from "@/lib/currentView";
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
  next7days: "Next 7 days",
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
});

/** More selected tasks than this are only counted for the assistant. */
const MAX_SHARED_IDS = 50;

export function TasksPage() {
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

  const [newTitle, setNewTitle] = useState("");
  // In a small window the lists would leave too little room for the tasks
  const [taskSidebarOpen, setTaskSidebarOpen] = useState(() => window.innerWidth >= 900);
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
    else if (intent.type === "list") void loadTasks({ smart_list: intent.list });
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

  const addTask = async (title: string) => {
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

  const handleCreateTask = () => {
    const title = newTitle.trim();
    if (!title) return;
    // Clear input immediately for snappy UX
    setNewTitle("");
    inputRef.current?.focus();
    void addTask(title);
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

  const { shown, leavingIds } = useSettledTasks(tasks, filters);
  const openTasks = tasks.filter((t) => !isClosed(t));
  const dueToday = openTasks.filter((t) => t.due_date === today()).length;
  const doneCount = tasks.filter((t) => t.status === "done").length;
  const allDone = doneCount > 0 && openTasks.length === 0 && !filters.search && !filters.status;

  const subtitle = !loaded
    ? "\u00a0"
    : openTasks.length > 0
      ? [`${openTasks.length} open`, dueToday > 0 && `${dueToday} due today`].filter(Boolean).join(", ")
      : allDone
        ? `Nothing left, ${doneCount} done`
        : "Nothing open";

  const activeTitle = (() => {
    if (filters.smart_list) return SMART_LIST_TITLES[filters.smart_list];
    if (filters.project_id) return projects.find((p) => p.id === filters.project_id)?.name ?? "Tasks";
    if (filters.label_id) return labels.find((l) => l.id === filters.label_id)?.name ?? "Tasks";
    return "All tasks";
  })();
  useShowing({ kind: "task_list", title: activeTitle });
  useShowing(
    selectedIds.size > 0
      ? {
          kind: "selected_tasks",
          title: `${selectedIds.size}`,
          details: { ids: [...selectedIds].slice(0, MAX_SHARED_IDS) },
        }
      : null,
  );

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <PageHeader
        title={activeTitle}
        subtitle={subtitle}
        actions={
          <Button onClick={() => inputRef.current?.focus()}>
            <Plus />
            New task
          </Button>
        }
      />

      {/* Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-6 pt-1 pb-3">
        <Button
          variant="ghost"
          size="icon-sm"
          className="-ml-1.5"
          onClick={() => setTaskSidebarOpen((o) => !o)}
          title={taskSidebarOpen ? "Hide lists" : "Show lists"}
          aria-label={taskSidebarOpen ? "Hide lists" : "Show lists"}
          aria-expanded={taskSidebarOpen}
        >
          <PanelLeft />
        </Button>
        <Segmented
          label="View"
          value={viewMode}
          onChange={setViewMode}
          options={[
            { value: "board", label: <><LayoutGrid className="size-3.5" />Board</> },
            { value: "list", label: <><List className="size-3.5" />List</> },
          ]}
        />
        <TaskSearch filters={filters} onFilterChange={handleFilterChange} />

        <div className="ml-auto flex flex-wrap items-center gap-0.5">
          <TaskFiltersBar
            filters={filters}
            labels={labels}
            projects={projects}
            onFilterChange={handleFilterChange}
          />

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="data-[state=open]:bg-track">
                <ArrowUpDown />
                Sort
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>Sort by</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuRadioGroup value={sortBy} onValueChange={(v) => setSortBy(v as TaskSortBy)}>
                {Object.entries(SORT_LABELS).map(([value, label]) => (
                  <DropdownMenuRadioItem key={value} value={value}>
                    {label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Group by (list only) */}
          {viewMode === "list" && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" className="data-[state=open]:bg-track">
                  <Rows3 />
                  {groupBy === "project" ? "By project" : "Not grouped"}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuRadioGroup value={groupBy} onValueChange={(v) => setGroupBy(v as "none" | "project")}>
                  <DropdownMenuRadioItem value="none">No grouping</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="project">By project</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          <Button
            variant="ghost"
            size="sm"
            onClick={() => handleFilterChange({ ...filters, hide_completed: !filters.hide_completed })}
          >
            {filters.hide_completed ? <Eye /> : <EyeOff />}
            {filters.hide_completed ? "Show done" : "Hide done"}
          </Button>

          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => setLabelDialogOpen(true)}
            title="Manage labels"
            aria-label="Manage labels"
          >
            <Tag />
          </Button>
        </div>
      </div>

      <ActiveFilterChips
        filters={filters}
        labels={labels}
        projects={projects}
        onFilterChange={handleFilterChange}
        sortBy={sortBy}
        onSortChange={setSortBy}
      />

      <div className="flex min-h-0 flex-1">
        {/* Task sidebar */}
        <div
          inert={!taskSidebarOpen}
          className={cn(
            "shrink-0 overflow-hidden transition-[width] duration-200",
            taskSidebarOpen ? "w-52" : "w-0",
          )}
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
        <div className="min-w-0 flex-1 overflow-auto px-6 pt-1 pb-24">
          {/* Inline add task input */}
          <div className="surface-card mb-4 flex h-11 items-center gap-2.5 px-4 focus-within:outline-2 focus-within:outline-primary/50">
            <Plus className="size-4 shrink-0 text-muted-foreground" />
            <input
              ref={inputRef}
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleCreateTask();
              }}
              placeholder="Add a task"
              aria-label="Add a task"
              className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
            {newTitle.trim() && (
              <span className="shrink-0 text-xs text-muted-foreground">Press Enter to add</span>
            )}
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
              <div className="surface-card p-3">
                {Array.from({ length: 7 }).map((_, i) => (
                  <div key={i} className="flex h-10 items-center gap-3 px-3">
                    <Skeleton className="size-[18px] shrink-0 rounded-full" />
                    <Skeleton className="h-4" style={{ width: `${35 + (i % 3) * 15}%` }} />
                    <Skeleton className="ml-auto h-4 w-14 shrink-0 rounded-full" />
                  </div>
                ))}
              </div>
            ) : shown.length === 0 ? (
              <NoTasks
                filters={filters}
                onFilterChange={handleFilterChange}
                onCreate={(title) => void addTask(title)}
                onStartTask={() => inputRef.current?.focus()}
              />
            ) : (
              <>
                {allDone && (
                  <motion.div
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ type: "spring", stiffness: 420, damping: 34 }}
                  >
                    <AllDoneCard count={doneCount} />
                  </motion.div>
                )}
                {viewMode === "list" ? (
                  <GroupedTaskList
                    tasks={shown}
                    leavingIds={leavingIds}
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
                    tasks={shown}
                    leavingIds={leavingIds}
                    projects={projects}
                    selectedTaskId={selectedTaskId}
                    onSelectTask={setSelectedTaskId}
                    onMoveTask={(id, status) => void setStatus(id, status)}
                    onAddTask={() => inputRef.current?.focus()}
                  />
                )}
              </>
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
        <DialogContent className="sm:max-w-sm" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>Manage labels</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {/* Existing labels */}
            <div className="space-y-0.5">
              {labels.map((label) => (
                <div
                  key={label.id}
                  className="flex items-center gap-2.5 rounded-xl py-1 pr-1 pl-3 transition-colors hover:bg-well"
                >
                  <span
                    className="size-3 shrink-0 rounded-full"
                    style={{ backgroundColor: label.color }}
                  />
                  <span className="min-w-0 flex-1 truncate text-sm">{label.name}</span>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="hover:text-danger-ink"
                    aria-label={`Delete label ${label.name}`}
                    onClick={() => handleDeleteLabel(label)}
                  >
                    <X />
                  </Button>
                </div>
              ))}
              {labels.length === 0 && (
                <p className="py-4 text-center text-[13px] text-muted-foreground">
                  No labels yet. Add the first one below.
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
                className="size-8 shrink-0 cursor-pointer rounded-lg border-none bg-transparent"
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
                className="flex-1"
              />
              <Button
                variant="secondary"
                onClick={handleCreateLabel}
                disabled={!newLabelName.trim()}
                loading={savingLabel}
              >
                {savingLabel ? "Adding" : "Add"}
              </Button>
            </div>
            {labelError && (
              <p role="alert" className="text-xs text-danger-ink">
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
  leavingIds?: Set<string>;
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
  leavingIds,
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
      sorted.push({ key: "__none__", label: "No project", droppable: true, tasks: noProjectTasks });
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
    <div className="surface-card space-y-5 p-3">
      {groups.map((group) => {
        const isHoverTarget = group.droppable && dragHoverTargetId === group.key;
        return (
          <section
            key={group.key}
            data-droppable-group={group.droppable ? group.key : undefined}
            className={cn(
              "rounded-xl transition-colors",
              isHoverTarget && "bg-blue-soft/60 ring-2 ring-primary/30",
            )}
          >
            {group.label !== null && (
              <div className="mb-1 flex h-8 items-center gap-2 px-2">
                <FolderKanban
                  className={cn("size-4 shrink-0", isHoverTarget ? "text-blue-ink" : "text-muted-foreground")}
                />
                <h2 className="min-w-0 truncate font-display text-[17px] font-semibold">{group.label}</h2>
                <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                  {group.tasks.filter((t) => !isClosed(t)).length} open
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
              leavingIds={leavingIds}
              projects={projects}
              onMoveToProject={onMoveToProject}
              onDragTaskStart={onDragTaskStart}
              onDragTaskEnd={onDragTaskEnd}
              onDragHoverChange={onDragHoverChange}
            />
          </section>
        );
      })}
    </div>
  );
}

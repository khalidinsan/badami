import { useEffect, useRef, useState, useCallback } from "react";
import {
  Check,
  Pin,
  PinOff,
  Plus,
  Palette,
  X,
  Timer,
  Filter,
  FolderKanban,
  Inbox,
  AArrowDown,
  AArrowUp,
  RotateCw,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { nextStatus, TaskCheckbox } from "@/components/tasks/TaskCheckbox";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import { StickyTaskActions } from "./StickyTaskActions";
import { StickyTaskExpand } from "./StickyTaskExpand";
import { QuickAddTask } from "./QuickAddTask";
import { formatTime, PomodoroTimer } from "./PomodoroTimer";
import { usePlanning } from "@/hooks/usePlanning";
import { usePomodoro } from "@/hooks/usePomodoro";
import { useStickyWindow } from "@/hooks/useStickyWindow";
import * as projectQueries from "@/db/queries/projects";
import { flushAllAutosaves } from "@/lib/autosave";
import { useDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import { confirmDeleteTask, discardTaskEdits, flushTaskEdits } from "@/lib/taskActions";
import type { TaskRow, ProjectRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { usePlanningStore } from "@/stores/planningStore";
import { usePomodoroStore } from "@/stores/pomodoroStore";
import { useSettingsStore } from "@/stores/settingsStore";

const FONT_SIZE_LEVELS = ["sm", "md", "lg"] as const;
type FontSizeLevel = (typeof FONT_SIZE_LEVELS)[number];

// Root font-size per level (in px). Since the today window is an isolated webview,
// changing document.documentElement.style.fontSize scales ALL rem-based Tailwind
// classes (text-xs, padding, icon sizes etc.) proportionally.
const FONT_SIZE_ROOT: Record<FontSizeLevel, string> = {
  sm: "15px",
  md: "17px",
  lg: "19px",
};

const STICKY_COLORS: {
  label: string;
  value: string;
  header: string;
  body: string;
  dot: string;
}[] = [
  {
    label: "Default",
    value: "default",
    header: "bg-[#007AFF]",
    body: "bg-card",
    dot: "bg-[#007AFF]",
  },
  {
    label: "Yellow",
    value: "yellow",
    header: "bg-amber-400",
    body: "bg-amber-50 dark:bg-amber-950/40",
    dot: "bg-amber-400",
  },
  {
    label: "Green",
    value: "green",
    header: "bg-emerald-500",
    body: "bg-emerald-50 dark:bg-emerald-950/40",
    dot: "bg-emerald-500",
  },
  {
    label: "Pink",
    value: "pink",
    header: "bg-pink-400",
    body: "bg-pink-50 dark:bg-pink-950/40",
    dot: "bg-pink-400",
  },
  {
    label: "Purple",
    value: "purple",
    header: "bg-violet-500",
    body: "bg-violet-50 dark:bg-violet-950/40",
    dot: "bg-violet-500",
  },
  {
    label: "Slate",
    value: "slate",
    header: "bg-slate-600",
    body: "bg-slate-50 dark:bg-slate-900",
    dot: "bg-slate-600",
  },
];

export function StickyNote() {
  const {
    tasks: todayTasks,
    overdue: overdueTasks,
    errors,
    load,
    refresh,
    setStatus,
    updateTask,
    deleteTask,
  } = usePlanning();
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [showQuickAdd, setShowQuickAdd] = useState(false);
  const [showPomodoro, setShowPomodoro] = useState(false);
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [filterProjectId, setFilterProjectId] = useState<string>("all");
  const deletingRef = useRef(false);

  usePomodoro();
  const focusedTaskId = usePomodoroStore((s) => s.linkedTaskId);
  const finishedTaskId = usePomodoroStore((s) => s.finishedTaskId);
  const { pinned, togglePin } = useStickyWindow();

  const { getSetting, saveSetting } = useSettingsStore();
  const stickyColor = getSetting("sticky_note_color", "default");
  const colorConfig =
    STICKY_COLORS.find((c) => c.value === stickyColor) ?? STICKY_COLORS[0];
  const stickyFontSize = getSetting("sticky_font_size", "md") as FontSizeLevel;

  // Apply root font-size for proportional scaling across all rem-based Tailwind classes
  useEffect(() => {
    const px = FONT_SIZE_ROOT[stickyFontSize] ?? "17px";
    document.documentElement.style.fontSize = px;
    return () => {
      document.documentElement.style.removeProperty("font-size");
    };
  }, [stickyFontSize]);

  const handleFontDecrease = () => {
    const idx = FONT_SIZE_LEVELS.indexOf(stickyFontSize);
    if (idx > 0) void saveSetting("sticky_font_size", FONT_SIZE_LEVELS[idx - 1]);
  };

  const handleFontIncrease = () => {
    const idx = FONT_SIZE_LEVELS.indexOf(stickyFontSize);
    if (idx < FONT_SIZE_LEVELS.length - 1) void saveSetting("sticky_font_size", FONT_SIZE_LEVELS[idx + 1]);
  };

  const loadProjects = useCallback(async () => {
    try {
      setProjects(await projectQueries.getProjects("active"));
    } catch (err) {
      toastError("Couldn't load projects", err);
    }
  }, []);

  useEffect(() => {
    void load("overdue");
    void loadProjects();
  }, [load, loadProjects]);
  useDataChanged(["projects"], () => void loadProjects());

  const handleRefresh = async () => {
    setRefreshing(true);
    await flushAllAutosaves();
    await Promise.all([refresh(), loadProjects()]);
    setRefreshing(false);
    const { errors } = usePlanningStore.getState();
    const error = errors.tasks ?? errors.overdue;
    if (error) toastError("Couldn't refresh the tasks", error, () => void handleRefresh());
  };

  const handleSetStatus = (taskId: string, status: TaskStatus) => void setStatus(taskId, status);
  const handlePriorityChange = (taskId: string, priority: string) =>
    void updateTask(taskId, { priority });
  const handleProjectChange = (taskId: string, projectId: string | null) =>
    void updateTask(taskId, { project_id: projectId });

  const handleDeleteTask = async (taskId: string) => {
    const task = [...(overdueTasks ?? []), ...(todayTasks ?? [])].find((t) => t.id === taskId);
    if (!task || deletingRef.current) return;
    deletingRef.current = true;
    try {
      if (!(await confirmDeleteTask(taskId, task.title || "Untitled"))) return;

      // Notes still being typed come back with the task when the delete fails.
      await flushTaskEdits(taskId);
      const position = visibleTasks.findIndex((t) => t.id === taskId);
      if (!(await deleteTask(taskId))) return;
      discardTaskEdits(taskId);
      const next = visibleTasks[position + 1] ?? visibleTasks[position - 1];
      setSelectedTaskId((selected) => (selected === taskId ? (next?.id ?? null) : selected));
      const pomodoro = usePomodoroStore.getState();
      if (pomodoro.linkedTaskId === taskId) void pomodoro.focusTask(null);
      if (pomodoro.finishedTaskId === taskId) pomodoro.dismissFinished();
    } catch (err) {
      toastError("Couldn't delete the task", err);
    } finally {
      deletingRef.current = false;
    }
  };

  const handleExpandToggle = (taskId: string) => {
    setExpandedTaskId((prev) => (prev === taskId ? null : taskId));
  };

  const handleFocusToggle = (taskId: string) =>
    void usePomodoroStore.getState().focusTask(focusedTaskId === taskId ? null : taskId);

  const handleClose = () => void getCurrentWindow().close();

  const handleOpenTask = async (taskId: string) => {
    try {
      // The main window shows the stored notes.
      await flushTaskEdits(taskId);
      await invoke("navigate_main_window", {
        path: `/tasks?selected=${encodeURIComponent(taskId)}`,
      });
    } catch (err) {
      toastError("Couldn't open the task", err);
    }
  };

  const handleFocusDone = async () => {
    if (!finishedTaskId) return;
    const { dismissFinished, linkedTaskId, focusTask } = usePomodoroStore.getState();
    dismissFinished();
    if (linkedTaskId === finishedTaskId) void focusTask(null);
    await setStatus(finishedTaskId, "done");
  };

  const handleFocusContinue = () => void usePomodoroStore.getState().start(finishedTaskId);

  // ── Keyboard shortcuts ──
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (target.closest("[role=dialog],[role=alertdialog],[role=menu],[role=listbox]")) return;
      const isInput =
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable;

      if (e.key === "Escape") {
        if (showPomodoro) setShowPomodoro(false);
        else if (expandedTaskId) setExpandedTaskId(null);
        else setSelectedTaskId(null);
        return;
      }

      if (isInput) return;

      if (e.key === "n") {
        e.preventDefault();
        setShowQuickAdd(true);
        return;
      }

      // The tasks are not visible behind the timer.
      if (showPomodoro) return;

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (visibleTasks.length === 0) return;
        const currentIdx = visibleTasks.findIndex((t) => t.id === selectedTaskId);
        const nextIdx =
          e.key === "ArrowDown"
            ? Math.min(currentIdx + 1, visibleTasks.length - 1)
            : Math.max(currentIdx - 1, 0);
        setSelectedTaskId(visibleTasks[nextIdx].id);
        return;
      }

      const selected = visibleTasks.find((t) => t.id === selectedTaskId);
      if (!selected || e.repeat) return;

      if (e.key === " ") {
        // Space presses a focused button.
        if (target.closest("button")) return;
        e.preventDefault();
        handleSetStatus(selected.id, nextStatus(selected.status as TaskStatus));
      } else if (e.key === "e" || e.key === "p") {
        // The expanded task has the priority and the other details.
        e.preventDefault();
        handleExpandToggle(selected.id);
      } else if (e.key === "f") {
        e.preventDefault();
        handleFocusToggle(selected.id);
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        void handleDeleteTask(selected.id);
      }
    };

    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  });

  const filterTask = (t: TaskRow) =>
    filterProjectId === "all" ||
    (filterProjectId === "inbox" ? !t.project_id : t.project_id === filterProjectId);

  const filteredOverdue = (overdueTasks ?? []).filter(filterTask);
  const filteredToday = (todayTasks ?? []).filter(filterTask);
  const visibleTasks = [...filteredOverdue, ...filteredToday];
  const loadError = errors.tasks ?? errors.overdue;
  const isFocusVisible = visibleTasks.some((t) => t.id === focusedTaskId);
  const completedCount = visibleTasks.filter(
    (t) => t.status === "done" || t.status === "cancelled",
  ).length;
  const totalCount = visibleTasks.length;
  const progress = totalCount > 0 ? (completedCount / totalCount) * 100 : 0;

  // Counts per project for filter dropdown
  const allUnfiltered = [...(overdueTasks ?? []), ...(todayTasks ?? [])];
  const projectCounts = new Map<string, number>();
  let inboxCount = 0;
  for (const t of allUnfiltered) {
    if (t.project_id) {
      projectCounts.set(t.project_id, (projectCounts.get(t.project_id) ?? 0) + 1);
    } else {
      inboxCount++;
    }
  }

  return (
    <div
      className={cn(
        "relative flex h-screen flex-col",
        colorConfig.body,
      )}
    >
      {/* ── Custom title bar + progress bar integrated ── */}
      {/* data-tauri-drag-region enables dragging; data-tauri-no-drag on buttons prevents interference */}
      <div
        className={cn(
          "relative shrink-0 select-none",
          colorConfig.header,
        )}
        data-tauri-drag-region
      >
        <div className="flex items-center justify-between px-3 py-2" data-tauri-drag-region>
          {/* Left: title + counter — draggable */}
          <span className="text-[0.6875rem] font-semibold text-white/90" data-tauri-drag-region>
            Today
            {totalCount > 0 && (
              <span className="ml-1.5 font-normal text-white/60">
                {completedCount}/{totalCount}
              </span>
            )}
          </span>

          {/* Focus badge */}
          {focusedTaskId && (
            <span className="ml-2 max-w-[100px] truncate rounded-full bg-white/20 px-2 py-0.5 text-[0.5625rem] font-medium text-white/90" data-tauri-drag-region>
              Focusing
            </span>
          )}

          {/* Right: Palette, Font size, Pin, Close — NOT draggable */}
          <div className="flex items-center gap-0.5" data-tauri-no-drag>
          {/* Font size decrease */}
          <button
            onClick={handleFontDecrease}
            disabled={stickyFontSize === "sm"}
            className="flex h-5 w-5 items-center justify-center rounded text-white/60 transition-colors hover:bg-white/15 hover:text-white disabled:cursor-not-allowed disabled:opacity-30"
            title="Decrease font size"
            aria-label="Decrease font size"
          >
            <AArrowDown className="h-3 w-3" />
          </button>
          {/* Font size increase */}
          <button
            onClick={handleFontIncrease}
            disabled={stickyFontSize === "lg"}
            className="flex h-5 w-5 items-center justify-center rounded text-white/60 transition-colors hover:bg-white/15 hover:text-white disabled:cursor-not-allowed disabled:opacity-30"
            title="Increase font size"
            aria-label="Increase font size"
          >
            <AArrowUp className="h-3 w-3" />
          </button>
          {/* Color picker */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                className="flex h-5 w-5 items-center justify-center rounded text-white/60 transition-colors hover:bg-white/15 hover:text-white"
                title="Change color"
                aria-label="Change color"
              >
                <Palette className="h-3 w-3" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[110px]">
              {STICKY_COLORS.map((c) => (
                <DropdownMenuItem
                  key={c.value}
                  onClick={() => void saveSetting("sticky_note_color", c.value)}
                  className="gap-2 text-xs"
                >
                  <div className={cn("h-3 w-3 rounded-full", c.dot)} />
                  {c.label}
                  {stickyColor === c.value && (
                    <Check className="ml-auto h-3 w-3" />
                  )}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Filter by project */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                className={cn(
                  "flex h-5 w-5 items-center justify-center rounded transition-colors",
                  filterProjectId !== "all"
                    ? "bg-white/25 text-white"
                    : "text-white/60 hover:bg-white/15 hover:text-white",
                )}
                title="Filter by project"
                aria-label="Filter by project"
              >
                <Filter className="h-3 w-3" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[140px]">
              <DropdownMenuItem
                onClick={() => setFilterProjectId("all")}
                className="gap-2 text-xs"
              >
                All Tasks
                <span className="ml-auto text-[10px] text-muted-foreground">
                  {allUnfiltered.length}
                </span>
                {filterProjectId === "all" && (
                  <Check className="ml-1 h-3 w-3" />
                )}
              </DropdownMenuItem>
              {inboxCount > 0 && (
                <DropdownMenuItem
                  onClick={() => setFilterProjectId("inbox")}
                  className="gap-2 text-xs"
                >
                  <Inbox className="h-3 w-3 text-muted-foreground/50" />
                  Inbox
                  <span className="ml-auto text-[10px] text-muted-foreground">
                    {inboxCount}
                  </span>
                  {filterProjectId === "inbox" && (
                    <Check className="ml-1 h-3 w-3" />
                  )}
                </DropdownMenuItem>
              )}
              {projects
                .filter((p) => projectCounts.has(p.id))
                .map((p) => (
                  <DropdownMenuItem
                    key={p.id}
                    onClick={() => setFilterProjectId(p.id)}
                    className="gap-2 text-xs"
                  >
                    <FolderKanban className="h-3 w-3 text-muted-foreground/50" />
                    <span className="max-w-[100px] truncate">{p.name}</span>
                    <span className="ml-auto text-[10px] text-muted-foreground">
                      {projectCounts.get(p.id)}
                    </span>
                    {filterProjectId === p.id && (
                      <Check className="ml-1 h-3 w-3" />
                    )}
                  </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Pin toggle */}
          <button
            onClick={() => void togglePin()}
            className="flex h-5 w-5 items-center justify-center rounded text-white/60 transition-colors hover:bg-white/15 hover:text-white"
            title={pinned ? "Unpin from top" : "Pin on top"}
            aria-label={pinned ? "Unpin from top" : "Pin on top"}
          >
            {pinned ? (
              <Pin className="h-3 w-3" />
            ) : (
              <PinOff className="h-3 w-3" />
            )}
          </button>

          {/* Refresh */}
          <button
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            className="flex h-5 w-5 items-center justify-center rounded text-white/60 transition-colors hover:bg-white/15 hover:text-white"
            title="Refresh"
            aria-label="Refresh"
          >
            <RotateCw className={cn("h-3 w-3", refreshing && "animate-spin")} />
          </button>

          {/* Close */}
          <button
            onClick={handleClose}
            className="flex h-5 w-5 items-center justify-center rounded text-white/60 transition-colors hover:bg-white/15 hover:text-white"
            title="Close"
            aria-label="Close"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
        </div>

        {/* Progress bar — white strip at bottom of header */}
        <div className="h-0.5 w-full bg-black/10">
          <div
            className="h-full bg-white/60 transition-all duration-500"
            style={{ width: totalCount > 0 ? `${progress}%` : "0%" }}
          />
        </div>
      </div>

      {/* ── Body: either Task list OR Pomodoro (swapped view) ── */}
      {showPomodoro ? (
        <div className="flex flex-1 flex-col items-center justify-center overflow-y-auto" data-tauri-no-drag>
          <PomodoroTimer compact={false} onBackToTasks={() => setShowPomodoro(false)} />
        </div>
      ) : (
        <>
          {/* ── Task list ── */}
          <ScrollArea className="flex-1">
            <div className="space-y-0 px-2 py-1.5">
          {!todayTasks || !overdueTasks ? (
            loadError ? (
              <ErrorState
                compact
                title="Couldn't load today's tasks"
                error={loadError}
                onRetry={() => {
                  void load("tasks");
                  void load("overdue");
                }}
              />
            ) : (
              <LoadingState compact />
            )
          ) : visibleTasks.length === 0 ? (
            filterProjectId === "all" ? (
              <EmptyState compact title="No tasks for today" />
            ) : (
              <EmptyState
                compact
                title="No tasks for today in this project"
                action={
                  <button
                    onClick={() => setFilterProjectId("all")}
                    className="text-xs text-primary hover:underline"
                  >
                    Show all tasks
                  </button>
                }
              />
            )
          ) : (
            <>
              {/* Overdue section */}
              {filteredOverdue.length > 0 && (
                <div className="mb-1">
                  <p className="px-2 pb-1 pt-1.5 text-[0.625rem] font-semibold uppercase tracking-wider text-red-500">
                    Overdue
                  </p>
                  <AnimatePresence initial={false}>
                    {filteredOverdue.map((task) => (
                      <StickyTaskRow
                        key={task.id}
                        task={task}
                        projects={projects}
                        expanded={expandedTaskId === task.id}
                        focused={focusedTaskId === task.id}
                        dimmed={isFocusVisible && focusedTaskId !== task.id}
                        selected={selectedTaskId === task.id}
                        onSetStatus={handleSetStatus}
                        onExpandToggle={handleExpandToggle}
                        onOpenTask={handleOpenTask}
                        onPriorityChange={handlePriorityChange}
                        onProjectChange={handleProjectChange}
                        onDelete={handleDeleteTask}
                        onFocus={handleFocusToggle}
                        isOverdue
                      />
                    ))}
                  </AnimatePresence>
                </div>
              )}

              {/* Today section */}
              {filteredToday.length > 0 && (
                <div>
                  {filteredOverdue.length > 0 && (
                    <p className="px-2 pb-1 pt-1.5 text-[0.625rem] font-semibold uppercase tracking-wider text-muted-foreground">
                      Today
                    </p>
                  )}
                  <AnimatePresence initial={false}>
                    {filteredToday.map((task) => (
                      <StickyTaskRow
                        key={task.id}
                        task={task}
                        projects={projects}
                        expanded={expandedTaskId === task.id}
                        focused={focusedTaskId === task.id}
                        dimmed={isFocusVisible && focusedTaskId !== task.id}
                        selected={selectedTaskId === task.id}
                        onSetStatus={handleSetStatus}
                        onExpandToggle={handleExpandToggle}
                        onOpenTask={handleOpenTask}
                        onPriorityChange={handlePriorityChange}
                        onProjectChange={handleProjectChange}
                        onDelete={handleDeleteTask}
                        onFocus={handleFocusToggle}
                      />
                    ))}
                  </AnimatePresence>
                </div>
              )}
            </>
          )}
        </div>
      </ScrollArea>
        </>
      )}

      {/* ── Quick add ── */}
      <div className="shrink-0 border-t border-black/10 px-2.5 py-1.5">
        <AnimatePresence initial={false}>
          {showQuickAdd ? (
            <motion.div
              key="quickadd"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 4 }}
              transition={{ duration: 0.12 }}
            >
              <QuickAddTask
                projects={projects}
                defaultProject={projects.find((p) => p.id === filterProjectId)}
                onAdded={(projectId) => {
                  setShowQuickAdd(false);
                  // Don't let the filter hide the new task
                  if (filterProjectId !== (projectId ?? "inbox")) setFilterProjectId("all");
                }}
                onCancel={() => setShowQuickAdd(false)}
                autoFocus
              />
            </motion.div>
          ) : (
            <div className="flex items-center gap-1">
              <button
                key="addBtn"
                onClick={() => setShowQuickAdd(true)}
                className="flex flex-1 items-center gap-2 rounded-md px-2 py-1 text-xs text-muted-foreground/60 transition-colors hover:bg-black/5 hover:text-muted-foreground dark:hover:bg-white/5"
              >
                <Plus className="h-3 w-3" />
                Add task
              </button>
              {/* Mini pomodoro indicator when timer is active but viewing tasks */}
              {!showPomodoro && <MiniTimer onClick={() => setShowPomodoro(true)} />}
              <button
                onClick={() => setShowPomodoro((v) => !v)}
                className={cn(
                  "flex h-6 w-6 items-center justify-center rounded transition-colors",
                  showPomodoro
                    ? "bg-primary/15 text-primary"
                    : "text-muted-foreground/40 hover:text-muted-foreground/70",
                )}
                title="Pomodoro Timer"
                aria-label="Pomodoro Timer"
              >
                <Timer className="h-3 w-3" />
              </button>
            </div>
          )}
        </AnimatePresence>
      </div>

      {/* ── Focus Done Prompt ── */}
      <AnimatePresence initial={false}>
        {finishedTaskId && (
          <motion.div
            key="focus-done"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="shrink-0 overflow-hidden border-t border-black/10"
          >
            <div className="flex items-center gap-2 px-3 py-2">
              <span className="flex-1 text-[0.6875rem] text-muted-foreground">
                Focus session done!
              </span>
              <button
                onClick={() => void handleFocusDone()}
                className="rounded-md bg-primary/15 px-2 py-0.5 text-[0.625rem] font-medium text-primary transition-colors hover:bg-primary/25"
              >
                Mark done
              </button>
              <button
                onClick={handleFocusContinue}
                className="rounded-md bg-muted px-2 py-0.5 text-[0.625rem] font-medium text-muted-foreground transition-colors hover:bg-muted/80"
              >
                Keep going
              </button>
              <button
                onClick={() => usePomodoroStore.getState().dismissFinished()}
                className="flex h-5 w-5 items-center justify-center rounded text-muted-foreground/60 transition-colors hover:text-muted-foreground"
                aria-label="Dismiss"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

    </div>
  );
}

// Its own component, so the window doesn't render every second
function MiniTimer({ onClick }: { onClick: () => void }) {
  const status = usePomodoroStore((s) => s.status);
  const secondsLeft = usePomodoroStore((s) => s.secondsLeft);
  if (status === "idle") return null;
  return (
    <button
      onClick={onClick}
      title="Show the Pomodoro timer"
      className="flex items-center gap-1 rounded-md bg-primary/10 px-1.5 py-0.5 font-mono text-[0.625rem] tabular-nums text-primary transition-colors hover:bg-primary/20"
    >
      {formatTime(secondsLeft)}
    </button>
  );
}

// ─── Extracted task row for reuse in overdue/today sections ─────────

function StickyTaskRow({
  task,
  projects,
  expanded,
  focused,
  dimmed,
  selected,
  onSetStatus,
  onExpandToggle,
  onOpenTask,
  onPriorityChange,
  onProjectChange,
  onDelete,
  onFocus,
  isOverdue = false,
}: {
  task: TaskRow;
  projects: ProjectRow[];
  expanded: boolean;
  focused: boolean;
  dimmed: boolean;
  selected: boolean;
  onSetStatus: (id: string, status: TaskStatus) => void;
  onExpandToggle: (id: string) => void;
  onOpenTask: (id: string) => void;
  onPriorityChange: (id: string, priority: string) => void;
  onProjectChange: (id: string, projectId: string | null) => void;
  onDelete: (id: string) => void;
  onFocus: (id: string) => void;
  isOverdue?: boolean;
}) {
  const title = task.title || "Untitled";
  const isDone = task.status === "done" || task.status === "cancelled";

  return (
    <motion.div
      key={task.id}
      layout
      initial={{ opacity: 0, x: -6 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 6 }}
      transition={{ duration: 0.12 }}
      className={cn(
        "group rounded-md transition-all",
        focused
          ? "bg-primary/5 ring-1 ring-primary/20 dark:bg-primary/10"
          : "hover:bg-black/5 dark:hover:bg-white/5",
        dimmed && "opacity-40",
        selected && !focused && "ring-1 ring-primary/30",
      )}
    >
      <div className="flex w-full items-start gap-2 px-2 py-1.5">
        <div className="mt-0.5 shrink-0">
          <TaskCheckbox
            status={task.status as TaskStatus}
            onChange={(status) => onSetStatus(task.id, status)}
            label={title}
          />
        </div>

        <button
          type="button"
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5"
          onClick={() => onExpandToggle(task.id)}
        >
          <span
            className={cn(
              "flex-1 text-left text-xs leading-snug",
              isDone && "opacity-40 line-through",
              isOverdue && !isDone && "text-red-600 dark:text-red-400",
            )}
          >
            {title}
          </span>
        </button>

        <StickyTaskActions
          task={task}
          projects={projects}
          focused={focused}
          onPriorityChange={onPriorityChange}
          onProjectChange={onProjectChange}
          onDelete={onDelete}
          onFocus={onFocus}
        />
      </div>

      <AnimatePresence initial={false}>
        {expanded && (
          <StickyTaskExpand
            key={task.id}
            task={task}
            onOpenInMain={onOpenTask}
          />
        )}
      </AnimatePresence>
    </motion.div>
  );
}

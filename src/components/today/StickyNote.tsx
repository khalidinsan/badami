import { useCallback, useEffect, useRef, useState } from "react";
import dayjs from "dayjs";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Check, ChevronDown, Pin, X } from "lucide-react";
import { isDoneStatus, SETTLE, TaskTick } from "@/components/planning/TaskDone";
import { RowsSkeleton } from "@/components/planning/RowsSkeleton";
import { nextStatus, TaskCheckbox } from "@/components/tasks/TaskCheckbox";
import { TaskContextMenu, TaskMenuButton, type TaskMenuOptions } from "@/components/tasks/TaskMenu";
import { Art } from "@/components/ui/art";
import { Button } from "@/components/ui/button";
import { CloseButton } from "@/components/ui/dialog";
import { Collapse } from "@/components/ui/motion";
import { Plate } from "@/components/ui/plate";
import { ProgressBar } from "@/components/ui/progress";
import { Tip } from "@/components/ui/tooltip";
import { ErrorState } from "@/components/ui/view-state";
import * as projectQueries from "@/db/queries/projects";
import * as taskQueries from "@/db/queries/tasks";
import { usePlanning } from "@/hooks/usePlanning";
import { usePomodoro } from "@/hooks/usePomodoro";
import { useStickyWindow } from "@/hooks/useStickyWindow";
import { useToday } from "@/hooks/useToday";
import { flushAllAutosaves } from "@/lib/autosave";
import { useDataChanged } from "@/lib/dataEvents";
import { formatDuration } from "@/lib/duration";
import { toastError } from "@/lib/errors";
import { isMacOS } from "@/lib/platform";
import { flushTaskEdits } from "@/lib/taskActions";
import { askDeleteTasks, requestStep } from "@/lib/taskChanges";
import { cn } from "@/lib/utils";
import type { TaskRow, ProjectRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { usePlanningStore } from "@/stores/planningStore";
import { usePomodoroStore } from "@/stores/pomodoroStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { NowCard } from "./NowCard";
import { CAPTION, ProjectDot, QUICK, useMedia } from "./parts";
import { QuickAddTask } from "./QuickAddTask";
import { StickyTaskExpand, type StickyTaskActions } from "./StickyTaskExpand";
import { NOTE_COLORS, NOTE_LIGHT, TEXT_SIZES, TodayMenu } from "./TodayMenu";

type SectionName = "overdue" | "today" | "done";

const FOLDED_KEY = "badami_today_folded";

function readFolded(): Partial<Record<SectionName, boolean>> {
  try {
    return JSON.parse(localStorage.getItem(FOLDED_KEY) ?? "") ?? {};
  } catch {
    return { done: true };
  }
}

/** First what is late, then by the time it is due. The same order as on Home. */
const byUrgency = (a: TaskRow, b: TaskRow) =>
  (a.due_date ?? "").localeCompare(b.due_date ?? "") ||
  (a.due_time ?? "99").localeCompare(b.due_time ?? "99") ||
  a.sort_order - b.sort_order;

export function StickyNote() {
  const today = useToday();
  const { tasks: todayTasks, overdue: overdueTasks, errors, load, refresh, setStatus } = usePlanning();
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [filterProjectId, setFilterProjectId] = useState<string>("all");
  const [folded, setFolded] = useState(readFolded);
  // Shows the done tasks in place of "All done for today"
  const [reviewingDone, setReviewingDone] = useState(false);
  const deletingRef = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  const quickAddRef = useRef<HTMLInputElement>(null);

  // Of the window, in pixels
  const compact = useMedia("(max-height: 399.98px)");
  const wide = useMedia("(min-width: 560px)");

  usePomodoro();
  const focusedTaskId = usePomodoroStore((s) => s.linkedTaskId);
  const finishedTaskId = usePomodoroStore((s) => s.finishedTaskId);
  const timerIdle = usePomodoroStore((s) => s.status === "idle");
  const onBreak = usePomodoroStore((s) => (s.pausedFrom ?? s.status) === "break");
  const { pinned, togglePin } = useStickyWindow();

  const { getSetting, saveSetting } = useSettingsStore();
  const savedColor = getSetting("sticky_note_color", "default");
  const color = NOTE_COLORS.find((c) => c.value === savedColor) ?? NOTE_COLORS[0];
  const savedSize = getSetting("sticky_font_size", "md");
  const textSize = TEXT_SIZES.find((t) => t.value === savedSize) ?? TEXT_SIZES[1];

  const narrow = useMedia(`(max-width: ${textSize.value === "lg" ? 379.98 : 319.98}px)`);

  // This window is its own page, so the root font size scales every rem in it.
  useEffect(() => {
    document.documentElement.style.fontSize = textSize.root;
    return () => {
      document.documentElement.style.removeProperty("font-size");
    };
  }, [textSize.root]);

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
    if (refreshing) return;
    setRefreshing(true);
    await flushAllAutosaves();
    await Promise.all([refresh(), loadProjects()]);
    setRefreshing(false);
    const { errors } = usePlanningStore.getState();
    const error = errors.tasks ?? errors.overdue;
    if (error) toastError("Couldn't refresh the tasks", error, () => void handleRefresh());
  };

  const allTasks = [...(overdueTasks ?? []), ...(todayTasks ?? [])];
  const isShown = (t: TaskRow) =>
    filterProjectId === "all" || (filterProjectId === "inbox" ? !t.project_id : t.project_id === filterProjectId);
  const isLate = (t: TaskRow) => !!t.due_date && t.due_date < today;

  const todayShown = (todayTasks ?? []).filter(isShown);
  const openShown = allTasks.filter((t) => isShown(t) && !isDoneStatus(t.status));
  const closedShown = allTasks.filter((t) => isShown(t) && isDoneStatus(t.status));
  const doneToday = todayShown.filter((t) => isDoneStatus(t.status)).length;
  const loaded = !!todayTasks && !!overdueTasks;
  const loadError = errors.tasks ?? errors.overdue;

  const focusedTask = useTask(focusedTaskId, allTasks);
  // Stays the same until it is done, so ticking another task doesn't move the rows.
  const [nextId, setNextId] = useState<string | null>(null);
  const byNeed = [...openShown].sort(byUrgency);
  // A tick can fail, so the next one comes only after the answer
  const [tickingId, setTickingId] = useState<string | null>(null);
  const nextTask =
    allTasks.find((t) => t.id === tickingId) ??
    byNeed.find((t) => t.id === nextId) ??
    byNeed.find((t) => t.status === "in_progress") ??
    byNeed[0];
  // After a session, its task is still the next one.
  const stickyId = (timerIdle ? nextTask?.id : focusedTaskId) ?? null;
  if (loaded && stickyId !== nextId) setNextId(stickyId);

  // The task of the Now card. It has no row, unless it is open.
  const nowTask = timerIdle ? nextTask : (focusedTask ?? undefined);
  const showNow = timerIdle ? loaded && !!nextTask && (wide || expandedTaskId !== nextTask.id) : true;
  const liftedId = showNow && !onBreak && expandedTaskId !== nowTask?.id ? nowTask?.id : undefined;

  const allDone = openShown.length === 0 && closedShown.length > 0;
  if (!allDone && reviewingDone) setReviewingDone(false);
  const isFolded = (name: SectionName) =>
    name === "done" ? !!folded.done && !reviewingDone : !!folded[name] && !compact;
  const sections = [
    { name: "overdue" as const, label: "Overdue", tasks: openShown.filter((t) => isLate(t) && t.id !== liftedId) },
    { name: "today" as const, label: "Today", tasks: openShown.filter((t) => !isLate(t) && t.id !== liftedId) },
    { name: "done" as const, label: "Done", tasks: closedShown },
  ].filter((s) => s.tasks.length > 0);
  // In the order of the arrow keys
  const visibleTasks = [
    ...openShown.filter((t) => t.id === liftedId),
    ...sections.flatMap((s) => (isFolded(s.name) ? [] : s.tasks)),
  ];

  const toggleFolded = (name: SectionName) => {
    if (name === "done" && reviewingDone) {
      setReviewingDone(false);
      return;
    }
    const next = { ...folded, [name]: !folded[name] };
    setFolded(next);
    localStorage.setItem(FOLDED_KEY, JSON.stringify(next));
  };

  const handleSetStatus = async (taskId: string, status: TaskStatus) => {
    if (taskId === nextId && isDoneStatus(status)) setTickingId(taskId);
    await setStatus(taskId, status);
    setTickingId((id) => (id === taskId ? null : id));
  };

  const handleDeleteTask = async (taskId: string) => {
    const task = [...(overdueTasks ?? []), ...(todayTasks ?? [])].find((t) => t.id === taskId);
    if (!task || deletingRef.current) return;
    deletingRef.current = true;
    const position = visibleTasks.findIndex((t) => t.id === taskId);
    const next = visibleTasks[position + 1] ?? visibleTasks[position - 1];
    if (await askDeleteTasks([task])) {
      setSelectedTaskId((selected) => (selected === taskId ? (next?.id ?? null) : selected));
    }
    deletingRef.current = false;
  };

  const handleExpandToggle = (taskId: string) => {
    setExpandedTaskId((prev) => (prev === taskId ? null : taskId));
  };

  const handleFocusToggle = (taskId: string) =>
    void usePomodoroStore.getState().focusTask(focusedTaskId === taskId ? null : taskId);

  const openInMain = async (path: string, failed: string, taskId?: string) => {
    try {
      // The main window shows the stored notes.
      if (taskId) await flushTaskEdits(taskId);
      await invoke("navigate_main_window", { path });
    } catch (err) {
      toastError(failed, err);
    }
  };
  const handleOpenTask = (taskId: string) =>
    void openInMain(`/tasks?selected=${encodeURIComponent(taskId)}`, "Couldn't open the task", taskId);
  const handleOpenPlanning = () => void openInMain("/planning", "Couldn't open Planning");

  // From the Now card: its details unfold in the list, or in Tasks when it isn't due today.
  const handleOpenNow = (taskId: string) => {
    const task = allTasks.find((t) => t.id === taskId);
    if (!task) return handleOpenTask(taskId);
    if (!isShown(task)) setFilterProjectId("all");
    const section = isDoneStatus(task.status) ? "done" : isLate(task) ? "overdue" : "today";
    if (expandedTaskId !== taskId && isFolded(section)) toggleFolded(section);
    handleExpandToggle(taskId);
  };

  const taskActions: Omit<StickyTaskActions, "focused"> = {
    onOpenInMain: handleOpenTask,
    onFocus: handleFocusToggle,
  };
  const menuOf = (task: TaskRow): TaskMenuOptions => ({
    task,
    keys: "today",
    openLabel: "Open in Tasks",
    onOpen: () => handleOpenTask(task.id),
    onAddStep: () => {
      requestStep(task.id);
      if (expandedTaskId !== task.id) handleOpenNow(task.id);
    },
    opensTimer: false,
  });

  const finishedTask = useTask(finishedTaskId, allTasks);
  const handleFocusDone = async () => {
    if (!finishedTaskId) return;
    const { dismissFinished, linkedTaskId, focusTask } = usePomodoroStore.getState();
    dismissFinished();
    if (linkedTaskId === finishedTaskId) void focusTask(null);
    await setStatus(finishedTaskId, "done");
  };

  // ── Keyboard shortcuts ──
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (e.defaultPrevented || e.altKey) return;
      if (e.key === "r" && !e.shiftKey && (isMacOS() ? e.metaKey : e.ctrlKey)) {
        e.preventDefault();
        void handleRefresh();
        return;
      }
      if (e.metaKey || e.ctrlKey) return;
      if (target.closest("[role=dialog],[role=alertdialog],[role=menu],[role=listbox]")) return;
      const isInput = target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable;

      if (e.key === "Escape") {
        if (expandedTaskId) setExpandedTaskId(null);
        else setSelectedTaskId(null);
        return;
      }

      if (isInput) return;

      if (e.key === "n") {
        e.preventDefault();
        quickAddRef.current?.focus();
        return;
      }

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (visibleTasks.length === 0) return;
        const currentIdx = visibleTasks.findIndex((t) => t.id === selectedTaskId);
        const nextIdx =
          e.key === "ArrowDown" ? Math.min(currentIdx + 1, visibleTasks.length - 1) : Math.max(currentIdx - 1, 0);
        setSelectedTaskId(visibleTasks[nextIdx].id);
        return;
      }

      const selected = visibleTasks.find((t) => t.id === selectedTaskId);
      if (!selected || e.repeat) return;

      if (e.key === " ") {
        // Space presses a focused button.
        if (target.closest("button")) return;
        e.preventDefault();
        void handleSetStatus(selected.id, nextStatus(selected.status as TaskStatus));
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

  const projectOf = (task: TaskRow | null | undefined) => projects.find((p) => p.id === task?.project_id);
  const showDone = reviewingDone || openShown.length > 0;
  const filterName = filterProjectId === "inbox" ? "no project" : projects.find((p) => p.id === filterProjectId)?.name;

  const now = showNow && (
    <NowCard
      key={timerIdle ? "next" : onBreak ? "break" : "focus"}
      task={nowTask ?? null}
      project={projectOf(nowTask)}
      nextTitle={nextTask && (nextTask.title || "Untitled")}
      isLate={!!nowTask && isLate(nowTask)}
      wide={wide}
      small={compact || narrow}
      selected={!!liftedId && selectedTaskId === liftedId}
      menu={nowTask && menuOf(nowTask)}
      onOpen={handleOpenNow}
      onSetStatus={(id, status) => void handleSetStatus(id, status)}
    />
  );
  // A task that was done in the meantime needs no answer.
  const finished = finishedTask && !isDoneStatus(finishedTask.status) && (
    <FinishedCard
      title={finishedTask.title || "Untitled"}
      onContinue={() => void usePomodoroStore.getState().start(finishedTaskId)}
      onDone={() => void handleFocusDone()}
    />
  );

  return (
    <div className={cn("today-window flex h-screen flex-col", color.tint)} style={NOTE_LIGHT}>
      {/* The title bar. Its buttons don't drag the window, because they are no drag region. */}
      <header className="shrink-0 select-none" data-tauri-drag-region>
        <div
          className={cn("flex items-center gap-0.5 pr-2 pl-3.5", compact ? "h-10" : "h-13 pt-1")}
          data-tauri-drag-region
        >
          <div className="min-w-0 flex-1" data-tauri-drag-region>
            <h1
              className={cn("font-display leading-tight font-bold", compact ? "text-[0.95rem]" : "text-[1.2rem]")}
              data-tauri-drag-region
            >
              Today
            </h1>
            {!compact && (
              <p className={cn(CAPTION, "flex text-ink-2")} data-tauri-drag-region>
                <span className="truncate" data-tauri-drag-region>
                  {dayjs(today).format(narrow ? "ddd, MMM D" : "ddd, MMMM D")}
                </span>
                {todayShown.length > 0 && (
                  <span className="shrink-0 tabular-nums" data-tauri-drag-region>
                    , {doneToday} of {todayShown.length} done
                  </span>
                )}
              </p>
            )}
          </div>
          {compact && todayShown.length > 0 && (
            <span
              className={cn(CAPTION, "mr-1 font-semibold text-ink-2 tabular-nums")}
              aria-label={`${doneToday} of ${todayShown.length} done`}
              data-tauri-drag-region
            >
              {doneToday} of {todayShown.length}
            </span>
          )}
          <TodayMenu
            tasks={allTasks}
            projects={projects}
            filter={filterProjectId}
            onFilterChange={setFilterProjectId}
            refreshing={refreshing}
            onRefresh={() => void handleRefresh()}
            onOpenPlanning={handleOpenPlanning}
            onStartTimer={timerIdle ? () => void usePomodoroStore.getState().start() : undefined}
            textSize={textSize.value}
            onTextSizeChange={(size) => void saveSetting("sticky_font_size", size)}
            color={color.value}
            onColorChange={(value) => void saveSetting("sticky_note_color", value)}
          />
          <Tip label={pinned ? "Stays on top. Click to unpin." : "Keep on top"}>
            <Button
              size="icon-sm"
              variant="ghost"
              className={cn(pinned && "bg-card/70 text-blue-ink hover:bg-card hover:text-blue-ink")}
              onClick={() => void togglePin()}
              aria-pressed={pinned}
              aria-label="Keep on top"
            >
              <Pin className="rotate-45" />
            </Button>
          </Tip>
          <CloseButton className="ml-1 size-7 bg-card/70" onClick={() => void getCurrentWindow().close()} />
        </div>
        {!compact && todayShown.length > 0 && <DayProgress done={doneToday} total={todayShown.length} />}
      </header>

      <main
        className={cn(
          "min-h-0 flex-1 gap-2 px-2.5 pt-1.5 pb-2",
          wide && now ? "grid grid-cols-[39fr_61fr] grid-rows-[minmax(0,1fr)]" : "flex flex-col",
        )}
      >
        {now}

        <div className="flex min-h-0 flex-1 flex-col">
          <Collapse open={!!finished} className="shrink-0">
            <div className="pb-2">{finished}</div>
          </Collapse>
          <Collapse open={!!filterName && openShown.length + closedShown.length > 0} className="shrink-0">
            <div className="flex pb-2">
              <button
                type="button"
                onClick={() => setFilterProjectId("all")}
                aria-description="Shows all projects"
                className={cn(
                  CAPTION,
                  "flex max-w-full items-center gap-1.5 rounded-full bg-blue-soft px-2.5 py-0.5 font-semibold text-blue-ink hover:brightness-95",
                )}
              >
                <span className="truncate">
                  {filterProjectId === "inbox" ? "Without a project" : `Only ${filterName}`}
                </span>
                <X className="size-3 shrink-0" />
              </button>
            </div>
          </Collapse>

          {!loaded ? (
            <div className="surface-card overflow-y-auto">
              {loadError ? (
                <ErrorState
                  compact={compact}
                  className="min-h-0 px-4 py-5"
                  title="Couldn't load today's tasks"
                  error={loadError}
                  onRetry={() => {
                    void load("tasks");
                    void load("overdue");
                  }}
                />
              ) : (
                <div className="p-1.5">
                  <RowsSkeleton rows={3} label="Loading today's tasks" />
                </div>
              )}
            </div>
          ) : showDone ? (
            (sections.length > 0 || wide) && (
              <motion.div
                ref={listRef}
                layoutScroll
                className={cn("surface-card min-h-0 overflow-y-auto p-1.5", wide && "flex-1")}
              >
                {sections.length === 0 && (
                  <p className="grid h-full place-items-center text-xs text-muted-foreground">Nothing else for today</p>
                )}
                {sections.map(({ name, label, tasks }) => (
                  <section key={name} aria-label={label}>
                    {(!compact || name === "done") && (
                      <h2>
                        <button
                          type="button"
                          aria-expanded={!isFolded(name)}
                          onClick={() => toggleFolded(name)}
                          className={cn(
                            CAPTION,
                            "flex w-full items-center gap-1.5 rounded-lg px-2 py-1 font-semibold text-ink-2 outline-none hover:bg-well focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                          )}
                        >
                          {label}
                          <span className="tabular-nums">{tasks.length}</span>
                          <ChevronDown
                            className={cn(
                              "ml-auto size-3.5 transition-transform duration-150",
                              isFolded(name) && "-rotate-90",
                            )}
                          />
                        </button>
                      </h2>
                    )}
                    <AnimatePresence initial={false}>
                      {!isFolded(name) &&
                        tasks.map((task) => (
                          <StickyTaskRow
                            key={task.id}
                            task={task}
                            project={projectOf(task)}
                            isLate={isLate(task)}
                            compact={compact}
                            animateLayout={allTasks.length < 100}
                            expanded={expandedTaskId === task.id}
                            selected={selectedTaskId === task.id}
                            actions={{ ...taskActions, focused: focusedTaskId === task.id }}
                            menu={menuOf(task)}
                            listRef={listRef}
                            onSetStatus={(id, status) => void handleSetStatus(id, status)}
                            onExpandToggle={handleExpandToggle}
                          />
                        ))}
                    </AnimatePresence>
                  </section>
                ))}
              </motion.div>
            )
          ) : allDone ? (
            <EmptyToday
              art="alldone"
              title="All done for today"
              description={<DoneSummary tasks={closedShown.length} />}
              compact={compact}
              action={
                <Button size="xs" variant="ghost" className="text-blue-ink" onClick={handleOpenPlanning}>
                  Plan what's next
                </Button>
              }
              link={{ label: "Show done tasks", onClick: () => setReviewingDone(true) }}
            />
          ) : filterProjectId === "all" ? (
            <EmptyToday
              art="calendar"
              title="Nothing for today"
              description="Add a task, or pull one in from your plan."
              compact={compact}
              action={
                <Button size="xs" variant="ghost" className="text-blue-ink" onClick={handleOpenPlanning}>
                  Pick from Planning
                </Button>
              }
            />
          ) : (
            <EmptyToday
              art="searchempty"
              title={filterProjectId === "inbox" ? "Nothing without a project" : "No tasks in this project"}
              description={
                filterProjectId === "inbox"
                  ? "Every task of today has a project."
                  : `Nothing from ${filterName ?? "this project"} is due today.`
              }
              compact={compact}
              link={{ label: "Show all projects", onClick: () => setFilterProjectId("all") }}
            />
          )}
        </div>
      </main>

      <footer className="shrink-0 px-2.5 pb-2.5">
        <QuickAddTask
          projects={projects}
          defaultProject={projects.find((p) => p.id === filterProjectId)}
          inputRef={quickAddRef}
          onAdded={(projectId) => {
            // Don't let the filter hide the new task
            if (filterProjectId !== (projectId ?? "inbox")) setFilterProjectId("all");
          }}
        />
      </footer>
    </div>
  );
}

/** A task by id. Looked up when it is not one of `tasks`, such as one that is due another day. */
function useTask(id: string | null, tasks: TaskRow[]): TaskRow | null {
  const [found, setFound] = useState<TaskRow | null>(null);
  const listed = id ? tasks.find((t) => t.id === id) : undefined;
  const missingId = listed ? null : id;

  const lookUp = useCallback(async () => {
    if (!missingId) return;
    try {
      setFound((await taskQueries.getTaskById(missingId)) ?? null);
    } catch (err) {
      console.error("Couldn't load the task in focus", err);
    }
  }, [missingId]);
  useEffect(() => void lookUp(), [lookUp]);
  useDataChanged(["tasks"], () => void lookUp());

  return listed ?? (found && found.id === id ? found : null);
}

const MAX_SEGMENTS = 10;

function DayProgress({ done, total }: { done: number; total: number }) {
  const label = `${done} of ${total} tasks done`;
  return (
    <div className="px-3 pt-0.5 pb-0.5" data-tauri-drag-region>
      {total > MAX_SEGMENTS ? (
        <ProgressBar value={done / total} label={label} className="h-[3px]" />
      ) : (
        <div
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={done}
          className="flex gap-1"
        >
          {Array.from({ length: total }, (_, i) => (
            <span
              key={i}
              className={cn(
                "h-[3px] flex-1 rounded-full transition-colors duration-300",
                i < done ? "bg-primary" : "bg-card/70 dark:bg-track",
              )}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function DoneSummary({ tasks }: { tasks: number }) {
  const minutes = usePomodoroStore((s) =>
    s.todaySessions.reduce((sum, t) => sum + (t.completed ? t.duration_min : 0), 0),
  );
  const count = `${tasks} ${tasks === 1 ? "task" : "tasks"}`;
  return <>{minutes > 0 ? `${count}, ${formatDuration(minutes)} of focus.` : `${count} finished.`}</>;
}

/** The whole space under the header. The picture and the title follow the height of the window. */
function EmptyToday({
  art,
  title,
  description,
  compact,
  action,
  link,
}: {
  art?: "calendar" | "alldone" | "searchempty";
  title: string;
  description: React.ReactNode;
  compact: boolean;
  /** Left out of a compact window. The menu has it too. */
  action?: React.ReactNode;
  link?: { label: string; onClick: () => void };
}) {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={QUICK}
      className="[container-type:size] min-h-0 flex-1"
    >
      <div className="flex h-full flex-col items-center justify-center gap-1 px-3 text-center">
        {art && !compact && (
          <motion.div
            initial={{ scale: 0.8 }}
            animate={{ scale: 1 }}
            transition={{ type: "spring", stiffness: 480, damping: 18 }}
            // Under the running timer there can be too little room for it
            className="shrink-0 [@container(max-height:15.5rem)]:hidden"
          >
            <Art name={art} className="size-[clamp(0px,25vh,120px)]" />
          </motion.div>
        )}
        <p className="font-display text-[length:clamp(1rem,min(4.6vh,7vw),1.7rem)] leading-tight font-bold">{title}</p>
        <p className="text-xs text-ink-2">{description}</p>
        {action && !compact && <div className="pt-1.5">{action}</div>}
        {link && (
          <Button size="xs" variant="ghost" className="mt-0.5 text-blue-ink" onClick={link.onClick}>
            {link.label}
          </Button>
        )}
      </div>
    </motion.div>
  );
}

function FinishedCard({ title, onContinue, onDone }: { title: string; onContinue: () => void; onDone: () => void }) {
  return (
    <section aria-label="Focus session done" className="surface-card p-2.5">
      <div className="flex items-center gap-2.5">
        <Plate icon={Check} tone="success" className="motion-mark" />
        <div role="status" className="min-w-0 flex-1">
          <p className="text-xs font-semibold">Focus session done</p>
          <p className={cn(CAPTION, "truncate text-ink-2")}>{title}</p>
        </div>
        <CloseButton label="Dismiss" className="size-7" onClick={() => usePomodoroStore.getState().dismissFinished()} />
      </div>
      <div className="mt-2.5 flex gap-2 *:flex-1">
        <Button size="sm" variant="neutral" onClick={onContinue}>
          Keep going
        </Button>
        <Button size="sm" onClick={onDone}>
          Mark done
        </Button>
      </div>
    </section>
  );
}

function StickyTaskRow({
  task,
  project,
  isLate,
  compact,
  animateLayout,
  expanded,
  selected,
  actions,
  menu,
  listRef,
  onSetStatus,
  onExpandToggle,
}: {
  task: TaskRow;
  project?: ProjectRow;
  isLate: boolean;
  compact: boolean;
  animateLayout: boolean;
  expanded: boolean;
  selected: boolean;
  actions: StickyTaskActions;
  menu: TaskMenuOptions;
  listRef: React.RefObject<HTMLDivElement | null>;
  onSetStatus: (id: string, status: TaskStatus) => void;
  onExpandToggle: (id: string) => void;
}) {
  const title = task.title || "Untitled";
  const isDone = isDoneStatus(task.status);
  const rowRef = useRef<HTMLDivElement>(null);
  const reducedMotion = useReducedMotion();

  // Show as much of the details as fits, once they are unfolded.
  useEffect(() => {
    if (!expanded) return;
    const timer = setTimeout(() => {
      const row = rowRef.current;
      if (!row || !listRef.current) return;
      row.scrollIntoView({
        block: row.offsetHeight > listRef.current.clientHeight ? "start" : "nearest",
        behavior: reducedMotion ? "auto" : "smooth",
      });
    }, 250);
    return () => clearTimeout(timer);
  }, [expanded, listRef, reducedMotion]);

  useEffect(() => {
    if (selected) rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  return (
    <motion.div
      ref={rowRef}
      layout={animateLayout ? "position" : false}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ ...QUICK, layout: SETTLE }}
    >
      <TaskContextMenu {...menu}>
        <div
          className={cn(
            "flex items-center gap-2.5 rounded-xl px-2 transition-colors duration-150",
            expanded ? "bg-blue-soft" : "hover:bg-well",
            selected && "ring-2 ring-primary/60 ring-inset",
          )}
        >
          <TaskTick done={isDone}>
            <TaskCheckbox
              status={task.status as TaskStatus}
              onChange={(status) => onSetStatus(task.id, status)}
              label={title}
            />
          </TaskTick>
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => onExpandToggle(task.id)}
            className="flex min-w-0 flex-1 items-center gap-2 rounded-lg py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="min-w-0 flex-1">
              <span
                className={cn(
                  "text-xs leading-snug break-words",
                  expanded ? "block" : compact ? "block truncate" : "line-clamp-2",
                  isDone && "text-muted-foreground line-through",
                )}
              >
                {title}
              </span>
              {project && !compact && (
                <span className={cn(CAPTION, "mt-0.5 flex items-center gap-1.5 text-ink-2")}>
                  <ProjectDot color={project.color} />
                  <span className="truncate">{project.name}</span>
                </span>
              )}
            </span>
            {!isDone && (isLate || task.due_time) && (
              <span
                className={cn(CAPTION, "shrink-0 tabular-nums", isLate ? "font-medium text-danger-ink" : "text-ink-2")}
              >
                {isLate ? dayjs(task.due_date).format("MMM D") : task.due_time!.slice(0, 5)}
              </span>
            )}
          </button>
          {expanded && <TaskMenuButton {...menu} className="-mr-1" />}
        </div>
      </TaskContextMenu>

      <AnimatePresence initial={false}>
        {expanded && <StickyTaskExpand key={task.id} task={task} actions={actions} />}
      </AnimatePresence>
    </motion.div>
  );
}

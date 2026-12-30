import { useEffect, useRef, useState, useCallback, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { motion } from "framer-motion";
import {
  X,
  Trash2,
  Calendar,
  Check,
  Flag,
  FolderKanban,
  Hourglass,
  Tag,
  Timer,
  Play,
  Plus,
  Expand,
  RotateCcw,
  Shrink,
  MoreHorizontal,
  ListTree,
  TriangleAlert,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DatePicker } from "@/components/ui/date-picker";
import { nextStatus, TaskCheckbox } from "@/components/tasks/TaskCheckbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { BlockNoteEditor } from "@/components/editor/BlockNoteEditor";
import { TitleField } from "@/components/editor/TitleField";
import { PropertyRow, quietControl } from "@/components/tasks/PropertyRow";
import { RecurrencePicker } from "@/components/tasks/RecurrencePicker";
import { ReminderPicker } from "@/components/tasks/ReminderPicker";
import { dueInfo, isClosed, PRIORITIES, shownPriority, STATUSES } from "@/components/tasks/taskDisplay";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import { useWidgetBesideDrawer } from "@/components/ai/AiWidget";
import { useTabActive, useTabKeydown } from "@/components/layout/TabActive";
import { useActiveProjects } from "@/hooks/useTasks";
import { cancelAutosave, hasPendingAutosave, useAutosave } from "@/lib/autosave";
import { useShowing } from "@/lib/currentView";
import { emitDataChanged, useDataChanged } from "@/lib/dataEvents";
import { formatDuration, parseDuration } from "@/lib/duration";
import { toastError } from "@/lib/errors";
import {
  confirmDeleteTask,
  discardTaskEdits,
  flushTaskEdits,
  hasTaskEdits,
  keepMyNotes,
  NotesConflictError,
  savedNotes,
  saveNotes,
  taskAutosaveKey,
} from "@/lib/taskActions";
import { openTodayWindow } from "@/lib/todayWindow";
import { cn } from "@/lib/utils";
import { usePomodoroStore } from "@/stores/pomodoroStore";
import { useTaskStore, type TaskPatch } from "@/stores/taskStore";
import * as taskQueries from "@/db/queries/tasks";
import * as reminderQueries from "@/db/queries/reminders";
import type { TaskRow, ReminderRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";

interface TaskDetailDrawerProps {
  taskId: string;
  onClose: () => void;
}

const FOCUSABLE =
  'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [href], [tabindex="0"], [contenteditable="true"]';

const CLOSE_MS = 200;

/** Slides over the page of its own app tab. The toolbar above it (52px) stays usable. */
export function TaskDetailDrawer({ taskId, onClose }: TaskDetailDrawerProps) {
  const { isActive } = useTabActive();
  const [closing, setClosing] = useState(false);
  const [fullPage, setFullPage] = useState(false);
  useWidgetBesideDrawer(isActive && !fullPage);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // It slides in once, not when its tab is shown again or its size changes.
  const opened = useRef(false);

  useEffect(() => {
    opened.current = true;
    setClosing(false);
    // The drawer went on to another task, or is gone already
    return () => clearTimeout(closeTimer.current);
  }, [taskId]);

  // Keyboard focus moves into the drawer, and back to where it was afterwards.
  useEffect(() => {
    if (!isActive) return;
    const before = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    return () => before?.focus();
  }, [isActive]);

  const handleClose = () => {
    setClosing(true);
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(onClose, CLOSE_MS);
  };

  // Menus, dialogs, and inputs that use Escape themselves mark it as handled.
  // In the notes, Escape closes the slash menu or leaves the editor.
  useTabKeydown((e) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (!(e.target as HTMLElement).isContentEditable) handleClose();
  });

  // Keep Tab inside the drawer while it covers the page.
  const handleTab = (e: React.KeyboardEvent) => {
    const panel = panelRef.current;
    if (e.key !== "Tab" || e.defaultPrevented || fullPage || !panel) return;
    const items = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (el) => el.tabIndex >= 0 && el.offsetParent !== null,
    );
    const edge = e.shiftKey ? items[0] : items[items.length - 1];
    if (document.activeElement !== edge && document.activeElement !== panel) return;
    if (document.activeElement === panel && !e.shiftKey) return;
    e.preventDefault();
    (e.shiftKey ? items[items.length - 1] : items[0])?.focus();
  };

  if (!isActive) return null;

  const hidden = fullPage ? { opacity: 0 } : { opacity: 0, x: "100%" };
  const leave = { duration: CLOSE_MS / 1000, ease: "easeOut" } as const;

  return createPortal(
    <>
      {/* Only beside the drawer: a full page covers everything */}
      {!fullPage && (
        <motion.div
          className="fixed inset-0 right-[var(--ai-dock,0px)] z-40 bg-night-deep/30"
          initial={opened.current ? false : { opacity: 0 }}
          animate={{ opacity: closing ? 0 : 1 }}
          transition={leave}
          onClick={handleClose}
        />
      )}

      <motion.div
        ref={panelRef}
        role="dialog"
        aria-modal={!fullPage}
        aria-label="Task details"
        tabIndex={-1}
        onKeyDown={handleTab}
        initial={opened.current ? false : hidden}
        animate={closing ? hidden : { opacity: 1, x: 0 }}
        transition={
          closing ? leave : { type: "spring", stiffness: 420, damping: 34, opacity: { duration: 0.16 } }
        }
        className={cn(
          "z-40 flex flex-col overflow-hidden bg-card outline-none",
          fullPage
            ? "absolute inset-0"
            : // With its margin it stays within the 480px that the chat keeps free
              "elev-pop fixed top-[60px] right-[calc(var(--ai-dock,0px)+12px)] bottom-3 w-[460px] max-w-[calc(100vw-24px)] rounded-3xl",
        )}
      >
        {/* Keyed, so nothing of one task can end up in another */}
        <TaskDetailContent
          key={taskId}
          taskId={taskId}
          fullPage={fullPage}
          onToggleFullPage={() => setFullPage((v) => !v)}
          onClose={handleClose}
          onDeleted={onClose}
        />
      </motion.div>
    </>,
    // Full page keeps the sidebar visible. The drawer overlays everything.
    fullPage ? (document.getElementById("main-content") ?? document.body) : document.body,
  );
}

type LoadState =
  | { status: "loading" | "ready" | "deleted" | "unsaved" }
  | { status: "error"; error: unknown };

interface TaskDetailContentProps {
  taskId: string;
  fullPage: boolean;
  onToggleFullPage: () => void;
  onClose: () => void;
  onDeleted: () => void;
}

function TaskDetailContent({
  taskId,
  fullPage,
  onToggleFullPage,
  onClose,
  onDeleted,
}: TaskDetailContentProps) {
  const labels = useTaskStore((s) => s.labels);
  const currentLabels = useTaskStore((s) => s.taskLabels.get(taskId)) ?? [];
  const { updateTask, setStatus, deleteTask, createTask, toggleTaskLabel, loadTaskMeta, loadLabels } =
    useTaskStore.getState();
  const projects = useActiveProjects();

  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [task, setTask] = useState<TaskRow | null>(null);
  useShowing(task && { kind: "task", id: task.id, title: task.title });
  const [title, setTitle] = useState("");
  const [estimateInput, setEstimateInput] = useState("");
  // The notes the editor starts from. A new version starts a new editor.
  const [notes, setNotes] = useState<{ version: number; content: string | null }>({
    version: 0,
    content: null,
  });
  const [notesConflict, setNotesConflict] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [subtasks, setSubtasks] = useState<TaskRow[]>([]);
  const [addingSubtask, setAddingSubtask] = useState(false);
  const [savingSubtask, setSavingSubtask] = useState(false);
  const [newSubtaskTitle, setNewSubtaskTitle] = useState("");
  const [reminders, setReminders] = useState<ReminderRow[]>([]);
  const [propertiesOpen, setPropertiesOpen] = useState(true);
  const [startingFocus, setStartingFocus] = useState(false);
  const isFocused = usePomodoroStore(
    (s) => s.linkedTaskId === taskId && (s.pausedFrom ?? s.status) === "working",
  );

  /** What the database holds, as far as this drawer knows */
  const saved = useRef<{ title: string; estimate: number | null }>({ title: "", estimate: null });

  const titleSave = useAutosave<string>(taskAutosaveKey(taskId, "title"), async (value) => {
    if (!(await taskQueries.updateTask(taskId, { title: value }))) {
      throw new Error("This task no longer exists.");
    }
    saved.current.title = value;
    emitDataChanged("tasks", taskId);
  });
  const estimateSave = useAutosave<number | null>(
    taskAutosaveKey(taskId, "estimate"),
    async (value) => {
      if (!(await taskQueries.updateTask(taskId, { estimated_min: value }))) {
        throw new Error("This task no longer exists.");
      }
      saved.current.estimate = value;
      emitDataChanged("tasks", taskId);
    },
  );
  const notesSave = useAutosave<string>(taskAutosaveKey(taskId, "content"), (value) =>
    saveNotes(taskId, value),
  );

  const requestId = useRef(0);
  const readyRef = useRef(false);

  /** Load the task, or refresh it without touching what the user is typing. */
  const refresh = useCallback(async () => {
    const id = ++requestId.current;
    try {
      if (!readyRef.current) {
        // Edits from an earlier visit that failed to save come first. The
        // stored text is older, and typing over it would lose them.
        await flushTaskEdits(taskId);
        if (id !== requestId.current) return;
        if (hasTaskEdits(taskId) && (await taskQueries.getTaskById(taskId))) {
          if (id === requestId.current) setLoad({ status: "unsaved" });
          return;
        }
      }
      const [row, subs, rems] = await Promise.all([
        taskQueries.getTaskById(taskId),
        taskQueries.getSubtasks(taskId),
        reminderQueries.getRemindersForTask(taskId),
      ]);
      if (id !== requestId.current) return;
      if (!row) {
        discardTaskEdits(taskId);
        setLoad({ status: "deleted" });
        return;
      }

      const first = !readyRef.current;
      setTask(row);
      setSubtasks(subs);
      setReminders(rems);

      const pending = (field: "title" | "content" | "estimate") =>
        hasPendingAutosave(taskAutosaveKey(taskId, field));
      if (first || (row.title !== saved.current.title && !pending("title"))) {
        saved.current.title = row.title;
        setTitle(row.title);
      }
      if (first || (row.estimated_min !== saved.current.estimate && !pending("estimate"))) {
        saved.current.estimate = row.estimated_min;
        setEstimateInput(formatDuration(row.estimated_min));
      }
      // Notes that are being edited stay. Saving them reports the conflict.
      if (first || (row.content !== savedNotes.get(taskId) && !pending("content"))) {
        savedNotes.set(taskId, row.content);
        setNotes((prev) => ({ version: prev.version + 1, content: row.content }));
      }
      readyRef.current = true;
      setLoad({ status: "ready" });
    } catch (err) {
      if (id !== requestId.current) return;
      if (readyRef.current) console.error("Failed to refresh the task", err);
      else setLoad({ status: "error", error: err });
    }
  }, [taskId]);

  useEffect(() => {
    void refresh();
    void loadLabels();
    loadTaskMeta([taskId]);
    return () => {
      requestId.current++;
      void flushTaskEdits(taskId).then(() => {
        if (!hasTaskEdits(taskId)) return;
        toastError(
          "Some task changes aren't saved yet",
          "Open the task again to save them. They are kept until you quit Badami.",
        );
      });
    };
  }, [taskId, refresh, loadLabels, loadTaskMeta]);

  useDataChanged(["tasks"], () => {
    void refresh();
    loadTaskMeta([taskId]);
  });

  const notesStatus = notesSave.status;
  const notesError = notesSave.error;
  useEffect(() => {
    if (notesStatus === "error") setNotesConflict(notesError instanceof NotesConflictError);
    else if (notesStatus === "saved" || notesStatus === "idle") setNotesConflict(false);
  }, [notesStatus, notesError]);

  const resolveConflict = async (keepMine: boolean) => {
    setResolving(true);
    try {
      if (keepMine) {
        await keepMyNotes(taskId);
      } else {
        cancelAutosave(taskAutosaveKey(taskId, "content"));
        // Forget the old version, so that the refresh starts a new editor
        savedNotes.delete(taskId);
        await refresh();
      }
    } catch (err) {
      toastError("Couldn't save your notes", err);
    } finally {
      setResolving(false);
    }
  };

  const handleTitleChange = (value: string) => {
    setTitle(value);
    // An empty title is never saved. Leaving the field brings the old one back.
    if (value.trim()) titleSave.schedule(value.trim());
    else cancelAutosave(taskAutosaveKey(taskId, "title"));
  };

  const handleTitleBlur = () => {
    if (title.trim()) void titleSave.flush();
    else setTitle(saved.current.title);
  };

  const estimate = estimateInput.trim() ? parseDuration(estimateInput) : null;

  const handleEstimateChange = (value: string) => {
    setEstimateInput(value);
    const minutes = value.trim() ? parseDuration(value) : null;
    if (minutes === undefined) cancelAutosave(taskAutosaveKey(taskId, "estimate"));
    else estimateSave.schedule(minutes || null);
  };

  const patchTask = async (data: TaskPatch) => {
    setTask((prev) => prev && { ...prev, ...data });
    if (!(await updateTask(taskId, data))) void refresh();
  };

  const changeStatus = async (status: TaskStatus) => {
    setTask((prev) => prev && { ...prev, status });
    if (!(await setStatus(taskId, status))) void refresh();
  };

  const startFocus = async () => {
    setStartingFocus(true);
    const timer = usePomodoroStore.getState();
    timer.tick();
    await timer.focusTask(taskId);
    // The timer runs, and tells when it is done, in that window.
    if (usePomodoroStore.getState().linkedTaskId === taskId) await openTodayWindow();
    setStartingFocus(false);
  };

  const handleDelete = async () => {
    try {
      if (!(await confirmDeleteTask(taskId, title.trim() || saved.current.title))) return;
    } catch (err) {
      toastError("Couldn't delete the task", err);
      return;
    }
    await flushTaskEdits(taskId);
    if (!(await deleteTask(taskId))) return;
    discardTaskEdits(taskId);
    onDeleted();
  };

  const handleToggleSubtask = async (sub: TaskRow) => {
    const status = nextStatus(sub.status as TaskStatus);
    setSubtasks((prev) => prev.map((s) => (s.id === sub.id ? { ...s, status } : s)));
    if (!(await setStatus(sub.id, status))) void refresh();
  };

  const handleAddSubtask = async () => {
    const subtaskTitle = newSubtaskTitle.trim();
    if (!subtaskTitle || !task || savingSubtask) return;
    setSavingSubtask(true);
    try {
      await createTask({
        title: subtaskTitle,
        parent_id: taskId,
        project_id: task.project_id,
        depth: task.depth + 1,
      });
      setNewSubtaskTitle("");
    } catch {
      // The store told the user. The title stays, so they can try again.
    } finally {
      setSavingSubtask(false);
    }
  };

  const retrySaves = () => {
    void titleSave.retry();
    void estimateSave.retry();
    void notesSave.retry();
  };
  const statuses = [titleSave.status, estimateSave.status, notesSave.status];

  const header = (start?: ReactNode, menu?: ReactNode) => (
    <div className="flex shrink-0 items-center gap-2 px-5 pt-4 pb-2">
      {start}
      {load.status === "ready" && !notesConflict && (
        <span role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {statuses.includes("error") ? (
            <>
              <TriangleAlert className="size-3.5 text-danger" />
              <span className="text-danger-ink">Not saved</span>
              <button type="button" className="font-semibold text-blue-ink hover:underline" onClick={retrySaves}>
                Try again
              </button>
            </>
          ) : statuses.includes("saving") || statuses.includes("pending") ? (
            <>
              <Spinner className="size-3" />
              Saving
            </>
          ) : statuses.includes("saved") ? (
            <>
              <Check className="size-3.5 text-success" />
              Saved
            </>
          ) : null}
        </span>
      )}
      <div className="ml-auto flex items-center gap-0.5">
        <Button
          variant="ghost"
          size="icon-sm"
          title={fullPage ? "Collapse" : "Expand"}
          aria-label={fullPage ? "Collapse" : "Expand"}
          onClick={onToggleFullPage}
        >
          {fullPage ? <Shrink /> : <Expand />}
        </Button>
        {menu}
        <Button variant="ghost" size="icon-sm" title="Close" aria-label="Close" onClick={onClose}>
          <X />
        </Button>
      </div>
    </div>
  );

  if (load.status !== "ready" || !task) {
    const discardAndLoad = () => {
      discardTaskEdits(taskId);
      void refresh();
    };
    const saveMine = async () => {
      setResolving(true);
      try {
        await keepMyNotes(taskId);
        await refresh();
      } catch (err) {
        toastError("Couldn't save your changes", err);
      } finally {
        setResolving(false);
      }
    };
    return (
      <>
        {header()}
        {load.status === "error" ? (
          <ErrorState title="Couldn't load this task" error={load.error} onRetry={refresh} />
        ) : load.status === "deleted" ? (
          <EmptyState
            title="This task no longer exists"
            description="It was deleted, here or on another device."
            action={
              <Button size="sm" variant="outline" onClick={onClose}>
                Close
              </Button>
            }
          />
        ) : load.status === "unsaved" ? (
          <EmptyState
            title="Your last changes aren't saved"
            description="Saving them failed. If the notes were also changed somewhere else, saving yours replaces that version."
            action={
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={resolving} onClick={discardAndLoad}>
                  Discard my changes
                </Button>
                <Button size="sm" disabled={resolving} onClick={saveMine}>
                  Save my changes
                </Button>
              </div>
            }
          />
        ) : (
          <LoadingState label="Loading the task" />
        )}
      </>
    );
  }

  const priority = shownPriority(task);
  const due = dueInfo(task);
  const status = STATUSES.find((s) => s.value === task.status);
  const projectName = projects.find((p) => p.id === task.project_id)?.name;
  const closed = isClosed(task);
  const doneSteps = subtasks.filter((s) => s.status === "done").length;
  // A full page has room to keep the lines readable
  const column = cn("px-6", fullPage && "mx-auto w-full max-w-3xl");

  return (
    <>
      {header(
        <Select value={task.status} onValueChange={(v) => changeStatus(v as TaskStatus)}>
          <SelectTrigger
            size="sm"
            aria-label="Status"
            className={cn(
              "gap-1.5 rounded-full border-transparent px-3 text-xs font-semibold data-[size=sm]:h-7",
              status?.pill,
            )}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STATUSES.map((s) => (
              <SelectItem key={s.value} value={s.value}>
                <span className={cn("size-2 rounded-full", s.dot)} />
                {s.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>,
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" title="More actions" aria-label="More actions">
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem onClick={() => setPropertiesOpen((v) => !v)}>
              <ListTree />
              {propertiesOpen ? "Hide properties" : "Show properties"}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={handleDelete}>
              <Trash2 />
              Delete task
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>,
      )}

      <div className="min-h-0 flex-1 overflow-y-auto pb-6">
        <div className={cn(column, "pt-2")}>
          <TitleField
            value={title}
            onChange={handleTitleChange}
            onBlur={handleTitleBlur}
            label="Task title"
            className="text-[26px] leading-8"
          />

          {/* What is set, while the properties are hidden */}
          {!propertiesOpen && (
            <div className="mt-3 flex flex-wrap gap-1.5 empty:hidden">
              {projectName && <Badge>{projectName}</Badge>}
              {due && (
                <Badge
                  variant={due.state === "overdue" ? "destructive" : due.state === "today" ? "warning" : "secondary"}
                >
                  {due.state === "overdue" ? `Overdue, ${due.label}` : due.label}
                </Badge>
              )}
              {priority && (
                <Badge variant="secondary">
                  <priority.icon className={priority.color} />
                  {priority.label}
                </Badge>
              )}
              {currentLabels.map((l) => (
                <Badge key={l.id} variant="secondary">
                  <span className="size-2 rounded-full" style={{ backgroundColor: l.color }} />
                  {l.name}
                </Badge>
              ))}
            </div>
          )}

          {propertiesOpen && (
            <div className="mt-4 space-y-0.5">
              <PropertyRow icon={FolderKanban} label="Project">
                <Select
                  value={task.project_id ?? "__none__"}
                  onValueChange={(v) => patchTask({ project_id: v === "__none__" ? null : v })}
                >
                  <SelectTrigger size="sm" aria-label="Project" className={quietControl}>
                    <SelectValue placeholder="No project" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">No project</SelectItem>
                    {task.project_id && !projectName && (
                      <SelectItem value={task.project_id}>Archived project</SelectItem>
                    )}
                    {projects.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </PropertyRow>

              <PropertyRow icon={Calendar} label="Due">
                <div className="flex gap-1.5">
                  <DatePicker
                    value={task.due_date ?? null}
                    onChange={(date) => patchTask({ due_date: date })}
                    placeholder="No date"
                    className={cn(quietControl, "min-w-0 flex-1")}
                  />
                  <Input
                    type="time"
                    aria-label="Due time"
                    value={task.due_time ?? ""}
                    onChange={(e) => patchTask({ due_time: e.target.value || null })}
                    className={cn(quietControl, "w-28 shrink-0 dark:[color-scheme:dark]")}
                  />
                </div>
              </PropertyRow>

              <ReminderPicker
                reminders={reminders}
                onAdd={async (remindAt) => {
                  try {
                    const added = await reminderQueries.createReminder({
                      task_id: taskId,
                      remind_at: remindAt,
                    });
                    setReminders((prev) =>
                      [...prev, added].sort((a, b) => a.remind_at.localeCompare(b.remind_at)),
                    );
                    return true;
                  } catch (err) {
                    toastError("Couldn't add the reminder", err);
                    return false;
                  }
                }}
                onDelete={async (id) => {
                  try {
                    await reminderQueries.deleteReminder(id);
                    setReminders((prev) => prev.filter((r) => r.id !== id));
                    return true;
                  } catch (err) {
                    toastError("Couldn't delete the reminder", err);
                    return false;
                  }
                }}
              />

              <RecurrencePicker
                value={task.recurrence_rule ?? null}
                onChange={(rule) => patchTask({ recurrence_rule: rule })}
              />

              <PropertyRow icon={Flag} label="Priority">
                <Select value={task.priority} onValueChange={(v) => patchTask({ priority: v })}>
                  <SelectTrigger size="sm" aria-label="Priority" className={quietControl}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PRIORITIES.map(({ value, label, icon: Icon, color }) => (
                      <SelectItem key={value} value={value}>
                        <Icon className={cn("size-3.5", color)} />
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </PropertyRow>

              <PropertyRow icon={Hourglass} label="Estimate">
                <Input
                  value={estimateInput}
                  onChange={(e) => handleEstimateChange(e.target.value)}
                  onBlur={() => {
                    if (estimate !== undefined) setEstimateInput(formatDuration(estimate));
                    void estimateSave.flush();
                  }}
                  aria-label="Estimate"
                  aria-invalid={estimate === undefined}
                  onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                  placeholder="Such as 45m or 1h 30m"
                  className={quietControl}
                />
                {estimate === undefined && (
                  <p className="px-2 py-1 text-xs text-danger-ink">
                    Not saved. Write it like 45m or 1h 30m.
                  </p>
                )}
              </PropertyRow>

              <PropertyRow icon={Tag} label="Labels">
                <div className="flex min-h-8 flex-wrap items-center gap-1.5 py-1 pl-2">
                  {labels.map((label) => {
                    const isAssigned = currentLabels.some((l) => l.id === label.id);
                    return (
                      <button
                        key={label.id}
                        type="button"
                        aria-pressed={isAssigned}
                        onClick={() => toggleTaskLabel(taskId, label)}
                        className={cn(
                          "flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                          isAssigned
                            ? "bg-blue-soft text-blue-ink"
                            : "bg-track text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <span className="size-2 rounded-full" style={{ backgroundColor: label.color }} />
                        {label.name}
                        {isAssigned && <Check className="size-3" />}
                      </button>
                    );
                  })}
                  {labels.length === 0 && (
                    <span className="text-[13px] text-muted-foreground">No labels yet</span>
                  )}
                </div>
              </PropertyRow>
            </div>
          )}

          <hr className="my-4 border-border" />

          {/* Steps */}
          <section aria-label="Steps">
            <div className="flex h-8 items-center gap-2">
              <h3 className="font-display text-[17px] font-semibold">Steps</h3>
              {subtasks.length > 0 && (
                <span className="ml-auto text-xs tabular-nums text-muted-foreground">
                  {doneSteps} of {subtasks.length}
                </span>
              )}
            </div>
            <div className="mt-1 space-y-0.5">
              {subtasks.map((sub) => (
                <div
                  key={sub.id}
                  className="-mx-2 flex items-start gap-2.5 rounded-xl px-2 py-1.5 transition-colors hover:bg-well"
                >
                  <TaskCheckbox
                    status={sub.status as TaskStatus}
                    label={sub.title}
                    onChange={() => handleToggleSubtask(sub)}
                    className="mt-px"
                  />
                  <span
                    className={cn(
                      "min-w-0 text-sm break-words transition-colors duration-300",
                      isClosed(sub) && "text-muted-foreground line-through",
                    )}
                  >
                    {sub.title}
                  </span>
                </div>
              ))}
              {subtasks.length === 0 && task.depth >= 2 && (
                <p className="text-[13px] text-muted-foreground">A step at this level can't have its own steps.</p>
              )}
              {addingSubtask ? (
                <div className="flex items-center gap-2 pt-1">
                  <Input
                    autoFocus
                    value={newSubtaskTitle}
                    onChange={(e) => setNewSubtaskTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleAddSubtask();
                      if (e.key === "Escape") {
                        e.preventDefault();
                        setAddingSubtask(false);
                        setNewSubtaskTitle("");
                      }
                    }}
                    placeholder="What is the next step?"
                    aria-label="Step title"
                    className="h-8 flex-1 text-[13px] md:text-[13px]"
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!newSubtaskTitle.trim()}
                    loading={savingSubtask}
                    onClick={handleAddSubtask}
                  >
                    {savingSubtask ? "Adding" : "Add"}
                  </Button>
                </div>
              ) : (
                task.depth < 2 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="-ml-2.5 text-muted-foreground"
                    onClick={() => setAddingSubtask(true)}
                  >
                    <Plus />
                    Add step
                  </Button>
                )
              )}
            </div>
          </section>
        </div>

        {/* Notes */}
        <section aria-label="Notes" className={cn(column, "mt-5")}>
          <h3 className="mb-2 font-display text-[17px] font-semibold">Notes</h3>
          {notesConflict && (
            <div
              role="alert"
              className="mb-2 flex flex-wrap items-center gap-2 rounded-2xl bg-warning-soft px-3.5 py-2.5 text-[13px] text-warning-ink"
            >
              <TriangleAlert className="size-4 shrink-0" />
              <span className="flex-1">
                These notes were changed in another window. Yours aren't saved.
              </span>
              <Button size="sm" variant="outline" disabled={resolving} onClick={() => resolveConflict(false)}>
                Reload
              </Button>
              <Button size="sm" disabled={resolving} onClick={() => resolveConflict(true)}>
                Keep mine
              </Button>
            </div>
          )}
          {/* The room on the left is for the editor's block menu */}
          <div className="min-h-40 rounded-2xl bg-well py-3 [&_.bn-editor]:!pr-4 [&_.bn-editor]:!pl-13">
            <BlockNoteEditor
              key={notes.version}
              initialContent={notes.content}
              onChange={notesSave.schedule}
            />
          </div>
        </section>
      </div>

      <div className="shrink-0 border-t border-border py-3.5">
        <div className={cn(column, "flex flex-wrap items-center gap-2.5")}>
          {closed ? (
            <Button variant="secondary" onClick={() => changeStatus("todo")}>
              <RotateCcw />
              Reopen
            </Button>
          ) : (
            <>
              {isFocused && !startingFocus ? (
                <Button onClick={() => void openTodayWindow()}>
                  <Timer />
                  Show focus timer
                </Button>
              ) : (
                <Button loading={startingFocus} onClick={startFocus}>
                  <Play />
                  {startingFocus ? "Starting focus" : "Start focus"}
                </Button>
              )}
              <Button variant="secondary" onClick={() => changeStatus("done")}>
                <Check />
                Mark done
              </Button>
            </>
          )}
        </div>
      </div>
    </>
  );
}

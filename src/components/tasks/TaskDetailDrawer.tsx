import { useEffect, useRef, useState, useCallback, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  X,
  Trash2,
  Calendar,
  Clock,
  FolderKanban,
  Tag,
  ArrowUp,
  AlertTriangle,
  AlertCircle,
  Flame,
  Minus,
  Plus,
  CheckSquare2,
  Expand,
  Shrink,
  MoreHorizontal,
  ChevronRight,
} from "lucide-react";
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
import { Separator } from "@/components/ui/separator";
import { BlockNoteEditor } from "@/components/editor/BlockNoteEditor";
import { RecurrencePicker } from "@/components/tasks/RecurrencePicker";
import { ReminderPicker } from "@/components/tasks/ReminderPicker";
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
import { cn } from "@/lib/utils";
import { useTaskStore, type TaskPatch } from "@/stores/taskStore";
import * as taskQueries from "@/db/queries/tasks";
import * as reminderQueries from "@/db/queries/reminders";
import type { TaskRow, ReminderRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";

interface TaskDetailDrawerProps {
  taskId: string;
  onClose: () => void;
}

const PRIORITY_OPTIONS = [
  { value: "none", label: "None", icon: Minus, color: "text-muted-foreground" },
  { value: "low", label: "Low", icon: AlertCircle, color: "text-blue-400" },
  { value: "medium", label: "Medium", icon: AlertTriangle, color: "text-yellow-500" },
  { value: "high", label: "High", icon: ArrowUp, color: "text-orange-500" },
  { value: "urgent", label: "Urgent", icon: Flame, color: "text-red-500" },
];

const STATUS_OPTIONS = [
  { value: "todo", label: "To Do" },
  { value: "in_progress", label: "In Progress" },
  { value: "done", label: "Done" },
  { value: "cancelled", label: "Cancelled" },
];

const FOCUSABLE =
  'button:not(:disabled), input:not(:disabled), [href], [tabindex="0"], [contenteditable="true"]';

/** Slides over the page of its own app tab. The tab bar above it (34px) stays usable. */
export function TaskDetailDrawer({ taskId, onClose }: TaskDetailDrawerProps) {
  const { isActive } = useTabActive();
  const [visible, setVisible] = useState(false);
  const [fullPage, setFullPage] = useState(false);
  useWidgetBesideDrawer(isActive && !fullPage);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setVisible(true));
    return () => {
      cancelAnimationFrame(frame);
      // The drawer went on to another task, or is gone already
      clearTimeout(closeTimer.current);
    };
  }, [taskId]);

  // Keyboard focus moves into the drawer, and back to where it was afterwards.
  useEffect(() => {
    if (!isActive) return;
    const before = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    return () => before?.focus();
  }, [isActive]);

  const handleClose = () => {
    setVisible(false);
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(onClose, 200);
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

  return createPortal(
    <>
      {/* Backdrop — only shown in normal drawer mode */}
      {!fullPage && (
        <div
          className={cn(
            "fixed inset-0 right-[var(--ai-dock,0px)] z-40 bg-black/30 transition-opacity duration-200",
            visible ? "opacity-100" : "opacity-0",
          )}
          onClick={handleClose}
        />
      )}

      <div
        ref={panelRef}
        role="dialog"
        aria-modal={!fullPage}
        aria-label="Task details"
        tabIndex={-1}
        onKeyDown={handleTab}
        className={cn(
          "z-40 flex flex-col bg-background shadow-2xl outline-none transition-all duration-200 ease-out",
          fullPage
            ? "absolute inset-0"
            : "fixed bottom-0 right-[var(--ai-dock,0px)] top-[34px] w-[480px] max-w-[90vw] border-l border-border/50",
          !fullPage && (visible ? "translate-x-0" : "translate-x-full"),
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
      </div>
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
  // Properties section collapsed by default — focus stays on Title + Notes
  const [propertiesOpen, setPropertiesOpen] = useState(false);
  const [subtasksOpen, setSubtasksOpen] = useState(false);
  const [subtaskHeight, setSubtaskHeight] = useState(120);

  const isResizingRef = useRef(false);
  const resizeStartY = useRef(0);
  const resizeStartHeight = useRef(0);

  const handleResizeMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    isResizingRef.current = true;
    resizeStartY.current = e.clientY;
    resizeStartHeight.current = subtaskHeight;

    const onMouseMove = (ev: MouseEvent) => {
      if (!isResizingRef.current) return;
      const delta = resizeStartY.current - ev.clientY; // drag up → bigger
      setSubtaskHeight(Math.max(80, Math.min(500, resizeStartHeight.current + delta)));
    };
    const onMouseUp = () => {
      isResizingRef.current = false;
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  }, [subtaskHeight]);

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
      if (first && subs.length > 0) setSubtasksOpen(true);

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

  const header = (menu?: ReactNode) => (
    <>
      <div className="flex items-center justify-between px-5 py-3">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="font-medium">Task details</span>
          {load.status === "ready" && !notesConflict && (
            <span role="status" className="text-muted-foreground/70">
              {statuses.includes("error") ? (
                <span className="text-destructive">
                  Not saved ·{" "}
                  <button type="button" className="underline" onClick={retrySaves}>
                    Retry
                  </button>
                </span>
              ) : statuses.includes("saving") || statuses.includes("pending") ? (
                "Saving..."
              ) : statuses.includes("saved") ? (
                "Saved"
              ) : null}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-muted-foreground"
            title={fullPage ? "Collapse" : "Expand"}
            aria-label={fullPage ? "Collapse" : "Expand"}
            onClick={onToggleFullPage}
          >
            {fullPage ? <Shrink className="h-3.5 w-3.5" /> : <Expand className="h-3.5 w-3.5" />}
          </Button>
          {menu}
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-muted-foreground"
            aria-label="Close"
            onClick={onClose}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
      <Separator />
    </>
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
          <LoadingState />
        )}
      </>
    );
  }

  const priorityCfg = PRIORITY_OPTIONS.find((p) => p.value === task.priority);
  const PriorityIcon = priorityCfg?.icon ?? Minus;
  const projectName = projects.find((p) => p.id === task.project_id)?.name;
  const hasMetadata =
    task.status !== "todo" ||
    task.priority !== "none" ||
    task.project_id != null ||
    task.due_date != null ||
    currentLabels.length > 0;

  return (
    <>
      {header(
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-muted-foreground"
              aria-label="More actions"
            >
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem onClick={() => setPropertiesOpen((v) => !v)}>
              {propertiesOpen ? "Hide properties" : "Show properties"}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-destructive focus:text-destructive"
              onClick={handleDelete}
            >
              <Trash2 className="mr-2 h-3.5 w-3.5" />Delete task
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>,
      )}

      {/* Scrollable content — Notes + Properties (subtasks lives below, outside scroll) */}
      <div className="sidebar-scroll min-h-0 flex-1 overflow-auto">
        <div className="flex w-full flex-col">

          {/* ── Title ── */}
          <div className="px-14 pt-5">
            <Input
              value={title}
              onChange={(e) => handleTitleChange(e.target.value)}
              onBlur={handleTitleBlur}
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
              className="border-none bg-transparent px-0 text-xl font-semibold shadow-none placeholder:text-muted-foreground/40 focus-visible:ring-0"
              placeholder="Task title"
              aria-label="Task title"
            />
          </div>

          {/* ── Properties toggle ── */}
          <div className="px-14 pb-2 pt-2">
            <button
              onClick={() => setPropertiesOpen((v) => !v)}
              className="flex items-center gap-1.5 text-xs text-muted-foreground/60 transition-colors hover:text-muted-foreground"
            >
              <ChevronRight
                className={cn("h-3 w-3 transition-transform", propertiesOpen && "rotate-90")}
              />
              Properties
            </button>

            {/* Summary chips when collapsed + has non-default values */}
            {!propertiesOpen && hasMetadata && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {task.status !== "todo" && (
                  <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                    {STATUS_OPTIONS.find((s) => s.value === task.status)?.label}
                  </span>
                )}
                {task.priority !== "none" && (
                  <span className={cn("flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px]", priorityCfg?.color)}>
                    <PriorityIcon className="h-2.5 w-2.5" />{priorityCfg?.label}
                  </span>
                )}
                {projectName && (
                  <span className="flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                    <FolderKanban className="h-2.5 w-2.5" />{projectName}
                  </span>
                )}
                {task.due_date && (
                  <span className="flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                    <Calendar className="h-2.5 w-2.5" />{task.due_date}
                  </span>
                )}
                {currentLabels.map((l) => (
                  <span
                    key={l.id}
                    className="rounded-full px-2 py-0.5 text-[11px] text-white"
                    style={{ backgroundColor: l.color }}
                  >
                    {l.name}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* ── Properties panel (expanded) ── */}
          {propertiesOpen && (
            <div className="space-y-2.5 border-y border-border/40 bg-muted/10 px-5 py-3">
              {/* Status */}
              <div className="flex items-center gap-3">
                <span className="w-20 shrink-0 text-xs text-muted-foreground">Status</span>
                <Select value={task.status} onValueChange={(v) => changeStatus(v as TaskStatus)}>
                  <SelectTrigger className="h-7 flex-1 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {STATUS_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Priority */}
              <div className="flex items-center gap-3">
                <span className="w-20 shrink-0 text-xs text-muted-foreground">Priority</span>
                <Select value={task.priority} onValueChange={(v) => patchTask({ priority: v })}>
                  <SelectTrigger className="h-7 flex-1 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {PRIORITY_OPTIONS.map((opt) => {
                      const Icon = opt.icon;
                      return (
                        <SelectItem key={opt.value} value={opt.value}>
                          <div className="flex items-center gap-2">
                            <Icon className={cn("h-3.5 w-3.5", opt.color)} />{opt.label}
                          </div>
                        </SelectItem>
                      );
                    })}
                  </SelectContent>
                </Select>
              </div>

              {/* Project */}
              <div className="flex items-center gap-3">
                <span className="flex w-20 shrink-0 items-center gap-1 text-xs text-muted-foreground">
                  <FolderKanban className="h-3 w-3" />Project
                </span>
                <Select
                  value={task.project_id ?? "__none__"}
                  onValueChange={(v) => patchTask({ project_id: v === "__none__" ? null : v })}
                >
                  <SelectTrigger className="h-7 flex-1 text-xs"><SelectValue placeholder="No project" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">No project</SelectItem>
                    {task.project_id && !projectName && (
                      <SelectItem value={task.project_id}>Archived project</SelectItem>
                    )}
                    {projects.map((p) => (
                      <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Due date */}
              <div className="flex items-center gap-3">
                <span className="flex w-20 shrink-0 items-center gap-1 text-xs text-muted-foreground">
                  <Calendar className="h-3 w-3" />Due date
                </span>
                <DatePicker
                  value={task.due_date ?? null}
                  onChange={(date) => patchTask({ due_date: date })}
                  size="sm"
                  className="flex-1"
                />
              </div>

              {/* Due time */}
              <div className="flex items-center gap-3">
                <span className="flex w-20 shrink-0 items-center gap-1 text-xs text-muted-foreground">
                  <Clock className="h-3 w-3" />Due time
                </span>
                <Input
                  type="time"
                  aria-label="Due time"
                  value={task.due_time ?? ""}
                  onChange={(e) => patchTask({ due_time: e.target.value || null })}
                  className="h-7 flex-1 text-xs"
                />
              </div>

              {/* Estimate */}
              <div className="flex items-center gap-3">
                <span className="flex w-20 shrink-0 items-center gap-1 text-xs text-muted-foreground">
                  <Clock className="h-3 w-3" />Estimate
                </span>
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
                  placeholder="e.g. 1h 30m, 45m"
                  className="h-7 flex-1 text-xs"
                />
              </div>

              {estimate === undefined && (
                <p className="pl-[92px] text-[11px] text-destructive">
                  Not saved. Write it like 45m or 1h 30m.
                </p>
              )}

              {/* Recurrence */}
              <RecurrencePicker
                value={task.recurrence_rule ?? null}
                onChange={(rule) => patchTask({ recurrence_rule: rule })}
              />

              {/* Labels */}
              <div>
                <div className="mb-1.5 flex items-center gap-1">
                  <Tag className="h-3 w-3 text-muted-foreground" />
                  <span className="text-xs text-muted-foreground">Labels</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {labels.map((label) => {
                    const isAssigned = currentLabels.some((l) => l.id === label.id);
                    return (
                      <button
                        key={label.id}
                        type="button"
                        aria-pressed={isAssigned}
                        onClick={() => toggleTaskLabel(taskId, label)}
                        className={cn(
                          "rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors",
                          isAssigned
                            ? "border-transparent text-white"
                            : "border-border text-muted-foreground hover:border-foreground/20",
                        )}
                        style={isAssigned ? { backgroundColor: label.color } : undefined}
                      >
                        {label.name}
                      </button>
                    );
                  })}
                  {labels.length === 0 && (
                    <span className="text-[11px] text-muted-foreground">No labels yet</span>
                  )}
                </div>
              </div>

              {/* Reminders */}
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
            </div>
          )}

          {/* ── Notes ── */}
          <div className="min-h-[200px] flex-1 pb-5 pt-4">
            <span className="mb-1 block px-14 text-xs font-medium text-muted-foreground">Notes</span>
            {notesConflict && (
              <div
                role="alert"
                className="mx-14 mb-2 flex flex-wrap items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs"
              >
                <span className="flex-1">
                  These notes were changed in another window. Yours aren't saved.
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  disabled={resolving}
                  onClick={() => resolveConflict(false)}
                >
                  Reload
                </Button>
                <Button
                  size="sm"
                  className="h-7 text-xs"
                  disabled={resolving}
                  onClick={() => resolveConflict(true)}
                >
                  Keep mine
                </Button>
              </div>
            )}
            {/* Override bn-editor's default pl:56px/pr:32px to match px-5 of other elements */}
            <div className="[&_.bn-editor]:!pl-14 [&_.bn-editor]:!pr-14">
              <BlockNoteEditor
                key={notes.version}
                initialContent={notes.content}
                onChange={notesSave.schedule}
              />
            </div>
          </div>

        </div>
      </div>

      {/* ── Subtasks — bottom-anchored, resizable ── */}
      <div
        className="relative flex shrink-0 flex-col border-t border-border/40"
        style={subtasksOpen ? { height: subtaskHeight } : undefined}
      >
        {/* Resize handle — drag up/down to resize */}
        {subtasksOpen && (
          <div
            onMouseDown={handleResizeMouseDown}
            className="absolute inset-x-0 top-0 z-10 flex h-3 cursor-ns-resize items-center justify-center"
          >
            <div className="h-[3px] w-10 rounded-full bg-border/60 transition-colors group-hover:bg-border" />
          </div>
        )}

        {/* Header row */}
        <div className="flex flex-shrink-0 items-center px-5 pb-1 pt-3">
          <button
            type="button"
            aria-expanded={subtasksOpen}
            onClick={() => setSubtasksOpen((v) => !v)}
            className="flex flex-1 items-center gap-1.5 text-xs text-muted-foreground/60 transition-colors hover:text-muted-foreground"
          >
            <ChevronRight
              className={cn("h-3 w-3 transition-transform", subtasksOpen && "rotate-90")}
            />
            <CheckSquare2 className="h-3 w-3" />
            Subtasks
            {subtasks.length > 0 && (
              <span className="ml-1 rounded-full bg-muted px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground">
                {subtasks.filter((s) => s.status === "done").length}/{subtasks.length}
              </span>
            )}
          </button>
          {task.depth < 2 && (
            <Button
              variant="ghost"
              size="icon"
              className="h-5 w-5"
              aria-label="Add subtask"
              onClick={() => {
                setSubtasksOpen(true);
                setAddingSubtask(true);
              }}
            >
              <Plus className="h-3 w-3" />
            </Button>
          )}
        </div>

        {/* Scrollable subtask list */}
        {subtasksOpen && (
          <div className="flex-1 overflow-auto px-5 pb-3">
            <div className="space-y-1">
              {subtasks.map((sub) => {
                return (
                  <div key={sub.id} className="flex items-center gap-2 rounded-md px-1 py-0.5 hover:bg-muted/40">
                    <TaskCheckbox
                      status={sub.status as TaskStatus}
                      label={sub.title}
                      onChange={() => handleToggleSubtask(sub)}
                    />
                    <span className={cn("text-xs", (sub.status === "done" || sub.status === "cancelled") && "text-muted-foreground line-through")}>
                      {sub.title}
                    </span>
                  </div>
                );
              })}
              {addingSubtask && (
                <div className="mt-1 flex items-center gap-2">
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
                    placeholder="Subtask title..."
                    className="h-7 flex-1 text-xs"
                  />
                  <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={!newSubtaskTitle.trim() || savingSubtask} onClick={handleAddSubtask}>
                    Add
                  </Button>
                </div>
              )}
              {subtasks.length === 0 && !addingSubtask && (
                <p className="text-[11px] text-muted-foreground/50">No subtasks yet</p>
              )}
            </div>
          </div>
        )}
      </div>

    </>
  );
}

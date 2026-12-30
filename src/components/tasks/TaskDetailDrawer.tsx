import { useEffect, useLayoutEffect, useRef, useState, useCallback, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  Calendar,
  Check,
  Expand,
  Eye,
  EyeOff,
  Flag,
  Folder,
  Hourglass,
  Play,
  Plus,
  RotateCcw,
  Shrink,
  Tag,
  Timer,
  TriangleAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { CloseButton } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Collapse, EASE_LEAVE, EASE_OUT, ListRow, useFlash } from "@/components/ui/motion";
import { NoticeSlot } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Tip } from "@/components/ui/tooltip";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import { useWidgetBesideDrawer } from "@/components/ai/AiWidget";
import { BlockNoteEditor } from "@/components/editor/BlockNoteEditor";
import { TitleField } from "@/components/editor/TitleField";
import { useTabActive, useTabKeydown } from "@/components/layout/TabActive";
import { PropertyRow, ValueButton } from "@/components/tasks/PropertyRow";
import { RecurrencePicker } from "@/components/tasks/RecurrencePicker";
import { ReminderPicker } from "@/components/tasks/ReminderPicker";
import { nextStatus, TaskCheckbox } from "@/components/tasks/TaskCheckbox";
import { TaskContextMenu, TaskMenuButton, useLabelsOf } from "@/components/tasks/TaskMenu";
import { DueValue, LabelsValue, PriorityValue, ProjectValue } from "@/components/tasks/TaskValues";
import { isClosed, STATUSES } from "@/components/tasks/taskDisplay";
import { statusItems } from "@/components/tasks/taskOptions";
import { cancelAutosave, hasPendingAutosave, useAutosave } from "@/lib/autosave";
import { useShowing } from "@/lib/currentView";
import { emitDataChanged, useDataChanged } from "@/lib/dataEvents";
import { formatDuration, parseDuration } from "@/lib/duration";
import { toastError } from "@/lib/errors";
import {
  discardTaskEdits,
  flushTaskEdits,
  hasTaskEdits,
  keepMyNotes,
  NotesConflictError,
  savedNotes,
  saveNotes,
  taskAutosaveKey,
} from "@/lib/taskActions";
import { isInFocus, toggleFocus, useStepRequest } from "@/lib/taskChanges";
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

const CLOSE_MS = 220;

/** Where a full page goes: beside the sidebar and below the toolbar, whatever their size is now */
function useMainRect(enabled: boolean) {
  const [rect, setRect] = useState<Pick<DOMRect, "left" | "top" | "width" | "height"> | null>(null);
  useLayoutEffect(() => {
    const main = document.getElementById("main-content");
    if (!enabled || !main) return setRect(null);
    const measure = () => {
      const { left, top, width, height } = main.getBoundingClientRect();
      setRect({ left, top, width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(main);
    return () => observer.disconnect();
  }, [enabled]);
  return rect;
}

/** Slides over the page of its own app tab. The toolbar above it (52px) stays usable. */
export function TaskDetailDrawer({ taskId, onClose }: TaskDetailDrawerProps) {
  const { isActive } = useTabActive();
  const [closing, setClosing] = useState(false);
  const [fullPage, setFullPage] = useState(false);
  useWidgetBesideDrawer(isActive && !fullPage);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const rect = useMainRect(fullPage && isActive);
  // Between the drawer and the full page it grows from the one shape to the other
  const shape = useRef<DOMRect>(undefined);
  const toggleFullPage = () => {
    shape.current = panelRef.current?.getBoundingClientRect();
    setFullPage((v) => !v);
  };
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const before = shape.current;
    if (!panel || !before || (fullPage && !rect)) return;
    shape.current = undefined;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const now = panel.getBoundingClientRect();
    panel.animate(
      [
        {
          transformOrigin: "0 0",
          transform: `translate(${before.left - now.left}px, ${before.top - now.top}px) scale(${before.width / now.width}, ${before.height / now.height})`,
        },
        { transformOrigin: "0 0", transform: "none" },
      ],
      { duration: 420, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
    );
    // Not seen while it is stretched
    for (const child of panel.children) child.animate([{ opacity: 0 }, { opacity: 0, offset: 0.3 }, { opacity: 1 }], 320);
  }, [fullPage, rect]);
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

  const hidden = fullPage ? { opacity: 0 } : { x: "calc(100% + 12px)" };
  const leave = { duration: CLOSE_MS / 1000, ease: EASE_LEAVE } as const;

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
        style={fullPage && rect ? { ...rect } : undefined}
        transition={closing ? leave : { duration: 0.44, ease: EASE_OUT }}
        className={cn(
          "z-40 flex flex-col overflow-hidden bg-card outline-none",
          fullPage
            ? "fixed"
            : // With its margin it stays within the 480px that the chat keeps free
              "elev-pop fixed top-[60px] right-[calc(var(--ai-dock,0px)+12px)] bottom-3 w-[460px] max-w-[calc(100vw-24px)] rounded-3xl",
        )}
      >
        {/* Keyed, so nothing of one task can end up in another */}
        <TaskDetailContent
          key={taskId}
          taskId={taskId}
          fullPage={fullPage}
          onToggleFullPage={toggleFullPage}
          onClose={handleClose}
          onDeleted={onClose}
        />
      </motion.div>
    </>,
    document.body,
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
  const hasLabels = useLabelsOf(taskId).length > 0;
  const { updateTask, setStatus, createTask, loadTaskMeta, loadLabels } = useTaskStore.getState();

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
  const isFocused = usePomodoroStore(isInFocus(taskId));
  const [propertySaved, flashSaved] = useFlash(2000);
  /** The step that was added last, to light it up */
  const [newStepId, setNewStepId] = useState<string | null>(null);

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
    if (await updateTask(taskId, data)) flashSaved();
    else void refresh();
  };

  const changeStatus = async (status: TaskStatus) => {
    setTask((prev) => prev && { ...prev, status });
    if (!(await setStatus(taskId, status))) void refresh();
  };

  const startFocus = async () => {
    setStartingFocus(true);
    await toggleFocus(taskId, { showTimer: true });
    setStartingFocus(false);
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
      const created = await createTask({
        title: subtaskTitle,
        parent_id: taskId,
        project_id: task.project_id,
        depth: task.depth + 1,
      });
      setNewStepId(created.id);
      setNewSubtaskTitle("");
    } catch {
      // The store told the user. The title stays, so they can try again.
    } finally {
      setSavingSubtask(false);
    }
  };

  // A menu asked for a new step before the task was open
  const stepRequested = useStepRequest((s) => s.taskId === taskId);
  const isReady = load.status === "ready";
  useEffect(() => {
    if (!stepRequested || !isReady) return;
    useStepRequest.setState({ taskId: null });
    setAddingSubtask(true);
  }, [stepRequested, isReady]);

  const retrySaves = () => {
    void titleSave.retry();
    void estimateSave.retry();
    void notesSave.retry();
  };
  const statuses = [titleSave.status, estimateSave.status, notesSave.status];

  const saveState = statuses.includes("error")
    ? "failed"
    : statuses.includes("saving") || statuses.includes("pending")
      ? "saving"
      : statuses.includes("saved")
        ? "saved"
        : "idle";

  const header = (start?: ReactNode, menu?: ReactNode) => (
    <div className="flex h-15 shrink-0 items-center gap-2 px-5 pt-2">
      {start}
      {isReady && !notesConflict && <SaveMark state={saveState} flash={propertySaved} onRetry={retrySaves} />}
      <div className="ml-auto flex items-center gap-1">
        {isReady && (
          <Tip label={fullPage ? "Back to the side" : "Full page"}>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={fullPage ? "Collapse" : "Expand"}
              onClick={onToggleFullPage}
            >
              {fullPage ? <Shrink /> : <Expand />}
            </Button>
          </Tip>
        )}
        {menu}
        <CloseButton className="ml-1" onClick={onClose} />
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
          <ErrorState title="Couldn't load this task" error={load.error} onRetry={() => void refresh()} />
        ) : load.status === "deleted" ? (
          <EmptyState
            art="searchempty"
            title="This task no longer exists"
            description="It was deleted, here or on another device."
            action={
              <Button variant="secondary" onClick={onClose}>
                Close
              </Button>
            }
          />
        ) : load.status === "unsaved" ? (
          <EmptyState
            art="sync"
            title="Your last changes aren't saved"
            description="Saving yours replaces what was written somewhere else."
            action={
              <div className="flex w-full max-w-72 flex-col gap-2">
                <Button className="h-10" loading={resolving} onClick={saveMine}>
                  {resolving ? "Saving" : "Save my changes"}
                </Button>
                <Button className="h-10" variant="neutral" disabled={resolving} onClick={discardAndLoad}>
                  Discard my changes
                </Button>
              </div>
            }
          />
        ) : (
          <TaskSkeleton />
        )}
      </>
    );
  }

  const status = STATUSES.find((s) => s.value === task.status);
  const closed = isClosed(task);
  const values = { task, onChange: (patch: TaskPatch) => void patchTask(patch) };
  const doneSteps = subtasks.filter((s) => s.status === "done").length;
  // A full page has room to keep the lines readable
  const column = cn("px-6", fullPage && "mx-auto w-full max-w-3xl");

  return (
    <>
      {header(
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <ValueButton
              look="chip"
              arrow
              aria-label={`Status: ${status?.label}`}
              className={cn("px-3 font-semibold [&>svg]:opacity-100", status?.pill)}
            >
              <span className={cn("size-2 rounded-full", status?.dot)} />
              {status?.label}
            </ValueButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            menu={() => ({ groups: [{ items: statusItems(task.status, (value) => void changeStatus(value)) }] })}
          />
        </DropdownMenu>,
        <TaskMenuButton
          task={task}
          keys="none"
          size="icon-sm"
          hideHeader
          onDeleted={onDeleted}
          extra={{
            label: propertiesOpen ? "Hide properties" : "Show properties",
            icon: propertiesOpen ? EyeOff : Eye,
            onSelect: () => setPropertiesOpen((v) => !v),
          }}
        />,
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
          <Collapse open={!propertiesOpen}>
            <div className="flex flex-wrap gap-1.5 pt-3">
              {task.project_id && <ProjectValue {...values} look="chip" />}
              {task.due_date && <DueValue {...values} look="chip" />}
              {task.priority !== "none" && <PriorityValue {...values} look="chip" />}
              {hasLabels && <LabelsValue taskId={taskId} look="chip" />}
            </div>
          </Collapse>

          <Collapse open={propertiesOpen}>
            <div className="space-y-0.5 pt-4">
              <PropertyRow icon={Folder} label="Project">
                <ProjectValue {...values} />
              </PropertyRow>
              <PropertyRow icon={Calendar} label="Due">
                <DueValue {...values} />
              </PropertyRow>
              <ReminderPicker task={task} reminders={reminders} />
              <RecurrencePicker
                value={task.recurrence_rule ?? null}
                dueDate={task.due_date}
                onChange={(rule) => void patchTask({ recurrence_rule: rule })}
              />
              <PropertyRow icon={Flag} label="Priority">
                <PriorityValue {...values} />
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
                  aria-invalid={estimate === undefined || undefined}
                  aria-describedby={estimate === undefined ? "estimate-error" : undefined}
                  onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                  placeholder="Such as 45m or 1h 30m"
                  className="h-8 rounded-[10px] border-transparent bg-transparent px-2 text-[13px] font-medium placeholder:font-normal hover:bg-well focus-visible:bg-card"
                />
                <Collapse open={estimate === undefined}>
                  <p id="estimate-error" role="alert" className="px-2 py-1 text-xs text-danger-ink">
                    Not saved. Write it like 45m or 1h 30m.
                  </p>
                </Collapse>
              </PropertyRow>
              <PropertyRow icon={Tag} label="Labels">
                <LabelsValue taskId={taskId} />
              </PropertyRow>
            </div>
          </Collapse>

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
              <AnimatePresence initial={false}>
                {subtasks.map((sub, index) => (
                  <ListRow key={sub.id}>
                    <TaskContextMenu
                      task={sub}
                      keys="none"
                      position={`Step ${index + 1} of ${subtasks.length}`}
                    >
                      <div
                        className={cn(
                          "-mx-2 flex items-start gap-2.5 rounded-xl px-2 py-1.5 transition-colors hover:bg-well",
                          sub.id === newStepId && "motion-glow",
                        )}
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
                    </TaskContextMenu>
                  </ListRow>
                ))}
              </AnimatePresence>
              {subtasks.length === 0 && task.depth >= 2 && (
                <p className="text-[13px] text-muted-foreground">A step at this level can't have its own steps.</p>
              )}
              <Collapse open={addingSubtask}>
                <div className="flex items-center gap-2 pt-1">
                  <Input
                    autoFocus
                    value={newSubtaskTitle}
                    onChange={(e) => setNewSubtaskTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) void handleAddSubtask();
                      if (e.key === "Escape") {
                        e.preventDefault();
                        setAddingSubtask(false);
                        setNewSubtaskTitle("");
                      }
                    }}
                    placeholder="What is the next step?"
                    aria-label="Step title"
                    className="flex-1 text-[13px]"
                  />
                  <Button
                    variant="secondary"
                    loading={savingSubtask}
                    onClick={() => {
                      if (newSubtaskTitle.trim()) void handleAddSubtask();
                      else setAddingSubtask(false);
                    }}
                  >
                    {savingSubtask ? "Adding" : newSubtaskTitle.trim() ? "Add" : "Cancel"}
                  </Button>
                </div>
              </Collapse>
              {!addingSubtask && task.depth < 2 && (
                <Button size="sm" variant="ghost" className="-ml-2 text-blue-ink" onClick={() => setAddingSubtask(true)}>
                  <Plus />
                  Add a step
                </Button>
              )}
            </div>
          </section>
        </div>

        {/* Notes */}
        <section aria-label="Notes" className={cn(column, "mt-5")}>
          <h3 className="mb-2 font-display text-[17px] font-semibold">Notes</h3>
          <NoticeSlot className="pb-2">
            {notesConflict && (
              <div role="alert" className="rounded-2xl bg-warning-soft px-3.5 pt-3 pb-2.5 text-[13px] text-warning-ink">
                <p className="flex gap-2.5">
                  <TriangleAlert className="mt-px size-4 shrink-0" />
                  These notes were changed in another window. Yours aren't saved yet.
                </p>
                <div className="mt-2 flex justify-end gap-1.5">
                  <Button size="sm" variant="ghost" disabled={resolving} onClick={() => resolveConflict(false)}>
                    Use the other
                  </Button>
                  <Button size="sm" variant="secondary" loading={resolving} onClick={() => resolveConflict(true)}>
                    {resolving ? "Saving" : "Keep mine"}
                  </Button>
                </div>
              </div>
            )}
          </NoticeSlot>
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

      <div className="shrink-0 bg-well py-3.5">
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

/** Says for a moment that everything is saved. What isn't stays until it is. */
function SaveMark({
  state,
  flash,
  onRetry,
}: {
  state: "failed" | "saving" | "saved" | "idle";
  /** A value from a list was saved */
  flash: boolean;
  onRetry: () => void;
}) {
  const [isFresh, refresh] = useFlash(2000);
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    if (state === "saved") refreshRef.current();
  }, [state]);
  const shown = state === "failed" || state === "saving" ? state : (state === "saved" && isFresh) || flash ? "saved" : null;
  return (
    <span role="status" className="text-xs text-muted-foreground">
      <AnimatePresence mode="wait" initial={false}>
        {shown && (
          <motion.span
            key={shown}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.12 }}
            className="flex items-center gap-1.5"
          >
            {shown === "failed" ? (
              <>
                <TriangleAlert className="size-3.5 text-danger" />
                <span className="text-danger-ink">Not saved</span>
                <button type="button" className="font-semibold text-blue-ink hover:underline" onClick={onRetry}>
                  Try again
                </button>
              </>
            ) : shown === "saving" ? (
              <>
                <Spinner className="size-3 text-primary" />
                Saving
              </>
            ) : (
              <>
                <Check className="motion-mark size-3.5 text-success" />
                Saved
              </>
            )}
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  );
}

/** The drawer in its own shape until the task is there */
function TaskSkeleton() {
  return (
    <div role="status" aria-label="Loading the task" className="view-state-delayed px-6">
      <Skeleton className="-mt-10 h-7 w-24 rounded-full" />
      <Skeleton className="mt-6 h-8 w-4/5 rounded-full" />
      <div className="mt-6 space-y-5">
        {[60, 45, 70, 50, 35].map((width) => (
          <div key={width} className="flex gap-6">
            <Skeleton className="h-3 w-20 rounded-full" />
            <Skeleton className="h-3 rounded-full" style={{ width: `${width / 1.6}%` }} />
          </div>
        ))}
      </div>
      <Skeleton className="mt-9 h-4 w-20 rounded-full" />
      <Skeleton className="mt-4 h-3 w-2/3 rounded-full" />
      <Skeleton className="mt-3 h-3 w-1/2 rounded-full" />
    </div>
  );
}

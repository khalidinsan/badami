import { useState, useRef, useCallback, useEffect } from "react";
import dayjs from "dayjs";
import { Bell, Plus, Maximize2, Minimize2 } from "lucide-react";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { isDoneStatus } from "@/components/planning/TaskDone";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { MiniBlockNote } from "@/components/editor/MiniBlockNote";
import { TaskCheckbox } from "@/components/tasks/TaskCheckbox";
import * as reminderQueries from "@/db/queries/reminders";
import * as taskQueries from "@/db/queries/tasks";
import { cancelAutosave, useAutosave } from "@/lib/autosave";
import { emitDataChanged, useDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import {
  keepMyNotes,
  NotesConflictError,
  savedNotes,
  taskAutosaveKey,
} from "@/lib/taskActions";
import { usePlanningStore } from "@/stores/planningStore";
import type { ReminderRow, TaskRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";
import { CAPTION, QUICK } from "./parts";
import { StickyTaskActions, type StickyTaskActionsProps } from "./StickyTaskActions";

interface StickyTaskExpandProps {
  task: TaskRow;
  actions: Omit<StickyTaskActionsProps, "task">;
}

/** "15 min before" for a reminder shortly before the task, else its date and time. */
function reminderText(remindAt: string, { due_date, due_time }: TaskRow): string {
  const at = dayjs(remindAt);
  if (due_date && due_time) {
    const minutes = dayjs(`${due_date}T${due_time}`).diff(at, "minute");
    if (minutes === 0) return "On time";
    if (minutes > 0 && minutes < 60) return `${minutes} min before`;
  }
  return at.format(at.format("YYYY-MM-DD") === due_date ? "HH:mm" : "MMM D, HH:mm");
}

// Typed notes that are not stored yet, to show again after closing and reopening a task
const unsavedNotes = new Map<string, string>();

/** Mount with the task id as `key`. */
export function StickyTaskExpand({ task, actions }: StickyTaskExpandProps) {
  const updateTask = usePlanningStore((s) => s.updateTask);
  const saveNotes = usePlanningStore((s) => s.saveNotes);
  const setStatus = usePlanningStore((s) => s.setStatus);
  const [dueTime, setDueTime] = useState(task.due_time ?? "");
  const [subtasks, setSubtasks] = useState<TaskRow[]>([]);
  const [reminders, setReminders] = useState<ReminderRow[]>([]);
  const [subtasksFailed, setSubtasksFailed] = useState(false);
  const [addingSubtask, setAddingSubtask] = useState(false);
  const [newSubtaskTitle, setNewSubtaskTitle] = useState("");
  const [notesExpanded, setNotesExpanded] = useState(false);

  useEffect(() => {
    setDueTime(task.due_time ?? "");
  }, [task.due_time]);

  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const notes = useAutosave<string>(taskAutosaveKey(task.id, "content"), async (content) => {
    try {
      await saveNotes(task.id, content);
      if (unsavedNotes.get(task.id) === content) unsavedNotes.delete(task.id);
    } catch (err) {
      if (!mounted.current) toastError(`Couldn't save the notes of "${task.title}"`, err);
      throw err;
    }
  });
  const notesUnsaved =
    notes.status === "pending" || notes.status === "saving" || notes.status === "error";

  // Take over stored notes only while the user isn't editing. `savedNotes` is the
  // version the editor started from, so saving over a newer one is noticed.
  const [notesFocused, setNotesFocused] = useState(false);
  const [shownNotes, setShownNotes] = useState(() => unsavedNotes.get(task.id) ?? task.content);
  useEffect(() => {
    if (notesUnsaved || notesFocused) return;
    savedNotes.set(task.id, task.content);
    setShownNotes(task.content);
  }, [task.id, task.content, notesUnsaved, notesFocused]);

  const handleNotesChange = (content: string) => {
    unsavedNotes.set(task.id, content);
    notes.schedule(content);
  };

  const handleUseOtherNotes = () => {
    unsavedNotes.delete(task.id);
    cancelAutosave(taskAutosaveKey(task.id, "content"));
  };

  // Only the newest request counts: toggling a subtask outdates the ones before.
  const subtaskRequest = useRef(0);
  const loadDetails = useCallback(async () => {
    const request = ++subtaskRequest.current;
    try {
      const [steps, reminders] = await Promise.all([
        taskQueries.getSubtasks(task.id),
        reminderQueries.getRemindersForTask(task.id),
      ]);
      if (request !== subtaskRequest.current) return;
      setSubtasks(steps);
      setReminders(reminders);
      setSubtasksFailed(false);
    } catch (err) {
      if (request !== subtaskRequest.current) return;
      console.error("Couldn't load the steps and reminders", err);
      setSubtasksFailed(true);
    }
  }, [task.id]);
  useEffect(() => void loadDetails(), [loadDetails]);
  useDataChanged(["tasks"], () => void loadDetails());

  const handleSubtaskStatus = async (id: string, status: TaskStatus) => {
    subtaskRequest.current++;
    setSubtasks((prev) => prev.map((s) => (s.id === id ? { ...s, status } : s)));
    if (!(await setStatus(id, status))) void loadDetails();
  };

  const handleAddSubtask = async () => {
    const title = newSubtaskTitle.trim();
    if (!title) return;
    // Cleared first, so Enter followed by blur doesn't add it twice.
    setNewSubtaskTitle("");
    try {
      const created = await taskQueries.createTask({
        title,
        parent_id: task.id,
        project_id: task.project_id,
        depth: (task.depth ?? 0) + 1,
      });
      emitDataChanged("tasks", created.id);
    } catch (err) {
      setAddingSubtask(true);
      setNewSubtaskTitle((text) => text || title);
      toastError("Couldn't add the step", err);
    }
  };

  const reminder = reminders.find((r) => !r.is_sent);

  return (
    <motion.div
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={QUICK}
      className="overflow-hidden"
    >
      <div className="space-y-2 px-1.5 pt-1 pb-2.5">
        <div className="border-b border-border pb-1">
          <StickyTaskActions task={task} {...actions} />
        </div>

        {/* Steps */}
        <div>
          {subtasksFailed && (
            <p role="alert" className="px-1 pb-1 text-xs text-danger-ink">
              Couldn't load the steps.{" "}
              <button className="font-semibold underline" onClick={() => void loadDetails()}>
                Retry
              </button>
            </p>
          )}
          {subtasks.map((sub) => (
            <div key={sub.id} className="flex items-start gap-2 rounded-lg px-1 py-1 hover:bg-well">
              <TaskCheckbox
                status={sub.status as TaskStatus}
                onChange={(status) => void handleSubtaskStatus(sub.id, status)}
                label={sub.title}
              />
              <span
                className={cn(
                  "min-w-0 text-xs leading-[18px] break-words",
                  isDoneStatus(sub.status) && "text-muted-foreground line-through",
                )}
              >
                {sub.title || "Untitled"}
              </span>
            </div>
          ))}
          {addingSubtask ? (
            <input
              // eslint-disable-next-line jsx-a11y/no-autofocus
              autoFocus
              aria-label="New step"
              value={newSubtaskTitle}
              onChange={(e) => setNewSubtaskTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  void handleAddSubtask();
                }
                if (e.key === "Escape") {
                  // Only leaves this field, not the task
                  e.stopPropagation();
                  setAddingSubtask(false);
                  setNewSubtaskTitle("");
                }
              }}
              onBlur={() => {
                setAddingSubtask(false);
                void handleAddSubtask();
              }}
              placeholder="What is the step?"
              className="mt-0.5 h-8 w-full rounded-lg bg-well px-2 text-xs outline-none placeholder:text-ink-2 focus:ring-2 focus:ring-ring focus:ring-inset"
            />
          ) : (
            <button
              onClick={() => setAddingSubtask(true)}
              className="flex items-center gap-2 rounded-lg px-1 py-1 text-xs font-semibold text-blue-ink outline-none hover:bg-blue-soft focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="grid size-[18px] place-items-center">
                <Plus className="size-3.5" />
              </span>
              Add a step
            </button>
          )}
        </div>

        {/* Due date and time, reminder */}
        <div className="flex flex-wrap items-center gap-x-1 rounded-xl bg-well px-1 py-0.5">
          <DatePicker
            value={task.due_date}
            onChange={(date) => void updateTask(task.id, { due_date: date })}
            size="xs"
            placeholder="Due date"
            className="h-7 border-0 text-xs font-medium"
          />
          <input
            type="time"
            aria-label="Due time"
            value={dueTime}
            onChange={(e) => {
              setDueTime(e.target.value);
              void updateTask(task.id, { due_time: e.target.value || null });
            }}
            className={cn(
              "h-7 rounded-md bg-transparent px-1 text-xs outline-none focus:ring-2 focus:ring-ring dark:[color-scheme:dark]",
              dueTime ? "font-medium" : "text-muted-foreground",
            )}
          />
          {reminder && (
            <span
              title="Reminder. Change it in Tasks."
              className={cn(CAPTION, "ml-auto flex h-7 items-center gap-1.5 px-1.5 text-ink-2")}
            >
              <Bell aria-label="Reminder" className="size-3" />
              {reminderText(reminder.remind_at, task)}
            </span>
          )}
        </div>

        {/* Notes */}
        <div className="group/notes relative">
          <div
            onFocus={() => setNotesFocused(true)}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) setNotesFocused(false);
            }}
            className={cn("overflow-y-auto", notesExpanded ? "max-h-[400px]" : "max-h-[120px]")}
          >
            <MiniBlockNote initialContent={shownNotes} onChange={handleNotesChange} />
          </div>
          <Button
            size="icon-xs"
            variant="ghost"
            className="absolute top-0 right-0 bg-card opacity-0 group-focus-within/notes:opacity-100 group-hover/notes:opacity-100"
            onClick={() => setNotesExpanded((v) => !v)}
            title={notesExpanded ? "Show less of the notes" : "Show more of the notes"}
            aria-label={notesExpanded ? "Show less of the notes" : "Show more of the notes"}
          >
            {notesExpanded ? <Minimize2 /> : <Maximize2 />}
          </Button>
        </div>
        {notes.status === "error" && (
          <p role="alert" className="space-x-2 px-1 text-xs text-danger-ink">
            {notes.error instanceof NotesConflictError ? (
              <>
                <span>The notes were changed in another window.</span>
                <button className="font-semibold underline" onClick={handleUseOtherNotes}>
                  Reload
                </button>
                <button
                  className="font-semibold underline"
                  onClick={() =>
                    keepMyNotes(task.id).catch((err) => toastError("Couldn't save the notes", err))
                  }
                >
                  Keep mine
                </button>
              </>
            ) : (
              <>
                <span>Couldn't save the notes.</span>
                <button className="font-semibold underline" onClick={() => void notes.retry()}>
                  Retry
                </button>
              </>
            )}
          </p>
        )}
      </div>
    </motion.div>
  );
}

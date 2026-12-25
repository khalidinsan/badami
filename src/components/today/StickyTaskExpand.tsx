import { useState, useRef, useCallback, useEffect } from "react";
import { ExternalLink, Plus, Maximize2, Minimize2 } from "lucide-react";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { DatePicker } from "@/components/ui/date-picker";
import { MiniBlockNote } from "@/components/editor/MiniBlockNote";
import { TaskCheckbox } from "@/components/tasks/TaskCheckbox";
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
import type { TaskRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";

interface StickyTaskExpandProps {
  task: TaskRow;
  onOpenInMain: (id: string) => void;
}

// Typed notes that are not stored yet, to show again after closing and reopening a task
const unsavedNotes = new Map<string, string>();

/** Mount with the task id as `key`. */
export function StickyTaskExpand({ task, onOpenInMain }: StickyTaskExpandProps) {
  const updateTask = usePlanningStore((s) => s.updateTask);
  const saveNotes = usePlanningStore((s) => s.saveNotes);
  const setStatus = usePlanningStore((s) => s.setStatus);
  const [dueTime, setDueTime] = useState(task.due_time ?? "");
  const [subtasks, setSubtasks] = useState<TaskRow[]>([]);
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
  const loadSubtasks = useCallback(async () => {
    const request = ++subtaskRequest.current;
    try {
      const loaded = await taskQueries.getSubtasks(task.id);
      if (request !== subtaskRequest.current) return;
      setSubtasks(loaded);
      setSubtasksFailed(false);
    } catch (err) {
      if (request !== subtaskRequest.current) return;
      console.error("Couldn't load subtasks", err);
      setSubtasksFailed(true);
    }
  }, [task.id]);
  useEffect(() => void loadSubtasks(), [loadSubtasks]);
  useDataChanged(["tasks"], () => void loadSubtasks());

  const handleSubtaskStatus = async (id: string, status: TaskStatus) => {
    subtaskRequest.current++;
    setSubtasks((prev) => prev.map((s) => (s.id === id ? { ...s, status } : s)));
    if (!(await setStatus(id, status))) void loadSubtasks();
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
      toastError("Couldn't add the subtask", err);
    }
  };

  const doneCount = subtasks.filter((s) => s.status === "done").length;

  // Detect if content has multiple blocks (auto-expand if lengthy)
  const hasContent = !!task.content && task.content !== "[]" && task.content !== '[{"type":"paragraph","content":[]}]';

  return (
    <motion.div
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={{ duration: 0.15, ease: "easeOut" }}
      className="overflow-hidden"
    >
      <div className="space-y-2 px-7 pb-2 pt-0.5">
        {/* Notes — BlockNote editor */}
        <div className="relative">
          <div
            onFocus={() => setNotesFocused(true)}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) setNotesFocused(false);
            }}
            className={cn(
              "overflow-hidden rounded-md bg-black/5 transition-all dark:bg-white/5",
              notesExpanded ? "max-h-[400px] overflow-y-auto" : hasContent ? "max-h-[120px]" : "max-h-[60px]",
            )}
          >
            <MiniBlockNote
              initialContent={shownNotes}
              onChange={handleNotesChange}
            />
          </div>
          <button
            type="button"
            onClick={() => setNotesExpanded((v) => !v)}
            className={cn(
              "absolute right-1 top-1 flex h-4 w-4 items-center justify-center rounded",
              "text-muted-foreground/40 transition-colors hover:bg-black/10 hover:text-muted-foreground",
              "dark:hover:bg-white/10",
            )}
            title={notesExpanded ? "Collapse notes" : "Expand notes"}
            aria-label={notesExpanded ? "Collapse notes" : "Expand notes"}
          >
            {notesExpanded ? (
              <Minimize2 className="h-2.5 w-2.5" />
            ) : (
              <Maximize2 className="h-2.5 w-2.5" />
            )}
          </button>
        </div>
        {notes.status === "error" && (
          <p role="alert" className="space-x-2 text-[10px] text-destructive">
            {notes.error instanceof NotesConflictError ? (
              <>
                <span>Notes were changed in another window.</span>
                <button className="font-medium underline" onClick={handleUseOtherNotes}>
                  Reload
                </button>
                <button
                  className="font-medium underline"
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
                <button className="font-medium underline" onClick={() => void notes.retry()}>
                  Retry
                </button>
              </>
            )}
          </p>
        )}

        {/* Subtasks */}
        <div>
          <div className="flex items-center gap-1.5 pb-1">
            <span className="text-[10px] font-medium text-muted-foreground">
              Subtasks
              {subtasks.length > 0 && (
                <span className="ml-1 text-muted-foreground/60">
                  ({doneCount}/{subtasks.length})
                </span>
              )}
            </span>
            {!addingSubtask && (
              <button
                onClick={() => setAddingSubtask(true)}
                aria-label="Add subtask"
                className="flex h-4 w-4 items-center justify-center rounded text-muted-foreground/40 transition-colors hover:bg-black/10 hover:text-muted-foreground dark:hover:bg-white/10"
              >
                <Plus className="h-2.5 w-2.5" />
              </button>
            )}
          </div>
          {subtasksFailed && (
            <p role="alert" className="pb-1 text-[10px] text-destructive">
              Couldn't load subtasks.{" "}
              <button className="font-medium underline" onClick={() => void loadSubtasks()}>
                Retry
              </button>
            </p>
          )}
          <div className="space-y-0.5">
            {subtasks.map((sub) => (
              <div key={sub.id} className="flex items-center gap-1.5 rounded px-0.5 py-0.5 hover:bg-black/5 dark:hover:bg-white/5">
                <TaskCheckbox
                  status={sub.status as TaskStatus}
                  onChange={(status) => void handleSubtaskStatus(sub.id, status)}
                  label={sub.title}
                />
                <span
                  className={cn(
                    "text-[11px]",
                    (sub.status === "done" || sub.status === "cancelled") && "text-muted-foreground line-through",
                  )}
                >
                  {sub.title}
                </span>
              </div>
            ))}
            {addingSubtask && (
              <input
                // eslint-disable-next-line jsx-a11y/no-autofocus
                autoFocus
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
                placeholder="Subtask title..."
                className="w-full rounded bg-black/5 px-1.5 py-0.5 text-[11px] outline-none placeholder:text-muted-foreground/40 dark:bg-white/5"
              />
            )}
          </div>
        </div>

        {/* Due date + time */}
        <div className="flex items-center gap-2">
          <DatePicker
            value={task.due_date}
            onChange={(date) => void updateTask(task.id, { due_date: date })}
            size="xs"
            placeholder="Due date"
          />
          <input
            type="time"
            aria-label="Due time"
            value={dueTime}
            onChange={(e) => {
              setDueTime(e.target.value);
              void updateTask(task.id, { due_time: e.target.value || null });
            }}
            className="h-6 rounded-md border-none bg-black/5 px-1.5 text-[10px] outline-none dark:bg-white/5"
          />
          <button
            onClick={() => onOpenInMain(task.id)}
            className="ml-auto flex items-center gap-1 text-[10px] text-muted-foreground/50 transition-colors hover:text-muted-foreground"
          >
            Open in Tasks
            <ExternalLink className="h-2.5 w-2.5" />
          </button>
        </div>
      </div>
    </motion.div>
  );
}

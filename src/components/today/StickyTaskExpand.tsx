import { useState, useRef, useCallback, useEffect } from "react";
import { ExternalLink, Maximize2, Minimize2, Play, Plus, Target } from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { isDoneStatus } from "@/components/planning/TaskDone";
import { Button } from "@/components/ui/button";
import { Collapse, EASE_LEAVE, EASE_OUT, ListRow } from "@/components/ui/motion";
import { Tip } from "@/components/ui/tooltip";
import { MiniBlockNote } from "@/components/editor/MiniBlockNote";
import { ReminderValue } from "@/components/tasks/ReminderPicker";
import { TaskCheckbox } from "@/components/tasks/TaskCheckbox";
import { TaskContextMenu } from "@/components/tasks/TaskMenu";
import { DueValue, PriorityValue, ProjectValue } from "@/components/tasks/TaskValues";
import * as reminderQueries from "@/db/queries/reminders";
import * as taskQueries from "@/db/queries/tasks";
import { cancelAutosave, useAutosave } from "@/lib/autosave";
import { emitDataChanged, useDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import { keepMyNotes, NotesConflictError, savedNotes, taskAutosaveKey } from "@/lib/taskActions";
import { useStepRequest } from "@/lib/taskChanges";
import { usePlanningStore } from "@/stores/planningStore";
import type { ReminderRow, TaskRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";
import { Problem } from "./parts";

export interface StickyTaskActions {
  focused: boolean;
  onOpenInMain: (id: string) => void;
  onFocus: (id: string) => void;
}

interface StickyTaskExpandProps {
  task: TaskRow;
  actions: StickyTaskActions;
}

// Typed notes that are not stored yet, to show again after closing and reopening a task
const unsavedNotes = new Map<string, string>();

/** Mount with the task id as `key`. */
export function StickyTaskExpand({ task, actions }: StickyTaskExpandProps) {
  const updateTask = usePlanningStore((s) => s.updateTask);
  const saveNotes = usePlanningStore((s) => s.saveNotes);
  const setStatus = usePlanningStore((s) => s.setStatus);
  const [subtasks, setSubtasks] = useState<TaskRow[]>([]);
  const [reminders, setReminders] = useState<ReminderRow[]>([]);
  const [subtasksFailed, setSubtasksFailed] = useState(false);
  const [addingSubtask, setAddingSubtask] = useState(false);
  const [newSubtaskTitle, setNewSubtaskTitle] = useState("");
  const [notesExpanded, setNotesExpanded] = useState(false);

  // A menu asked for a new step before the task was open
  const stepRequested = useStepRequest((s) => s.taskId === task.id);
  useEffect(() => {
    if (!stepRequested) return;
    useStepRequest.setState({ taskId: null });
    setAddingSubtask(true);
  }, [stepRequested]);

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

  const values = {
    task,
    look: "chip" as const,
    onChange: (patch: Parameters<typeof updateTask>[1]) => void updateTask(task.id, patch),
  };

  return (
    <motion.div
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0, transition: { duration: 0.16, ease: EASE_LEAVE } }}
      transition={{ duration: 0.26, ease: EASE_OUT }}
      className="overflow-hidden"
    >
      <div className="space-y-2 px-1.5 pt-1 pb-2.5">
        {/* What is set. Every value opens its picker. */}
        <div className="flex flex-wrap items-center gap-1.5">
          <DueValue {...values} />
          <ReminderValue task={task} reminders={reminders} look="chip" />
          <PriorityValue {...values} />
          <ProjectValue {...values} />
          <span className="ml-auto flex gap-1">
            <Tip
              label={actions.focused ? "Stop focusing on this task" : "Focus on this task"}
              keys="F"
            >
              <Button
                size="icon-xs"
                variant="neutral"
                className={cn("size-7", actions.focused && "bg-blue-soft text-blue-ink")}
                aria-pressed={actions.focused}
                aria-label={actions.focused ? "Stop focusing on this task" : "Focus on this task"}
                onClick={() => actions.onFocus(task.id)}
              >
                {actions.focused ? <Target className="size-3.5" /> : <Play className="size-3.5" />}
              </Button>
            </Tip>
            <Tip label="Open in Tasks">
              <Button
                size="icon-xs"
                variant="neutral"
                className="size-7"
                aria-label="Open in Tasks"
                onClick={() => actions.onOpenInMain(task.id)}
              >
                <ExternalLink className="size-3.5" />
              </Button>
            </Tip>
          </span>
        </div>

        {/* Steps */}
        <div>
          <Collapse open={subtasksFailed}>
            <div className="pb-1">
              <Problem
                text="Couldn't load the steps."
                actions={[{ label: "Try again", run: () => void loadDetails() }]}
              />
            </div>
          </Collapse>
          <AnimatePresence initial={false}>
            {subtasks.map((sub, index) => (
              <ListRow key={sub.id}>
                <TaskContextMenu
                  task={sub}
                  keys="none"
                  opensTimer={false}
                  position={`Step ${index + 1} of ${subtasks.length}`}
                >
                  <div className="flex items-start gap-2 rounded-lg px-1 py-1 hover:bg-well">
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
                </TaskContextMenu>
              </ListRow>
            ))}
          </AnimatePresence>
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
              className="mt-0.5 h-8 w-full rounded-lg border border-input bg-card px-2 text-xs outline-none placeholder:text-muted-foreground focus:border-ring focus:ring-1 focus:ring-ring"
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

        {/* Notes */}
        <div className="group/notes relative">
          <div
            onFocus={() => setNotesFocused(true)}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) setNotesFocused(false);
            }}
            className={cn(
              "overflow-y-auto rounded-xl bg-well py-1.5",
              notesExpanded ? "max-h-[400px]" : "max-h-[120px]",
            )}
          >
            <MiniBlockNote initialContent={shownNotes} onChange={handleNotesChange} />
          </div>
          <Tip label={notesExpanded ? "Show less of the notes" : "Show more of the notes"}>
            <Button
              size="icon-xs"
              variant="ghost"
              className="absolute top-1 right-1 bg-card opacity-0 group-focus-within/notes:opacity-100 group-hover/notes:opacity-100"
              onClick={() => setNotesExpanded((v) => !v)}
              aria-label={notesExpanded ? "Show less of the notes" : "Show more of the notes"}
            >
              {notesExpanded ? <Minimize2 /> : <Maximize2 />}
            </Button>
          </Tip>
        </div>
        <Collapse open={notes.status === "error"}>
          {notes.error instanceof NotesConflictError ? (
            <Problem
              tone="warning"
              text="The notes were changed in another window."
              actions={[
                { label: "Use the other", run: handleUseOtherNotes },
                {
                  label: "Keep mine",
                  run: () =>
                    void keepMyNotes(task.id).catch((err) =>
                      toastError("Couldn't save the notes", err),
                    ),
                },
              ]}
            />
          ) : (
            <Problem
              text="Couldn't save the notes."
              actions={[{ label: "Try again", run: () => void notes.retry() }]}
            />
          )}
        </Collapse>
      </div>
    </motion.div>
  );
}

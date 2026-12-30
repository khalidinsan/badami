import { useState, useRef, useCallback, useEffect, useId } from "react";
import { createPortal } from "react-dom";
import { LayoutGroup, motion } from "framer-motion";
import { AlertCircle, Clock, ListChecks, Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ProgressBar } from "@/components/ui/progress";
import { formatDuration } from "@/lib/duration";
import { cn } from "@/lib/utils";
import { useTaskStore } from "@/stores/taskStore";
import type { LabelRow, ProjectRow, TaskRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";
import { TaskCheckbox } from "./TaskCheckbox";
import { dayLabel, dueInfo, isClosed, shownPriority, STATUSES } from "./taskDisplay";

interface TaskBoardProps {
  tasks: TaskRow[];
  projects: ProjectRow[];
  selectedTaskId: string | null;
  /** Finished tasks that are about to leave the board */
  leavingIds?: Set<string>;
  onSelectTask: (id: string) => void;
  onMoveTask: (id: string, status: TaskStatus) => void;
  /** Start a new task. New tasks are always "To do". */
  onAddTask: () => void;
}

const PANEL = { type: "spring", stiffness: 420, damping: 34 } as const;
/** More cards than this jump to their new place instead of sliding */
const MAX_SLIDING = 100;

export function TaskBoard({
  tasks,
  projects,
  selectedTaskId,
  leavingIds,
  onSelectTask,
  onMoveTask,
  onAddTask,
}: TaskBoardProps) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [ghostPos, setGhostPos] = useState<{ x: number; y: number } | null>(null);
  const [ghostTitle, setGhostTitle] = useState("");
  const [hoverCol, setHoverCol] = useState<TaskStatus | null>(null);
  const taskLabels = useTaskStore((s) => s.taskLabels);
  const subtaskProgress = useTaskStore((s) => s.subtaskProgress);
  const loadTaskMeta = useTaskStore((s) => s.loadTaskMeta);
  const groupId = useId();

  useEffect(() => loadTaskMeta(tasks.map((t) => t.id)), [tasks, loadTaskMeta]);

  // A completed task gets a new card in another column. This tells it what it was before.
  const previousStatus = useRef(new Map<string, string>());
  useEffect(() => {
    previousStatus.current = new Map(tasks.map((t) => [t.id, t.status]));
  }, [tasks]);

  // Refs so closure callbacks always read current values
  const hoverColRef = useRef<TaskStatus | null>(null);
  const columnElsRef = useRef<Map<string, HTMLElement>>(new Map());

  const startPointerDrag = useCallback(
    (e: React.PointerEvent, task: TaskRow) => {
      // Only left/primary pointer
      if (e.button !== 0 && e.pointerType === "mouse") return;

      const startX = e.clientX;
      const startY = e.clientY;
      let dragging = false;

      const updateHoverCol = (clientX: number, clientY: number) => {
        let found: TaskStatus | null = null;
        columnElsRef.current.forEach((el, key) => {
          const rect = el.getBoundingClientRect();
          if (
            clientX >= rect.left &&
            clientX <= rect.right &&
            clientY >= rect.top &&
            clientY <= rect.bottom
          ) {
            found = key as TaskStatus;
          }
        });
        hoverColRef.current = found;
        setHoverCol(found);
      };

      const handleMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;

        if (!dragging && Math.sqrt(dx * dx + dy * dy) > 6) {
          dragging = true;
          setDraggingId(task.id);
          setGhostTitle(task.title);
          document.body.style.cursor = "grabbing";
          document.body.style.webkitUserSelect = "none";
        }

        if (dragging) {
          setGhostPos({ x: ev.clientX, y: ev.clientY });
          updateHoverCol(ev.clientX, ev.clientY);
        }
      };

      const handleUp = (ev: PointerEvent) => {
        document.removeEventListener("pointermove", handleMove);
        document.removeEventListener("pointerup", handleUp);
        document.removeEventListener("pointercancel", handleUp);
        document.body.style.cursor = "";
        document.body.style.webkitUserSelect = "";

        if (ev.type === "pointerup") {
          const col = hoverColRef.current;
          if (!dragging) onSelectTask(task.id);
          else if (col && col !== task.status) onMoveTask(task.id, col);
        }

        hoverColRef.current = null;
        setDraggingId(null);
        setGhostPos(null);
        setHoverCol(null);
      };

      document.addEventListener("pointermove", handleMove);
      document.addEventListener("pointerup", handleUp);
      document.addEventListener("pointercancel", handleUp);
    },
    [onMoveTask, onSelectTask],
  );

  const slides = tasks.length <= MAX_SLIDING;

  return (
    <LayoutGroup id={groupId}>
      <div className="-mx-2 -mt-2 flex gap-4 overflow-x-auto px-2 pt-2 pb-8">
        {STATUSES.map((col) => {
          const columnTasks = tasks.filter((t) => t.status === col.value);
          const isOver = hoverCol === col.value && draggingId !== null;

          return (
            <section
              key={col.value}
              aria-label={`${col.label}, ${columnTasks.length}`}
              ref={(el) => {
                if (el) columnElsRef.current.set(col.value, el);
                else columnElsRef.current.delete(col.value);
              }}
              className="relative flex min-w-50 flex-1 flex-col"
            >
              {isOver && (
                <div className="pointer-events-none absolute -inset-1.5 rounded-3xl bg-blue-soft/70 ring-2 ring-primary/40" />
              )}

              {/* Column header */}
              <div className="relative flex h-10 items-center gap-2 px-2">
                <span className={cn("size-2 rounded-full", col.dot)} />
                <h2 className="text-sm font-semibold">{col.label}</h2>
                <span className="text-[13px] tabular-nums text-muted-foreground">{columnTasks.length}</span>
                {col.value === "todo" && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="ml-auto"
                    aria-label="New task"
                    title="New task"
                    onClick={onAddTask}
                  >
                    <Plus />
                  </Button>
                )}
              </div>

              {/* Cards */}
              <div className="relative min-h-16 flex-1 space-y-2.5">
                {columnTasks.map((task) => {
                  const before = previousStatus.current.get(task.id);
                  return (
                    <motion.div
                      key={task.id}
                      layout={slides ? "position" : false}
                      layoutId={slides ? task.id : undefined}
                      layoutDependency={tasks}
                      initial={false}
                      animate={{ opacity: leavingIds?.has(task.id) ? 0 : 1 }}
                      transition={{ layout: PANEL, opacity: { duration: 0.2, delay: 0.5 } }}
                    >
                      <BoardCard
                        task={task}
                        projectName={projects.find((p) => p.id === task.project_id)?.name}
                        labels={taskLabels.get(task.id)}
                        progress={subtaskProgress.get(task.id)}
                        selected={selectedTaskId === task.id}
                        dragging={draggingId === task.id}
                        justCompleted={task.status === "done" && before !== undefined && before !== "done"}
                        onPointerDown={(e) => startPointerDrag(e, task)}
                        onOpen={() => onSelectTask(task.id)}
                        onStatusChange={(status) => onMoveTask(task.id, status)}
                      />
                    </motion.div>
                  );
                })}

                {columnTasks.length === 0 && (
                  <div className="rounded-2xl border border-dashed border-input py-8 text-center text-xs text-muted-foreground">
                    {isOver ? "Drop here" : "No tasks"}
                  </div>
                )}
              </div>
            </section>
          );
        })}
      </div>

      {/* Drag ghost, in the body so it's above everything */}
      {ghostPos &&
        draggingId &&
        createPortal(
          <div
            style={{
              position: "fixed",
              left: ghostPos.x - 12,
              top: ghostPos.y - 12,
              width: 260,
              pointerEvents: "none",
              zIndex: 9999,
              transform: "rotate(2deg)",
            }}
            className="elev-pop rounded-2xl bg-card p-3.5"
          >
            <span className="block text-sm leading-snug font-medium">{ghostTitle}</span>
          </div>,
          document.body,
        )}
    </LayoutGroup>
  );
}

interface BoardCardProps {
  task: TaskRow;
  projectName?: string;
  labels?: LabelRow[];
  progress?: { done: number; total: number };
  selected: boolean;
  dragging: boolean;
  justCompleted: boolean;
  onPointerDown: (e: React.PointerEvent) => void;
  onOpen: () => void;
  onStatusChange: (status: TaskStatus) => void;
}

function BoardCard({
  task,
  projectName,
  labels = [],
  progress,
  selected,
  dragging,
  justCompleted,
  onPointerDown,
  onOpen,
  onStatusChange,
}: BoardCardProps) {
  const closed = isClosed(task);
  const priority = shownPriority(task);
  const due = dueInfo(task);

  return (
    <div
      onPointerDown={onPointerDown}
      className={cn(
        "surface-card cursor-grab p-3.5 select-none transition-[box-shadow,opacity] duration-150 hover:elev-raised",
        // An outline, because the shadow of the card takes the place of a ring
        selected && "outline-2 outline-primary/50",
        dragging && "opacity-40",
      )}
    >
      <div className="flex items-start gap-2.5">
        {/* Pressing the checkbox is not the start of a drag */}
        <span className="mt-px flex" onPointerDown={(e) => e.stopPropagation()}>
          <TaskCheckbox
            status={task.status as TaskStatus}
            label={task.title}
            justCompleted={justCompleted}
            onChange={onStatusChange}
          />
        </span>
        <button
          type="button"
          // WebKit gives a button the focus on click only with this
          tabIndex={0}
          data-task-id={task.id}
          onKeyDown={(e) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            onOpen();
          }}
          // The pointer opens the card on release. Only screen readers click without one.
          onClick={(e) => {
            if (e.detail === 0) onOpen();
          }}
          className={cn(
            "min-w-0 flex-1 cursor-[inherit] rounded-md text-left text-sm leading-snug font-medium break-words outline-none focus-visible:ring-2 focus-visible:ring-ring",
            closed && "font-normal text-muted-foreground line-through",
          )}
        >
          {task.title}
        </button>
      </div>

      {progress && (
        <ProgressBar
          value={progress.done / progress.total}
          label={`Steps of ${task.title}`}
          className="mt-3 h-1"
        />
      )}

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 empty:hidden">
        {projectName && (
          <Badge className="block max-w-full truncate">{projectName}</Badge>
        )}
        {task.status === "done" && task.completed_at ? (
          <Badge variant="success" title="Finished">
            {dayLabel(task.completed_at)}
          </Badge>
        ) : (
          due && (
            <Badge
              variant={due.state === "overdue" ? "destructive" : due.state === "today" ? "warning" : "secondary"}
              title={due.state === "overdue" ? "Overdue" : "Due"}
            >
              {due.state === "overdue" && <AlertCircle aria-label="Overdue" />}
              {due.label}
            </Badge>
          )
        )}
        {priority && (
          <Badge variant="secondary" title="Priority">
            <priority.icon className={priority.color} />
            {priority.label}
          </Badge>
        )}
        {labels.map((label) => (
          <Badge key={label.id} variant="secondary">
            <span className="size-2 rounded-full" style={{ backgroundColor: label.color }} />
            {label.name}
          </Badge>
        ))}
        {!!task.estimated_min && (
          <span className="flex items-center gap-1 text-xs text-muted-foreground" title="Estimate">
            <Clock className="size-3" />
            {formatDuration(task.estimated_min)}
          </span>
        )}
        {progress && (
          <span className="ml-auto flex items-center gap-1 text-xs tabular-nums text-muted-foreground" title="Steps done">
            <ListChecks className="size-3.5" />
            {progress.done} of {progress.total}
          </span>
        )}
      </div>
    </div>
  );
}

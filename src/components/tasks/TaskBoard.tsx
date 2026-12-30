import { useState, useRef, useCallback, useEffect, useId } from "react";
import { createPortal } from "react-dom";
import { LayoutGroup, motion } from "framer-motion";
import { AlertCircle, Clock, Inbox, ListChecks, Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ProgressBar } from "@/components/ui/progress";
import { EASE_OUT, GLIDE } from "@/components/ui/motion";
import { Tip } from "@/components/ui/tooltip";
import { formatDuration } from "@/lib/duration";
import { cn } from "@/lib/utils";
import { useTaskStore } from "@/stores/taskStore";
import type { LabelRow, ProjectRow, TaskRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";
import { TaskCheckbox } from "./TaskCheckbox";
import { TaskContextMenu, TaskMenuButton, type TaskMenuOptions } from "./TaskMenu";
import { dayLabel, dueInfo, isClosed, shownPriority, STATUSES } from "./taskDisplay";

interface TaskBoardProps {
  tasks: TaskRow[];
  projects: ProjectRow[];
  selectedTaskId: string | null;
  /** Finished tasks that are about to leave the board */
  leavingIds?: Set<string>;
  /** Which shortcuts work on the cards of this page */
  menuKeys: TaskMenuOptions["keys"];
  onSelectTask: (id: string) => void;
  /** Open the task with a field for a new step */
  onAddStep: (id: string) => void;
  onMoveTask: (id: string, status: TaskStatus) => void;
  /** Start a new task. New tasks are always "To do". */
  onAddTask: () => void;
}

/** More cards than this jump to their new place instead of sliding */
const MAX_SLIDING = 100;

export function TaskBoard({
  tasks,
  projects,
  selectedTaskId,
  leavingIds,
  menuKeys,
  onSelectTask,
  onAddStep,
  onMoveTask,
  onAddTask,
}: TaskBoardProps) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  // The card that follows the pointer. After a drop it settles in `home`, and then goes.
  const [ghost, setGhost] = useState<{ x: number; y: number; width: number; home?: boolean } | null>(null);
  const draggingTask = tasks.find((t) => t.id === draggingId);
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
      // An open menu or dialog of the card is not the card
      if (!e.currentTarget.contains(e.target as Node)) return;

      const card = e.currentTarget.getBoundingClientRect();
      const grab = { x: e.clientX - card.left, y: e.clientY - card.top };
      const startX = e.clientX;
      const startY = e.clientY;
      let dragging = false;

      const updateHoverCol = (clientX: number, clientY: number) => {
        let found: TaskStatus | null = null;
        columnElsRef.current.forEach((el, key) => {
          const rect = el.getBoundingClientRect();
          if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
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
          document.body.style.cursor = "grabbing";
          document.body.style.webkitUserSelect = "none";
        }

        if (dragging) {
          setGhost({ x: ev.clientX - grab.x, y: ev.clientY - grab.y, width: card.width });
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

        const moved = dragging && ev.type === "pointerup" && hoverColRef.current && hoverColRef.current !== task.status;
        hoverColRef.current = null;
        setHoverCol(null);
        if (!dragging) return;
        if (moved) {
          // The card in the new column takes over
          setDraggingId(null);
          setGhost(null);
        } else setGhost({ x: card.left, y: card.top, width: card.width, home: true });
      };

      document.addEventListener("pointermove", handleMove);
      document.addEventListener("pointerup", handleUp);
      document.addEventListener("pointercancel", handleUp);
    },
    [onMoveTask, onSelectTask],
  );

  const slides = tasks.length <= MAX_SLIDING;

  const cardOf = (task: TaskRow) => ({
    task,
    projectName: projects.find((p) => p.id === task.project_id)?.name,
    labels: taskLabels.get(task.id),
    progress: subtaskProgress.get(task.id),
  });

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
                <div className="pointer-events-none absolute -inset-1.5 rounded-3xl bg-blue-soft/70 ring-[1.5px] ring-primary" />
              )}

              {/* Column header */}
              <div className="relative flex h-10 items-center gap-2 px-2">
                <span className={cn("size-2 rounded-full", col.dot)} />
                <h2 className="text-sm font-semibold">{col.label}</h2>
                <span className="text-[13px] tabular-nums text-muted-foreground">{columnTasks.length}</span>
                {col.value === "todo" && (
                  <Tip label="New task" keys={menuKeys === "tasks" ? "N" : undefined}>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="ml-auto"
                      aria-label="New task"
                      onClick={onAddTask}
                    >
                      <Plus />
                    </Button>
                  </Tip>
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
                      transition={{ layout: GLIDE, opacity: { duration: 0.2, delay: 0.5 } }}
                    >
                      <BoardCard
                        {...cardOf(task)}
                        menu={{
                          task,
                          keys: menuKeys,
                          onOpen: () => onSelectTask(task.id),
                          onAddStep: () => onAddStep(task.id),
                        }}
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

                {/* The place opens before the card is let go */}
                {isOver && draggingTask?.status !== col.value ? (
                  <div className="motion-step grid h-20 place-items-center rounded-2xl border-[1.5px] border-dashed border-primary text-xs font-semibold text-blue-ink">
                    Drop here
                  </div>
                ) : (
                  columnTasks.length === 0 && (
                    <div className="flex flex-col items-center gap-2 rounded-2xl bg-card/50 py-8 text-xs text-muted-foreground">
                      <Inbox className="size-4" />
                      No tasks here
                    </div>
                  )
                )}
              </div>
            </section>
          );
        })}
      </div>

      {/* Drag ghost, in the body so it's above everything */}
      {ghost &&
        draggingTask &&
        createPortal(
          <motion.div
            className="pointer-events-none fixed top-0 left-0 z-[9999]"
            style={{ width: ghost.width }}
            initial={{ x: ghost.x, y: ghost.y, rotate: 0, scale: 1 }}
            animate={{ x: ghost.x, y: ghost.y, rotate: ghost.home ? 0 : 1.5, scale: ghost.home ? 1 : 1.02 }}
            transition={{
              duration: ghost.home ? 0.26 : 0,
              ease: EASE_OUT,
              rotate: { duration: 0.2 },
              scale: { duration: 0.2 },
            }}
            onAnimationComplete={() => {
              if (!ghost.home) return;
              setDraggingId(null);
              setGhost(null);
            }}
          >
            <BoardCard {...cardOf(draggingTask)} lifted />
          </motion.div>,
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
  selected?: boolean;
  dragging?: boolean;
  /** Follows the pointer. A picture of the card, nothing in it works. */
  lifted?: boolean;
  justCompleted?: boolean;
  menu?: TaskMenuOptions;
  onPointerDown?: (e: React.PointerEvent) => void;
  onOpen?: () => void;
  onStatusChange?: (status: TaskStatus) => void;
}

const NOTHING = () => {};

function BoardCard({
  task,
  projectName,
  labels = [],
  progress,
  selected,
  dragging,
  lifted,
  justCompleted,
  menu,
  onPointerDown,
  onOpen = NOTHING,
  onStatusChange = NOTHING,
}: BoardCardProps) {
  const closed = isClosed(task);
  const priority = shownPriority(task);
  const due = dueInfo(task);

  const card = (
    <div
      inert={lifted}
      onPointerDown={onPointerDown}
      className={cn(
        "group surface-card cursor-grab p-3.5 select-none transition-[box-shadow,opacity] duration-150 hover:elev-raised",
        // An outline, because the shadow of the card takes the place of a ring
        selected && "outline-2 outline-primary/50",
        dragging && "opacity-40",
        lifted && "elev-pop",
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
        {menu && (
          <TaskMenuButton
            {...menu}
            className="-mt-0.5 -mr-1.5 opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
          />
        )}
      </div>

      {progress && (
        <ProgressBar value={progress.done / progress.total} label={`Steps of ${task.title}`} className="mt-3 h-1" />
      )}

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 empty:hidden">
        {projectName && <Badge className="block max-w-full truncate">{projectName}</Badge>}
        {task.status === "done" && task.completed_at ? (
          <Badge variant="success">
            <span className="sr-only">Finished </span>
            {dayLabel(task.completed_at)}
          </Badge>
        ) : (
          due && (
            <Badge variant={due.state === "overdue" ? "destructive" : due.state === "today" ? "warning" : "secondary"}>
              {due.state === "overdue" && <AlertCircle aria-label="Overdue" />}
              {due.label}
            </Badge>
          )
        )}
        {priority && (
          <Badge variant="secondary">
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
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <Clock className="size-3" aria-label="Estimate" />
            {formatDuration(task.estimated_min)}
          </span>
        )}
        {progress && (
          <span className="ml-auto flex items-center gap-1 text-xs tabular-nums text-muted-foreground">
            <ListChecks className="size-3.5" aria-label="Steps done" />
            {progress.done} of {progress.total}
          </span>
        )}
      </div>
    </div>
  );
  return menu ? <TaskContextMenu {...menu}>{card}</TaskContextMenu> : card;
}

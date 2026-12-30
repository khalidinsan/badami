import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { TaskCheckbox } from "@/components/tasks/TaskCheckbox";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CalendarX, GripVertical, LinkIcon, Plus } from "lucide-react";
import { Art } from "@/components/ui/art";
import { Tip } from "@/components/ui/tooltip";
import { TaskContextMenu, TaskMenuButton, type TaskMenuOptions } from "@/components/tasks/TaskMenu";
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
  arrayMove,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { formatDuration } from "@/lib/duration";
import { requestStep } from "@/lib/taskChanges";
import { cn } from "@/lib/utils";
import type { TaskRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";
import { isDoneStatus, SETTLE, TaskTick, TaskTitle } from "./TaskDone";

interface ItemActions {
  onSetStatus: (taskId: string, status: TaskStatus) => void;
  /** Take a task off this day */
  onRemove: (taskId: string) => void;
  onOpen: (taskId: string) => void;
}

interface DailyTaskListProps extends ItemActions {
  tasks: TaskRow[];
  projectNames: Map<string, string>;
  onDropTask: (taskId: string) => void;
  onReorder: (tasks: TaskRow[]) => void;
}

// ── Per-item sortable wrapper ──────────────────────────────────────────────
function SortableDailyItem({
  task,
  projectName,
  onSetStatus,
  onRemove,
  onOpen,
}: ItemActions & { task: TaskRow; projectName?: string }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: task.id,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const isDone = isDoneStatus(task.status);
  const menu: TaskMenuOptions = {
    task,
    keys: "row",
    onOpen: () => onOpen(task.id),
    onAddStep: () => {
      requestStep(task.id);
      onOpen(task.id);
    },
    extra: { label: "Remove from this day", icon: CalendarX, onSelect: () => onRemove(task.id) },
  };

  return (
    <div ref={setNodeRef} style={style} className={cn("relative", isDragging && "z-50")}>
      <motion.div
        layout="position"
        initial={{ opacity: 0, y: -4 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, x: 12, transition: { duration: 0.12 } }}
        transition={SETTLE}
      >
        <TaskContextMenu {...menu}>
          <div
            className={cn(
              "group flex min-h-11 items-center gap-2.5 rounded-xl px-2 py-1.5 transition-colors hover:bg-well",
              isDragging && "elev-pop bg-card ring-1 ring-primary",
            )}
          >
            {/* Drag handle */}
            <button
              {...attributes}
              {...listeners}
              className="shrink-0 cursor-grab text-muted-foreground/50 transition-colors group-hover:text-muted-foreground active:cursor-grabbing"
              tabIndex={-1}
              aria-label="Drag to reorder"
            >
              <GripVertical className="size-3.5" />
            </button>

            <TaskTick done={isDone}>
              <TaskCheckbox
                status={task.status as TaskStatus}
                onChange={(status) => onSetStatus(task.id, status)}
                label={task.title}
              />
            </TaskTick>

            <button
              type="button"
              className="min-w-0 flex-1 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => onOpen(task.id)}
            >
              <TaskTitle done={isDone}>{task.title || "Untitled"}</TaskTitle>
            </button>

            {task.project_id && (
              <LinkIcon
                aria-label={projectName ? `In ${projectName}` : "In a project"}
                className={cn("size-3 shrink-0 text-muted-foreground", projectName && "@md:hidden")}
              />
            )}
            {projectName && (
              <Badge variant="secondary" className="hidden max-w-40 shrink @md:inline-flex">
                <span className="truncate">{projectName}</span>
              </Badge>
            )}
            {!!task.estimated_min && (
              <span className="hidden shrink-0 text-xs text-muted-foreground tabular-nums @md:inline">
                {formatDuration(task.estimated_min)}
              </span>
            )}
            {task.due_time && (
              <span className="shrink-0 text-xs font-medium text-ink-2 tabular-nums">
                {task.due_time}
              </span>
            )}

            <span className="flex shrink-0 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 has-aria-expanded:opacity-100">
              <Tip label="Remove from this day">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Remove from this day"
                  onClick={() => onRemove(task.id)}
                >
                  <CalendarX className="size-3.5" />
                </Button>
              </Tip>
              <TaskMenuButton {...menu} />
            </span>
          </div>
        </TaskContextMenu>
      </motion.div>
    </div>
  );
}

// ── Main component ─────────────────────────────────────────────────────────
export function DailyTaskList({
  tasks,
  projectNames,
  onSetStatus,
  onRemove,
  onOpen,
  onDropTask,
  onReorder,
}: DailyTaskListProps) {
  const [isDragOver, setIsDragOver] = useState(false);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const oldIndex = tasks.findIndex((t) => t.id === active.id);
    const newIndex = tasks.findIndex((t) => t.id === over.id);
    if (oldIndex === -1 || newIndex === -1) return;
    onReorder(arrayMove(tasks, oldIndex, newIndex));
  };

  // HTML5 drag handlers — used for TaskPool → list drops (within-app drag)
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    setIsDragOver(true);
  };
  const handleDragLeave = (e: React.DragEvent) => {
    // Moving on to a row inside the list is not leaving it.
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setIsDragOver(false);
  };
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    const taskId = e.dataTransfer.getData("text/plain");
    if (taskId) onDropTask(taskId);
  };

  return (
    <div
      className={cn(
        "@container flex flex-1 flex-col gap-0.5 rounded-xl transition-colors",
        isDragOver && "bg-blue-soft/40",
      )}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={tasks.map((t) => t.id)} strategy={verticalListSortingStrategy}>
          <AnimatePresence initial={false}>
            {tasks.map((task) => (
              <SortableDailyItem
                key={task.id}
                task={task}
                projectName={task.project_id ? projectNames.get(task.project_id) : undefined}
                onSetStatus={onSetStatus}
                onRemove={onRemove}
                onOpen={onOpen}
              />
            ))}
          </AnimatePresence>
        </SortableContext>
      </DndContext>

      <div
        className={cn(
          "mt-1.5 flex items-center justify-center gap-2 rounded-xl border-[1.5px] border-dashed px-3 text-center text-[13px] transition-colors",
          tasks.length === 0 ? "min-h-48 flex-1 flex-col gap-1 py-5" : "min-h-14",
          isDragOver
            ? "border-primary bg-blue-soft/60 text-blue-ink"
            : "border-input text-muted-foreground",
        )}
      >
        {tasks.length === 0 ? (
          <>
            <Art name="calendar" className="size-20" />
            <span className="font-display text-[15px] font-semibold text-foreground">
              Nothing planned for this day
            </span>
            <span className="text-xs">
              {isDragOver ? "Drop to add it to this day" : "Drop a task here, or add one below."}
            </span>
          </>
        ) : (
          <span className="inline-flex items-center gap-2">
            <Plus className="size-4" />
            {isDragOver ? "Drop to add it to this day" : "Drop a task here"}
          </span>
        )}
      </div>
    </div>
  );
}

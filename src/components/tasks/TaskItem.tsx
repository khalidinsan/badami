import { AlertCircle, ChevronRight, Clock, ListChecks, Repeat, Star } from "lucide-react";
import { TaskCheckbox } from "@/components/tasks/TaskCheckbox";
import { TaskTitle } from "@/components/tasks/TaskTitle";
import { Tip } from "@/components/ui/tooltip";
import { dueInfo, isClosed, shownPriority } from "@/components/tasks/taskDisplay";
import { formatDuration } from "@/lib/duration";
import { cn } from "@/lib/utils";
import type { TaskRow, LabelRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";

interface TaskItemProps {
  task: TaskRow;
  labels?: LabelRow[];
  depth?: number;
  hasChildren?: boolean;
  expanded?: boolean;
  selected?: boolean;
  subtaskProgress?: { done: number; total: number };
  onToggle: (id: string) => void;
  onToggleStar?: (id: string) => void;
  onClick: (id: string) => void;
  /** Cmd-, Ctrl- or Shift-click */
  onToggleSelect?: (id: string) => void;
  /** Picked for bulk actions */
  picked?: boolean;
  onExpand?: (id: string) => void;
}

/** One row of the task list. The `group` around it decides when the quiet controls show. */
export function TaskItem({
  task,
  labels = [],
  depth = 0,
  hasChildren = false,
  expanded = false,
  selected = false,
  subtaskProgress,
  onToggle,
  onToggleStar,
  onClick,
  onToggleSelect,
  picked = false,
  onExpand,
}: TaskItemProps) {
  const closed = isClosed(task);
  const priority = shownPriority(task);
  const due = dueInfo(task);

  return (
    <div
      className={cn(
        "@container flex min-h-10 items-center gap-2.5 rounded-xl px-2 py-1.5 transition-colors group-hover:bg-well",
        selected && "bg-well",
        picked && "bg-blue-soft group-hover:bg-blue-soft",
        depth > 0 && "ml-6",
      )}
    >
      {/* Expand toggle for parents */}
      <button
        className={cn(
          "flex size-5 shrink-0 items-center justify-center rounded-md",
          hasChildren ? "text-muted-foreground hover:bg-track hover:text-foreground" : "invisible",
        )}
        aria-label={expanded ? "Hide steps" : "Show steps"}
        aria-expanded={expanded}
        onClick={(e) => {
          e.stopPropagation();
          onExpand?.(task.id);
        }}
      >
        <ChevronRight className={cn("size-3.5 transition-transform", expanded && "rotate-90")} />
      </button>

      {/* Three states: to do, doing, done */}
      <TaskCheckbox
        status={task.status as TaskStatus}
        label={task.title}
        onChange={() => onToggle(task.id)}
      />

      {/* Content: clickable area */}
      <button
        data-task-id={task.id}
        className="flex min-w-0 flex-1 items-center gap-2 self-stretch rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        onClick={(e) => {
          if (onToggleSelect && (e.metaKey || e.ctrlKey || e.shiftKey)) onToggleSelect(task.id);
          else onClick(task.id);
        }}
      >
        <TaskTitle closed={closed} className="text-sm">
          {task.title}
        </TaskTitle>

        {hasChildren && subtaskProgress && (
          <span className="hidden shrink-0 items-center gap-1 text-xs tabular-nums text-muted-foreground @md:flex">
            <ListChecks className="size-3.5" aria-label="Steps done" />
            {subtaskProgress.done} of {subtaskProgress.total}
          </span>
        )}

        {labels.length > 0 && (
          <Tip label={labels.map((l) => l.name).join(", ")}>
            <span className="hidden shrink-0 gap-1 @xs:flex">
              {labels.map((label) => (
                <span
                  key={label.id}
                  role="img"
                  aria-label={label.name}
                  className="inline-block size-2 rounded-full"
                  style={{ backgroundColor: label.color }}
                />
              ))}
            </span>
          </Tip>
        )}
      </button>

      {/* Right side info */}
      <div className="flex shrink-0 items-center gap-2.5 text-xs text-muted-foreground">
        {onToggleStar && (
          <Tip label={task.is_starred ? "Unstar" : "Star"}>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleStar(task.id);
              }}
              className={cn(
                "size-6 items-center justify-center rounded-md transition-[color,opacity,transform] duration-150 hover:bg-track active:scale-90",
                task.is_starred
                  ? "flex text-almond"
                  : "hidden text-muted-foreground opacity-0 @md:flex group-hover:opacity-100 focus-visible:opacity-100",
              )}
              aria-label={task.is_starred ? "Unstar" : "Star"}
            >
              <Star
                key={task.is_starred}
                className={cn("size-3.5", task.is_starred && "motion-mark fill-current")}
              />
            </button>
          </Tip>
        )}

        {priority && (
          <Tip label={`Priority: ${priority.label}`}>
            <span className={cn("flex items-center gap-1 font-medium", priority.color)}>
              <priority.icon className="size-3.5" aria-hidden />
              {/* Only its icon is seen where there is little room */}
              <span className="@max-xl:sr-only">{priority.label}</span>
            </span>
          </Tip>
        )}

        {!!task.estimated_min && (
          <span className="hidden items-center gap-1 @lg:flex">
            <Clock className="size-3" aria-label="Estimate" />
            {formatDuration(task.estimated_min)}
          </span>
        )}

        {due && (
          <span
            className={cn(
              "flex items-center gap-1",
              due.state === "overdue" && "font-medium text-danger-ink",
              due.state === "today" && "font-medium text-warning-ink",
            )}
          >
            {due.state === "overdue" && <AlertCircle className="size-3" aria-label="Overdue" />}
            {due.label}
          </span>
        )}

        {task.recurrence_rule && <Repeat className="size-3" aria-label="Repeats" />}
      </div>
    </div>
  );
}

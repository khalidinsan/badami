import { ErrorState, LoadingState } from "@/components/ui/view-state";
import { cn } from "@/lib/utils";
import type { TaskRow } from "@/types/db";

interface TaskPoolProps {
  tasks: TaskRow[] | null;
  error: unknown;
  onRetry: () => void;
  onAddTask: (taskId: string) => void;
}

export function TaskPool({ tasks, error, onRetry, onAddTask }: TaskPoolProps) {
  if (!tasks) {
    return error ? (
      <ErrorState compact title="Couldn't load unscheduled tasks" error={error} onRetry={onRetry} />
    ) : (
      <LoadingState compact />
    );
  }

  if (tasks.length === 0) {
    return (
      <div className="py-6 text-center text-xs text-muted-foreground/50">
        All tasks are scheduled or completed
      </div>
    );
  }

  return (
    <div className="max-h-64 space-y-0.5 overflow-y-auto">
      {tasks.map((task) => (
        <div
          key={task.id}
          role="button"
          tabIndex={0}
          title="Add to this day"
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData("text/plain", task.id);
            e.dataTransfer.effectAllowed = "copy";
          }}
          onClick={() => onAddTask(task.id)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            onAddTask(task.id);
          }}
          className={cn(
            "flex w-full cursor-grab items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors",
            "hover:bg-accent/50",
          )}
        >
          <span className="h-4 w-4 shrink-0 rounded-full border-[1.5px] border-muted-foreground/30" />
          <span className="truncate text-sm">{task.title || "Untitled"}</span>
        </div>
      ))}
    </div>
  );
}

import dayjs from "dayjs";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/view-state";
import { useToday } from "@/hooks/useToday";
import { formatDate } from "@/lib/dateUtils";
import { cn } from "@/lib/utils";
import { usePlanningStore } from "@/stores/planningStore";
import { DailyTaskList } from "./DailyTaskList";
import { ImportProjectMenu } from "./ImportProjectMenu";
import { RowsSkeleton } from "./RowsSkeleton";
import { isDoneStatus } from "./TaskDone";

interface DayPlanProps {
  projectNames: Map<string, string>;
  /** Text of the new task. Kept by the page, so it survives closing the panel. */
  note: string;
  onNoteChange: (update: string | ((text: string) => string)) => void;
  onOpenTask: (taskId: string) => void;
  /** Only when the day is a panel beside another view */
  onClose?: () => void;
  className?: string;
}

/** The tasks of the selected day. */
export function DayPlan({
  projectNames,
  note,
  onNoteChange,
  onOpenTask,
  onClose,
  className,
}: DayPlanProps) {
  const date = usePlanningStore((s) => s.selectedDate);
  const tasks = usePlanningStore((s) => s.tasks);
  const error = usePlanningStore((s) => s.errors.tasks);
  const { load, setStatus, scheduleTask, reorderTasks, createNote } = usePlanningStore.getState();
  const isToday = useToday() === date;

  const handleAdd = async () => {
    const text = note.trim();
    if (!text) return;
    // Cleared first, so a second Enter doesn't add it twice.
    onNoteChange("");
    if (!(await createNote(date, text))) onNoteChange((current) => current || text);
  };

  const done = tasks?.filter((t) => isDoneStatus(t.status)).length ?? 0;

  return (
    <section aria-label="Day plan" className={cn("surface-card flex flex-col p-4", className)}>
      <div className="flex items-center gap-2 pb-3 pl-1">
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-display text-[17px] font-semibold">
            {isToday ? "Today" : dayjs(date).format("dddd D")}
          </h2>
          <p className="truncate text-xs text-muted-foreground">
            {formatDate(date)}
            {onClose && !!tasks?.length && `, ${done}/${tasks.length} completed`}
          </p>
        </div>
        <ImportProjectMenu date={date} />
        {onClose && (
          <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose}>
            <X />
          </Button>
        )}
      </div>

      {tasks ? (
        <DailyTaskList
          key={date}
          tasks={tasks}
          projectNames={projectNames}
          onSetStatus={(id, status) => void setStatus(id, status)}
          onRemove={(id) => void scheduleTask(id, null)}
          onOpen={onOpenTask}
          onDropTask={(id) => void scheduleTask(id, date)}
          onReorder={(reordered) => void reorderTasks(reordered)}
        />
      ) : error ? (
        <ErrorState
          compact
          title="Couldn't load this day"
          error={error}
          onRetry={() => void load("tasks")}
        />
      ) : (
        <RowsSkeleton rows={4} label="Loading this day" />
      )}

      <div className="mt-3 flex h-10 items-center gap-2 rounded-full bg-well pr-1.5 pl-3.5 transition-shadow focus-within:ring-2 focus-within:ring-ring">
        <Plus className="size-4 shrink-0 text-muted-foreground" />
        <input
          value={note}
          onChange={(e) => onNoteChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void handleAdd();
          }}
          aria-label="Add a task to this day"
          placeholder="Add a task"
          className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
        {note.trim() && (
          <Button size="sm" className="h-7" onClick={() => void handleAdd()}>
            Add
          </Button>
        )}
      </div>
    </section>
  );
}

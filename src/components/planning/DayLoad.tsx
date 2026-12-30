import { ProgressRing } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDuration } from "@/lib/duration";
import { cn } from "@/lib/utils";
import type { TaskRow } from "@/types/db";
import { isDoneStatus } from "./TaskDone";

const minutesOf = (tasks: TaskRow[]) => tasks.reduce((sum, t) => sum + (t.estimated_min ?? 0), 0);

/** How far the day is, from its tasks and the estimates they have. */
export function DayLoad({
  tasks,
  failed,
  className,
}: {
  tasks: TaskRow[] | null;
  /** It has no numbers to show. The page says why. */
  failed: boolean;
  className?: string;
}) {
  const card = cn("surface-card flex min-h-28 items-center gap-5 p-4", className);
  if (!tasks && failed) {
    return (
      <section aria-label="Day load" className={card}>
        <div className="size-20 shrink-0 rounded-full border-[7px] border-track" />
        <p className="text-[13px] text-muted-foreground">
          The numbers of this day come back when it has loaded.
        </p>
      </section>
    );
  }
  if (!tasks) {
    return (
      <section
        role="status"
        aria-label="Loading this day"
        className={cn(card, "view-state-delayed")}
      >
        <div className="size-20 shrink-0 rounded-full border-[7px] border-track" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-4 w-full" />
        </div>
      </section>
    );
  }

  const done = tasks.filter((t) => isDoneStatus(t.status));
  const left = tasks.length - done.length;
  const planned = minutesOf(tasks);
  const plannedDone = minutesOf(done);
  const unknown = tasks.filter((t) => !t.estimated_min).length;

  const title =
    tasks.length === 0
      ? "Nothing planned"
      : left === 0
        ? "All done"
        : `${done.length} of ${tasks.length} done`;

  return (
    <section aria-label="Day load" className={card}>
      <ProgressRing
        value={tasks.length === 0 ? 0 : done.length / tasks.length}
        label="Tasks done on this day"
        className="size-20"
      >
        <span className="font-display text-[13px] font-semibold text-foreground tabular-nums">
          {done.length} of {tasks.length}
        </span>
      </ProgressRing>
      <div className="min-w-0 flex-1 space-y-0.5">
        <h2 className="font-display text-[17px] font-semibold">{title}</h2>
        <p className="text-[13px] text-ink-2">
          {tasks.length === 0
            ? "Drag a task into the day, or add one."
            : planned === 0
              ? left === 0
                ? "Every task of this day is finished."
                : `${left} ${left === 1 ? "task" : "tasks"} left. Add estimates to see the hours.`
              : `${formatDuration(planned)} estimated${plannedDone > 0 ? `, ${formatDuration(plannedDone)} of it done` : ""}.`}
          {planned > 0 &&
            unknown > 0 &&
            ` ${unknown} ${unknown === 1 ? "task has" : "tasks have"} no estimate.`}
        </p>
      </div>
    </section>
  );
}

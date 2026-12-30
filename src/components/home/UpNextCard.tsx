import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { CalendarDays, Check, Pause, Play } from "lucide-react";
import { Art } from "@/components/ui/art";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/view-state";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDuration } from "@/lib/duration";
import { openTarget } from "@/lib/openTarget";
import { usePomodoroStore } from "@/stores/pomodoroStore";
import type { TaskRow } from "@/types/db";
import { dueText } from "./dueText";
import type { HomeTasks } from "./useHomeTasks";

const CARD = "elev-card relative min-h-[232px] overflow-hidden rounded-3xl bg-card";

/** The one thing to do now, or that nothing is left. */
export function UpNextCard({ tasks }: { tasks: HomeTasks }) {
  const { loaded, error, reload, next, closed } = tasks;

  if (!loaded) {
    return (
      <section aria-label="Up next" className={CARD}>
        {error !== null ? (
          <ErrorState title="Couldn't load today's tasks" error={error} onRetry={() => void reload()} />
        ) : (
          <div role="status" aria-label="Loading today's tasks" className="view-state-delayed space-y-4 p-7">
            <Skeleton className="h-4 w-16" />
            <Skeleton className="h-8 w-3/5" />
            <Skeleton className="h-5 w-2/5" />
            <div className="flex gap-2.5 pt-4">
              <Skeleton className="h-9 w-32 rounded-full" />
              <Skeleton className="h-9 w-32 rounded-full" />
            </div>
          </div>
        )}
      </section>
    );
  }

  return (
    <section aria-label="Up next" className={CARD}>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={next?.id ?? "nothing"}
          initial={{ opacity: 0, x: 16 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: -16 }}
          transition={{ duration: 0.16, ease: "easeOut" }}
          className="flex min-h-[232px] items-center gap-6 px-7 py-6"
        >
          {next ? <NextTask task={next} tasks={tasks} /> : <NothingLeft hasDone={closed.length > 0} />}
        </motion.div>
      </AnimatePresence>
    </section>
  );
}

function NextTask({ task, tasks: { projects, today, setDone } }: { task: TaskRow; tasks: HomeTasks }) {
  const project = task.project_id ? projects.get(task.project_id) : undefined;
  const isLate = !!task.due_date && task.due_date < today;
  const when = dueText(task, today);
  const about = [
    isLate ? `Was due ${when === "Yesterday" ? "yesterday" : when}` : `Due today${when && ` at ${when}`}`,
    task.estimated_min && `about ${formatDuration(task.estimated_min)}`,
  ];

  return (
    <>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-semibold text-almond-ink">Up next</p>
        <h2 className="mt-1.5 line-clamp-3 font-display text-[26px] leading-8 font-bold break-words">
          <button
            type="button"
            title="Open this task"
            onClick={() => openTarget(`/tasks?selected=${encodeURIComponent(task.id)}`)}
            className="text-left outline-none hover:text-blue-ink focus-visible:text-blue-ink"
          >
            {task.title || "Untitled"}
          </button>
        </h2>
        <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[13px] text-ink-2">
          {project && (
            <Badge>
              <span className="max-w-48 truncate">{project}</span>
            </Badge>
          )}
          <span>{about.filter(Boolean).join(", ")}</span>
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-2.5">
          <FocusButton taskId={task.id} />
          <Button variant="secondary" onClick={() => void setDone(task, true)}>
            <Check />
            Mark done
          </Button>
        </div>
      </div>
      <Art name="focus" className="hidden size-44 @xl:block" />
    </>
  );
}

function FocusButton({ taskId }: { taskId: string }) {
  const isFocused = usePomodoroStore(
    (s) => s.linkedTaskId === taskId && (s.pausedFrom ?? s.status) === "working",
  );
  const isPaused = usePomodoroStore((s) => s.status === "paused");
  const [starting, setStarting] = useState(false);
  const { focusTask, pause, resume } = usePomodoroStore.getState();

  if (isFocused) {
    return (
      <Button onClick={isPaused ? resume : pause}>
        {isPaused ? <Play /> : <Pause />}
        {isPaused ? "Continue focus" : "Pause focus"}
      </Button>
    );
  }
  return (
    <Button
      loading={starting}
      onClick={() => {
        setStarting(true);
        void focusTask(taskId).finally(() => setStarting(false));
      }}
    >
      <Play />
      {starting ? "Starting focus" : "Start focus"}
    </Button>
  );
}

function NothingLeft({ hasDone }: { hasDone: boolean }) {
  return (
    <>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-semibold text-almond-ink">Up next</p>
        <h2 className="mt-1.5 font-display text-[26px] leading-8 font-bold">
          {hasDone ? "All done for today" : "Nothing planned for today"}
        </h2>
        <p className="mt-2 max-w-sm text-sm text-ink-2">
          {hasDone
            ? "Everything due today is finished. Take a break, or plan what comes next."
            : "Add a task below, or pick a few from your list for today."}
        </p>
        <div className="mt-5 flex flex-wrap items-center gap-2.5">
          <Button onClick={() => openTarget("/planning")}>
            <CalendarDays />
            {hasDone ? "Plan what's next" : "Plan my day"}
          </Button>
          <Button variant="secondary" onClick={() => openTarget("/tasks")}>
            See all tasks
          </Button>
        </div>
      </div>
      <motion.div
        initial={{ scale: 0.8 }}
        animate={{ scale: 1 }}
        transition={{ type: "spring", stiffness: 480, damping: 18 }}
        className="hidden @xl:block"
      >
        <Art name={hasDone ? "alldone" : "calendar"} className="size-44" />
      </motion.div>
    </>
  );
}

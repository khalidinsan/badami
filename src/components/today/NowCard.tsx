import { useState } from "react";
import dayjs from "dayjs";
import { motion } from "framer-motion";
import { Check, CircleCheck, Ellipsis, Pause, Play, SkipForward, Square } from "lucide-react";
import { isDoneStatus, SETTLE, TaskTick } from "@/components/planning/TaskDone";
import { TaskCheckbox } from "@/components/tasks/TaskCheckbox";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tip } from "@/components/ui/tooltip";
import { TaskContextMenu, type TaskMenuOptions } from "@/components/tasks/TaskMenu";
import { ProgressRing } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { usePomodoroStore } from "@/stores/pomodoroStore";
import type { ProjectRow, TaskRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";
import { CAPTION, ProjectDot } from "./parts";

function formatTime(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${(seconds % 60).toString().padStart(2, "0")}`;
}

interface NowCardProps {
  /** The task in focus, or the next one while no timer runs */
  task: TaskRow | null;
  project?: ProjectRow;
  /** What comes after the break */
  nextTitle?: string;
  isLate: boolean;
  /** Fills the left column of a wide window */
  wide: boolean;
  /** Little room: a smaller ring and fewer words */
  small: boolean;
  selected: boolean;
  menu?: TaskMenuOptions;
  onOpen: (id: string) => void;
  onSetStatus: (id: string, status: TaskStatus) => void;
}

/** What to do now: the running timer, or the next task with a button to start. */
export function NowCard({
  task,
  project,
  nextTitle,
  isLate,
  wide,
  small,
  selected,
  menu,
  onOpen,
  onSetStatus,
}: NowCardProps) {
  const status = usePomodoroStore((s) => s.status);
  const pausedFrom = usePomodoroStore((s) => s.pausedFrom);
  const completedToday = usePomodoroStore((s) => s.todaySessions.filter((t) => t.completed).length);
  const { focusTask, pause, resume, reset, skip } = usePomodoroStore.getState();
  const [starting, setStarting] = useState(false);

  const isIdle = status === "idle";
  const isPaused = status === "paused";
  const isBreak = (pausedFrom ?? status) === "break";
  const isTaskDone = !!task && isDoneStatus(task.status);
  const canMarkDone = !!task && !isBreak && !isTaskDone;

  const label = isIdle
    ? "Up next"
    : isBreak
      ? isPaused
        ? "Break paused"
        : "On a break"
      : isPaused
        ? "Paused"
        : "Focusing";
  const labelColor = isBreak ? "text-almond-ink" : isPaused ? "text-ink-2" : "text-blue-ink";
  const title = isBreak ? "Stand up, look far away" : task ? task.title || "Untitled" : "Focus session";

  const session = `session ${completedToday + 1} today`;
  const due = isLate ? `was due ${dayjs(task?.due_date).format("MMM D")}` : task?.due_time?.slice(0, 5);
  const about = isBreak
    ? nextTitle && `Next: ${nextTitle}`
    : [project?.name, isIdle ? due : !small && session].filter(Boolean).join(", ");

  const playLabel = isIdle ? "Start focus" : isPaused ? "Resume" : "Pause";
  const handlePlay = () => {
    if (isPaused) resume();
    else if (!isIdle) pause();
    else if (task) {
      setStarting(true);
      void focusTask(task.id).finally(() => setStarting(false));
    }
  };
  const PlayIcon = isIdle || isPaused ? Play : Pause;
  const skipLabel = isBreak ? "End break" : "Skip to break";
  const lost = "This session won't count";
  const stopHint = isBreak ? "The timer goes back to the start" : lost;

  const text = (
    <>
      {!wide && (
        <p role="status" className={cn(CAPTION, "font-semibold", labelColor)}>
          {label}
        </p>
      )}
      {task && !isBreak ? (
        <button
          type="button"
          onClick={() => onOpen(task.id)}
          className={cn(
            "max-w-full text-left text-[0.8rem] leading-snug font-semibold break-words outline-none hover:text-blue-ink focus-visible:text-blue-ink",
            wide ? "line-clamp-2 text-center" : small ? "line-clamp-3" : "line-clamp-2",
            isTaskDone && "text-muted-foreground line-through",
          )}
        >
          {title}
        </button>
      ) : (
        <p className="line-clamp-2 text-[0.8rem] leading-snug font-semibold">{title}</p>
      )}
      {about && (
        <p
          className={cn(
            CAPTION,
            "flex max-w-full items-center gap-1.5 first-letter:uppercase",
            isIdle && isLate ? "text-danger-ink" : "text-ink-2",
          )}
        >
          {project && isIdle && <ProjectDot color={project.color} />}
          <span className="truncate first-letter:uppercase">{about}</span>
        </p>
      )}
    </>
  );

  const card = (
    <motion.section
      aria-label={label}
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={SETTLE}
      className={cn(
        "surface-card shrink-0",
        wide
          ? "flex min-h-0 flex-col items-center justify-center-safe gap-3 overflow-y-auto p-3 text-center"
          : cn("flex items-center p-2.5", small ? "gap-2" : "gap-3"),
        selected && "outline-2 -outline-offset-2 outline-primary/60",
      )}
    >
      {isIdle && task && !wide ? (
        <TaskTick done={isTaskDone}>
          <TaskCheckbox
            status={task.status as TaskStatus}
            onChange={(next) => onSetStatus(task.id, next)}
            label={title}
            className="ml-1"
          />
        </TaskTick>
      ) : (
        <TimerRing
          label={isBreak ? "Break time used" : "Focus time used"}
          caption={wide ? <span className={labelColor}>{label}</span> : undefined}
          className={cn(
            isBreak ? "text-almond" : "text-primary",
            isPaused && "[&_svg]:opacity-50",
            wide
              ? "aspect-square h-auto max-h-[min(34vh,28vw,220px)] min-h-20 w-auto flex-1 [container-type:size]"
              : small
                ? "size-12"
                : "size-14",
          )}
        />
      )}

      <div className={cn("min-w-0", wide ? "flex w-full flex-col items-center gap-0.5" : "flex-1")}>{text}</div>

      {wide ? (
        <div className="flex max-w-full flex-wrap items-center justify-center gap-0.5">
          <Button className="text-xs" loading={starting} onClick={handlePlay}>
            <PlayIcon className="fill-current" />
            {starting ? "Starting" : playLabel}
          </Button>
          {/* Together on the next line when they do not fit */}
          <div className="flex gap-0.5">
            {!isIdle && (
              <>
                <Tip label={isBreak ? skipLabel : `${skipLabel}. ${lost}`}>
                  <Button size="icon-sm" variant="ghost" className="size-7" aria-label={skipLabel} onClick={skip}>
                    <SkipForward />
                  </Button>
                </Tip>
                <Tip label={`Stop. ${stopHint}`}>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    className="size-7 hover:bg-danger-soft hover:text-danger-ink"
                    aria-label="Stop"
                    onClick={reset}
                  >
                    <Square />
                  </Button>
                </Tip>
              </>
            )}
            {canMarkDone && (
              <Tip label="Mark done">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  className="size-7"
                  aria-label="Mark done"
                  onClick={() => onSetStatus(task.id, "done")}
                >
                  <Check />
                </Button>
              </Tip>
            )}
          </div>
        </div>
      ) : (
        <div className="flex shrink-0 flex-col items-center gap-0.5">
          <Button
            size="icon"
            loading={starting}
            aria-label={starting ? "Starting focus" : playLabel}
            onClick={handlePlay}
          >
            <PlayIcon className="fill-current" />
          </Button>
          {!isIdle && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon-xs" variant="ghost" className="h-5 w-9" aria-label="Timer actions">
                  <Ellipsis className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-56"
                menu={{
                  groups: [
                    {
                      items: [
                        canMarkDone && {
                          label: "Mark done",
                          icon: CircleCheck,
                          onSelect: () => onSetStatus(task.id, "done"),
                        },
                        { label: skipLabel, icon: SkipForward, sub: isBreak ? undefined : lost, onSelect: skip },
                      ],
                    },
                  ],
                  danger: [{ label: "Stop", icon: Square, sub: stopHint, onSelect: reset }],
                }}
              />
            </DropdownMenu>
          )}
        </div>
      )}
    </motion.section>
  );
  return menu && !isBreak ? <TaskContextMenu {...menu}>{card}</TaskContextMenu> : card;
}

// Its own component, so only the ring renders every second
function TimerRing({
  label,
  caption,
  className,
}: {
  label: string;
  /** Under the time, in a large ring */
  caption?: React.ReactNode;
  className?: string;
}) {
  const secondsLeft = usePomodoroStore((s) => s.secondsLeft);
  const totalSeconds = usePomodoroStore((s) => s.totalSeconds);
  return (
    <ProgressRing
      value={totalSeconds > 0 ? (totalSeconds - secondsLeft) / totalSeconds : 0}
      label={label}
      strokeWidth={caption ? 7 : 8}
      className={className}
    >
      <span className="flex flex-col items-center text-foreground tabular-nums">
        {caption ? (
          <>
            <span className="font-display text-[length:21cqh] leading-tight font-bold">{formatTime(secondsLeft)}</span>
            <span role="status" className={cn(CAPTION, "font-semibold")}>
              {caption}
            </span>
          </>
        ) : (
          <span className="text-[length:clamp(11px,0.72rem,13px)] font-semibold">{formatTime(secondsLeft)}</span>
        )}
      </span>
    </ProgressRing>
  );
}

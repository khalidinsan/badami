import { useState } from "react";
import { Calendar, Clock, Inbox, Plus, Tag, X } from "lucide-react";
import { ProjectDot } from "@/components/projects/ProjectDot";
import { DatePanel, formatDay } from "@/components/ui/date-picker";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { TimePanel } from "@/components/ui/time-picker";
import { Tip } from "@/components/ui/tooltip";
import { useAllProjects } from "@/hooks/useTasks";
import { today } from "@/lib/dateUtils";
import { cn } from "@/lib/utils";
import { useTaskStore } from "@/stores/taskStore";
import type { TaskRow } from "@/types/db";
import { LabelsDialog } from "./LabelsDialog";
import { ValueButton, ValueMenu, ValuePopover, type ValueLook } from "./PropertyRow";
import { dueInfo, PRIORITIES } from "./taskDisplay";
import { DROPDOWN, LabelPanel, useLabelsOf } from "./TaskMenu";
import { Dot, priorityItems, projectGroups } from "./taskOptions";

// What is set on an open task. Each value opens its picker, in the drawer and in the Today window.

type Patch = Partial<Pick<TaskRow, "priority" | "project_id" | "due_date" | "due_time">>;
interface TaskValueProps {
  task: TaskRow;
  look?: ValueLook;
  onChange: (patch: Patch) => void;
}

export function ProjectValue({ task, look, onChange }: TaskValueProps) {
  const projects = useAllProjects();
  const project = projects.find((p) => p.id === task.project_id);
  return (
    <ValueMenu
      look={look}
      label={`Project: ${project?.name ?? "none"}`}
      isEmpty={!project}
      groups={() => projectGroups(projects, task.project_id, (p) => onChange({ project_id: p?.id ?? null }))}
    >
      {project ? (
        <ProjectDot color={project.color} className={look === "chip" ? "mx-0" : undefined} />
      ) : (
        look === "chip" && <Inbox />
      )}
      <span className="truncate">{project?.name ?? "No project"}</span>
      {project?.status === "archived" && <span className="text-xs font-normal text-muted-foreground">Archived</span>}
    </ValueMenu>
  );
}

export function PriorityValue({ task, look, onChange }: TaskValueProps) {
  const priority = PRIORITIES.find((p) => p.value === task.priority) ?? PRIORITIES[PRIORITIES.length - 1];
  const isNone = priority.value === "none";
  return (
    <ValueMenu
      look={look}
      label={`Priority: ${priority.label}`}
      isEmpty={isNone}
      groups={() => [{ items: priorityItems(task.priority, (value) => onChange({ priority: value })) }]}
    >
      <priority.icon className={priority.color} />
      {isNone && look === "chip" ? "Priority" : priority.label}
    </ValueMenu>
  );
}

const DAY = '[role="gridcell"] [tabindex="0"]';

/** Date and time beside each other. In a row an x takes both away. */
export function DueValue({ task, look = "row", onChange }: TaskValueProps) {
  const isChip = look === "chip";
  const state = dueInfo(task)?.state;
  const time = task.due_time?.slice(0, 5) ?? null;
  return (
    <div className={cn("flex min-w-0 items-center", isChip ? "gap-1.5" : "gap-0.5")}>
      <ValuePopover
        look={look}
        arrow={false}
        label={`Due date: ${task.due_date ? formatDay(task.due_date) : "none"}`}
        isEmpty={!task.due_date}
        className={cn(
          !isChip && "w-auto",
          state === "overdue" && "text-danger-ink",
          state === "today" && !isChip && "text-foreground",
        )}
        focus={DAY}
        height={window.innerWidth < 500 ? 420 : 300}
        picker={(close) => (
          <DatePanel
            value={task.due_date}
            onSelect={(date) => {
              onChange({ due_date: date });
              close();
            }}
          />
        )}
      >
        {isChip && <Calendar />}
        <span className="truncate">{task.due_date ? formatDay(task.due_date) : "No date"}</span>
      </ValuePopover>
      <ValuePopover
        look={look}
        arrow={false}
        label={`Due time: ${time ?? "none"}`}
        isEmpty={!time}
        className={isChip ? undefined : "w-auto tabular-nums"}
        height={430}
        picker={(close) => (
          <TimePanel
            value={time}
            clearable={!!time}
            // A time needs a day
            onChange={(due_time) => onChange({ due_time, ...(!task.due_date && due_time && { due_date: today() }) })}
            onDone={close}
          />
        )}
      >
        {isChip && <Clock />}
        {time ?? (isChip ? "Time" : "No time")}
      </ValuePopover>
      {!isChip && task.due_date && (
        <Tip label="Clear the due date">
          <button
            type="button"
            aria-label="Clear the due date"
            onClick={() => onChange({ due_date: null, due_time: null })}
            className="ml-auto grid size-7 shrink-0 place-items-center rounded-full text-ink-2 outline-none hover:bg-track hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="size-3.5" />
          </button>
        </Tip>
      )}
    </div>
  );
}

/** The labels that are set, and a plus. All of it opens the list, which can also create one. */
export function LabelsValue({ taskId, look = "row" }: { taskId: string; look?: ValueLook }) {
  const labels = useLabelsOf(taskId);
  const [managing, setManaging] = useState(false);
  const chip = "flex h-6 max-w-40 items-center gap-1.5 rounded-full bg-well px-2.5 text-xs group-hover/value:bg-card";
  return (
    <>
      <DropdownMenu onOpenChange={(open) => open && void useTaskStore.getState().loadLabels()}>
        <DropdownMenuTrigger asChild>
          <ValueButton
            look={look}
            arrow={false}
            aria-label={`Labels: ${labels.map((l) => l.name).join(", ") || "none"}`}
            className={look === "row" ? "flex-wrap gap-1.5 py-1" : "h-auto min-h-7 flex-wrap"}
          >
            {labels.map((label) => (
              <span key={label.id} className={look === "row" ? chip : "flex max-w-40 items-center gap-1.5"}>
                <Dot color={label.color} className="mx-0" />
                <span className="truncate">{label.name}</span>
              </span>
            ))}
            {look === "row" ? (
              <span className={cn(chip, "w-6 justify-center px-0 text-ink-2")}>
                <Plus className="size-3.5!" />
              </span>
            ) : (
              labels.length === 0 && (
                <>
                  <Tag /> Label
                </>
              )
            )}
          </ValueButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <LabelPanel taskId={taskId} parts={DROPDOWN} onManage={() => setManaging(true)} />
        </DropdownMenuContent>
      </DropdownMenu>
      {managing && <LabelsDialog onClose={() => setManaging(false)} />}
    </>
  );
}

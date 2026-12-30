import { AlertCircle, AlertTriangle, ArrowUp, Check, ExternalLink, Flag, Flame, Folder, Minus, Play, Target, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { TaskRow, ProjectRow } from "@/types/db";
import { ProjectDot } from "./parts";

const PRIORITIES = [
  { value: "urgent", icon: Flame, color: "text-danger-ink", label: "Urgent" },
  { value: "high", icon: ArrowUp, color: "text-warning-ink", label: "High" },
  { value: "medium", icon: AlertTriangle, color: "text-almond-ink", label: "Medium" },
  { value: "low", icon: AlertCircle, color: "text-blue-ink", label: "Low" },
  { value: "none", icon: Minus, color: "text-ink-2", label: "None" },
] as const;

export interface StickyTaskActionsProps {
  task: TaskRow;
  projects: ProjectRow[];
  focused: boolean;
  onPriorityChange: (id: string, priority: string) => void;
  onProjectChange: (id: string, projectId: string | null) => void;
  onOpenInMain: (id: string) => void;
  onDelete: (id: string) => void;
  onFocus: (id: string) => void;
}

/** The buttons at the top of an open task */
export function StickyTaskActions({
  task,
  projects,
  focused,
  onPriorityChange,
  onProjectChange,
  onOpenInMain,
  onDelete,
  onFocus,
}: StickyTaskActionsProps) {
  const priority = PRIORITIES.find((p) => p.value === task.priority) ?? PRIORITIES[4];
  const project = projects.find((p) => p.id === task.project_id);

  return (
    <div className="flex items-center gap-0.5">
      <Button
        size="icon-sm"
        variant="ghost"
        className={cn(focused && "bg-blue-soft text-blue-ink")}
        aria-pressed={focused}
        aria-label={focused ? "Stop focusing on this task" : "Focus on this task"}
        title={focused ? "Stop focusing on this task (F)" : "Focus on this task (F)"}
        onClick={() => onFocus(task.id)}
      >
        {focused ? <Target /> : <Play />}
      </Button>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="icon-sm"
            variant="ghost"
            className={priority.color}
            aria-label={`Priority: ${priority.label}`}
            title={`Priority: ${priority.label}`}
          >
            <Flag className={cn(priority.value !== "none" && "fill-current")} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" collisionPadding={8}>
          {PRIORITIES.map(({ value, icon: Icon, color, label }) => (
            <DropdownMenuItem key={value} className="text-xs" onSelect={() => onPriorityChange(task.id, value)}>
              <Icon className={color} />
              <span className="flex-1">{label}</span>
              {priority.value === value && <Check className="text-primary" aria-label="Chosen" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`Project: ${project?.name ?? "none"}`}
            title={project ? `Project: ${project.name}` : "Set a project"}
          >
            <Folder />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" collisionPadding={8} className="max-w-56">
          <DropdownMenuItem className="text-xs" onSelect={() => onProjectChange(task.id, null)}>
            <Minus className="size-2" />
            <span className="flex-1">No project</span>
            {!task.project_id && <Check className="text-primary" aria-label="Chosen" />}
          </DropdownMenuItem>
          {projects.map((p) => (
            <DropdownMenuItem key={p.id} className="text-xs" onSelect={() => onProjectChange(task.id, p.id)}>
              <ProjectDot color={p.color} />
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
              {task.project_id === p.id && <Check className="text-primary" aria-label="Chosen" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      <Button
        size="icon-sm"
        variant="ghost"
        className="ml-auto"
        aria-label="Open in Tasks"
        title="Open in Tasks"
        onClick={() => onOpenInMain(task.id)}
      >
        <ExternalLink />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        className="hover:bg-danger-soft hover:text-danger-ink"
        aria-label="Delete task"
        title="Delete task"
        onClick={() => onDelete(task.id)}
      >
        <Trash2 />
      </Button>
    </div>
  );
}

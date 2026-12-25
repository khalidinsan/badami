import { useState } from "react";
import { CheckSquare2, Trash2, FolderKanban, Flag, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { confirmAction } from "@/lib/confirm";
import type { ProjectRow } from "@/types/db";

interface BulkActionBarProps {
  count: number;
  projects: ProjectRow[];
  onComplete: () => Promise<unknown>;
  onDelete: () => Promise<unknown>;
  onSetPriority: (priority: string) => Promise<unknown>;
  onMoveToProject: (projectId: string | null) => Promise<unknown>;
  onCancel: () => void;
}

const PRIORITY_OPTIONS = [
  { value: "urgent", label: "Urgent" },
  { value: "high", label: "High" },
  { value: "medium", label: "Medium" },
  { value: "low", label: "Low" },
  { value: "none", label: "None" },
];

export function BulkActionBar({
  count,
  projects,
  onComplete,
  onDelete,
  onSetPriority,
  onMoveToProject,
  onCancel,
}: BulkActionBarProps) {
  const [busy, setBusy] = useState(false);

  if (count === 0) return null;

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    await action();
    setBusy(false);
  };

  const handleDelete = async () => {
    const what = count === 1 ? "this task" : `${count} tasks`;
    const confirmed = await confirmAction({
      title: `Delete ${what}?`,
      description: "The selected tasks and all their subtasks will be permanently deleted.",
      confirmLabel: count === 1 ? "Delete task" : `Delete ${count} tasks`,
      destructive: true,
    });
    if (confirmed) await run(onDelete);
  };

  return (
    <div className="fixed bottom-6 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-xl border border-border/60 bg-background/95 px-4 py-2.5 shadow-lg backdrop-blur-md">
      <span className="mr-1 text-xs font-medium text-muted-foreground">
        {count} selected
      </span>

      <Button size="sm" variant="outline" className="h-7 gap-1.5 text-xs" disabled={busy} onClick={() => run(onComplete)}>
        <CheckSquare2 className="h-3.5 w-3.5" />
        Complete
      </Button>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="outline" className="h-7 gap-1.5 text-xs" disabled={busy}>
            <FolderKanban className="h-3.5 w-3.5" />
            Move
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onClick={() => run(() => onMoveToProject(null))}>
            No project
          </DropdownMenuItem>
          {projects.map((p) => (
            <DropdownMenuItem key={p.id} onClick={() => run(() => onMoveToProject(p.id))}>
              {p.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="outline" className="h-7 gap-1.5 text-xs" disabled={busy}>
            <Flag className="h-3.5 w-3.5" />
            Priority
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          {PRIORITY_OPTIONS.map((opt) => (
            <DropdownMenuItem key={opt.value} onClick={() => run(() => onSetPriority(opt.value))}>
              {opt.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      <Button
        size="sm"
        variant="outline"
        className="h-7 gap-1.5 text-xs text-destructive hover:bg-destructive/10"
        disabled={busy}
        onClick={handleDelete}
      >
        <Trash2 className="h-3.5 w-3.5" />
        Delete
      </Button>

      <Button
        size="sm"
        variant="ghost"
        className="h-7 px-2 text-xs text-muted-foreground"
        aria-label="Clear selection"
        onClick={onCancel}
      >
        <X className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}

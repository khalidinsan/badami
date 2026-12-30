import { useCallback, useEffect, useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import * as planningQueries from "@/db/queries/planning";
import type { ScheduledTask } from "@/db/queries/planning";
import * as projectQueries from "@/db/queries/projects";
import { useDataChanged } from "@/lib/dataEvents";
import { formatDate } from "@/lib/dateUtils";
import { toastError } from "@/lib/errors";
import { usePlanningStore } from "@/stores/planningStore";
import type { ProjectRow } from "@/types/db";

interface ImportPreview {
  projectName: string;
  date: string;
  undated: ScheduledTask[];
  dated: ScheduledTask[];
}

const countTasks = (count: number) => `${count} ${count === 1 ? "task" : "tasks"}`;

/** Plan the open tasks of a project for a day, after showing how many that are. */
export function ImportProjectMenu({ date }: { date: string }) {
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [open, setOpen] = useState(false);
  const [moveDated, setMoveDated] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadProjects = useCallback(() => {
    projectQueries
      .getProjects("active")
      .then(setProjects)
      .catch((err) => toastError("Couldn't load projects", err));
  }, []);
  useEffect(loadProjects, [loadProjects]);
  useDataChanged(["projects"], loadProjects);

  const showPreview = async (project: ProjectRow) => {
    setBusy(true);
    try {
      const tasks = await planningQueries.getImportableTasks(project.id, date);
      setPreview({
        projectName: project.name,
        date,
        undated: tasks.filter((t) => !t.due_date),
        dated: tasks.filter((t) => t.due_date),
      });
      setMoveDated(false);
      setOpen(true);
    } catch (err) {
      toastError("Couldn't load the project's tasks", err, () => void showPreview(project));
    } finally {
      setBusy(false);
    }
  };

  const selected = preview
    ? moveDated
      ? [...preview.undated, ...preview.dated]
      : preview.undated
    : [];

  const handleImport = async () => {
    if (!preview || busy) return;
    setBusy(true);
    const imported = await usePlanningStore.getState().importTasks(selected, preview.date);
    setBusy(false);
    if (imported) setOpen(false);
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="secondary"
            size="sm"
            loading={busy && !open}
            aria-label="Import tasks from a project"
            title="Import tasks from a project"
          >
            <Download />
            {busy && !open ? "Loading tasks" : "Import"}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-80 max-w-64">
          <DropdownMenuLabel className="text-xs text-muted-foreground">
            Import from project
          </DropdownMenuLabel>
          {projects.length === 0 && <DropdownMenuItem disabled>No active projects</DropdownMenuItem>}
          {projects.map((p) => (
            <DropdownMenuItem key={p.id} onSelect={() => void showPreview(p)}>
              <span className="truncate">{p.name}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
        {preview && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Import from {preview.projectName}</DialogTitle>
              <DialogDescription>
                {preview.undated.length > 0
                  ? `${countTasks(preview.undated.length)} without a due date will be planned for ${formatDate(preview.date)}.`
                  : preview.dated.length > 0
                    ? "Every other open task in this project already has a due date."
                    : `There are no other open tasks to plan for ${formatDate(preview.date)}.`}
              </DialogDescription>
            </DialogHeader>
            {preview.dated.length > 0 && (
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={moveDated}
                  onCheckedChange={(checked) => setMoveDated(checked === true)}
                />
                Also move {countTasks(preview.dated.length)} planned for other days
              </label>
            )}
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button loading={busy} disabled={selected.length === 0} onClick={handleImport}>
                {busy
                  ? "Importing"
                  : selected.length > 0
                    ? `Import ${countTasks(selected.length)}`
                    : "Nothing to import"}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}

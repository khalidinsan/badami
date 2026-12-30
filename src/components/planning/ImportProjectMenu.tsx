import { useState } from "react";
import dayjs from "dayjs";
import { CircleCheck, Download, Folder, TriangleAlert } from "lucide-react";
import { ProjectPlate } from "@/components/projects/ProjectCard";
import { ProjectDot } from "@/components/projects/ProjectDot";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogFoot, DialogHead } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Collapse } from "@/components/ui/motion";
import * as planningQueries from "@/db/queries/planning";
import type { ScheduledTask } from "@/db/queries/planning";
import { useActiveProjects } from "@/hooks/useTasks";
import { errorText } from "@/lib/errors";
import { countTasks } from "@/lib/taskChanges";
import { cn } from "@/lib/utils";
import { usePlanningStore } from "@/stores/planningStore";
import type { ProjectRow } from "@/types/db";

interface ImportPreview {
  project: ProjectRow;
  date: string;
  undated: ScheduledTask[];
  dated: ScheduledTask[];
}

/** Plan the open tasks of a project for a day, after showing how many that are. */
export function ImportProjectMenu({ date }: { date: string }) {
  const projects = useActiveProjects();
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<{ project: ProjectRow; error: unknown } | null>(null);

  const showPreview = async (project: ProjectRow) => {
    setLoading(true);
    setFailed(null);
    try {
      const tasks = await planningQueries.getImportableTasks(project.id, date);
      setPreview({
        project,
        date,
        undated: tasks.filter((t) => !t.due_date),
        dated: tasks.filter((t) => t.due_date),
      });
    } catch (error) {
      console.error("Couldn't load the project's tasks", error);
      setFailed({ project, error });
      setOpen(true);
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <DropdownMenu
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) setFailed(null);
        }}
      >
        <DropdownMenuTrigger asChild>
          <Button
            variant="secondary"
            size="sm"
            loading={loading}
            aria-label="Import tasks from a project"
          >
            <Download />
            {loading ? "Loading tasks" : "Import"}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-60"
          menu={() => ({
            groups: [
              {
                items: [
                  failed && {
                    label: "Couldn't load the tasks",
                    icon: TriangleAlert,
                    danger: true,
                    sub: `${errorText(failed.error)} Press to try again.`,
                    onSelect: () => void showPreview(failed.project),
                  },
                ],
              },
              {
                label: "Import from project",
                items:
                  projects.length === 0
                    ? [{ label: "No active projects", icon: Folder, disabled: true }]
                    : projects.map((p) => ({
                        label: p.name,
                        icon: <ProjectDot color={p.color} />,
                        onSelect: () => void showPreview(p),
                      })),
              },
            ],
          })}
        />
      </DropdownMenu>
      {preview && <ImportDialog preview={preview} onClose={() => setPreview(null)} />}
    </>
  );
}

function ImportDialog({ preview, onClose }: { preview: ImportPreview; onClose: () => void }) {
  const { project, date, undated, dated } = preview;
  const [chosen, setChosen] = useState({
    undated: undated.length > 0,
    dated: undated.length === 0 && dated.length > 0,
  });
  const [busy, setBusy] = useState(false);
  const nothing = undated.length + dated.length === 0;
  const selected = [...(chosen.undated ? undated : []), ...(chosen.dated ? dated : [])];

  const handleImport = async () => {
    if (busy) return;
    setBusy(true);
    const imported = await usePlanningStore.getState().importTasks(selected, date);
    setBusy(false);
    if (imported) onClose();
  };

  const row = (key: "undated" | "dated", title: string, sub: string, count: number) =>
    count > 0 && (
      <label
        className={cn(
          "flex cursor-pointer items-center gap-3.5 rounded-2xl px-4 py-2.5 transition-colors",
          chosen[key] ? "bg-blue-soft" : "bg-well hover:bg-track",
        )}
      >
        <Checkbox
          checked={chosen[key]}
          disabled={busy}
          onCheckedChange={(checked) => setChosen((c) => ({ ...c, [key]: checked === true }))}
        />
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] leading-[18px] font-semibold">{title}</span>
          <span className="block text-xs leading-4 text-ink-2">{sub}</span>
        </span>
        <span className="text-[13px] font-semibold tabular-nums">{count}</span>
      </label>
    );

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent size="md">
        <DialogHead
          lead={<ProjectPlate icon={project.icon} color={project.color} />}
          title={`Import from ${project.name}`}
          description={`Into ${dayjs(date).format("dddd, MMMM D")}`}
        />
        <DialogBody>
          {nothing ? (
            <p className="flex items-center gap-2.5 rounded-2xl bg-well px-4 py-3 text-[13px] text-ink-2">
              <CircleCheck className="size-4 shrink-0 text-success-ink" />
              There are no other open tasks to plan for this day.
            </p>
          ) : (
            <div className="space-y-2">
              {row("undated", "Tasks without a date", "They get this day", undated.length)}
              {row("dated", "Tasks planned for other days", "They move to this day", dated.length)}
              {undated.length === 0 && (
                <p className="px-1 pt-1 text-xs text-ink-2">
                  Every other open task in this project already has a date.
                </p>
              )}
              <Collapse open={selected.length === 0}>
                <p role="status" className="px-1 pt-1 text-xs font-medium text-warning-ink">
                  Choose at least one.
                </p>
              </Collapse>
            </div>
          )}
        </DialogBody>
        <DialogFoot>
          {nothing ? (
            <Button onClick={onClose}>Close</Button>
          ) : (
            <>
              <Button variant="ghost" disabled={busy} onClick={onClose}>
                Cancel
              </Button>
              <Button
                loading={busy}
                disabled={selected.length === 0}
                onClick={() => void handleImport()}
              >
                {busy
                  ? "Importing"
                  : selected.length === 0
                    ? "Import tasks"
                    : `Import ${countTasks(selected.length)}`}
              </Button>
            </>
          )}
        </DialogFoot>
      </DialogContent>
    </Dialog>
  );
}

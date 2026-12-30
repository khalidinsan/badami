import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ProjectPlate } from "@/components/projects/ProjectCard";
import { Spinner } from "@/components/ui/spinner";
import { toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useApiStore } from "@/stores/apiStore";
import { useProjectStore } from "@/stores/projectStore";
import type { ProjectRow } from "@/types/db";

interface AssignProjectDialogProps {
  collectionId: string | null;
  onClose: () => void;
}

export function AssignProjectDialog({ collectionId, onClose }: AssignProjectDialogProps) {
  const collection = useApiStore((s) => s.collections.find((c) => c.id === collectionId));
  const updateCollection = useApiStore((s) => s.updateCollection);
  const projects = useProjectStore((s) => s.projects);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (collectionId) void useProjectStore.getState().loadProjects();
  }, [collectionId]);

  const assign = async (projectId: string | null) => {
    if (!collection) return;
    setSaving(true);
    try {
      if (projectId !== collection.project_id) {
        await updateCollection(collection.id, { project_id: projectId });
      }
      onClose();
    } catch (err) {
      toastError("Couldn't move the collection", err);
    } finally {
      setSaving(false);
    }
  };

  const option = (id: string | null, name: string, project?: ProjectRow) => (
    <button
      key={id}
      type="button"
      disabled={saving}
      onClick={() => void assign(id)}
      aria-current={collection?.project_id === id}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
        collection?.project_id === id ? "bg-blue-soft text-blue-ink" : "hover:bg-well",
      )}
    >
      {project ? (
        <ProjectPlate icon={project.icon} color={project.color} className="size-6 rounded-[8px]" />
      ) : (
        <span aria-hidden className="size-6 shrink-0 rounded-[8px] bg-track" />
      )}
      <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
      {collection?.project_id === id && <Check className="size-4 shrink-0" aria-hidden />}
    </button>
  );

  return (
    <Dialog open={!!collection} onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="sm:max-w-xs" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>Assign to project</DialogTitle>
        </DialogHeader>
        <div className="max-h-64 space-y-0.5 overflow-auto">
          {option(null, "No project")}
          {projects.map((p) => option(p.id, p.name, p))}
          {projects.length === 0 && (
            <p className="px-3 py-4 text-center text-[13px] text-muted-foreground">No projects yet</p>
          )}
        </div>
        {saving && (
          <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
            <Spinner className="size-3.5" />
            Moving the collection
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

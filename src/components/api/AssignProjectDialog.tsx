import { useEffect, useState } from "react";
import { FolderSymlink } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useApiStore } from "@/stores/apiStore";
import { useProjectStore } from "@/stores/projectStore";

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

  const option = (id: string | null, name: string, icon?: string | null) => (
    <button
      key={id}
      type="button"
      disabled={saving}
      onClick={() => void assign(id)}
      aria-current={collection?.project_id === id}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-3 py-2 text-xs transition-colors hover:bg-accent disabled:opacity-60",
        collection?.project_id === id ? "bg-[#007AFF]/10 text-[#007AFF]" : "text-muted-foreground",
      )}
    >
      {icon && <span>{icon}</span>}
      <span className="font-medium">{name}</span>
    </button>
  );

  return (
    <Dialog open={!!collection} onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="sm:max-w-xs" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-sm">
            <FolderSymlink className="h-4 w-4 text-[#007AFF]" />
            Assign to Project
          </DialogTitle>
        </DialogHeader>
        <div className="max-h-64 space-y-0.5 overflow-auto">
          {option(null, "No project (global)")}
          {projects.map((p) => option(p.id, p.name, p.icon))}
          {projects.length === 0 && (
            <p className="px-3 py-4 text-center text-xs text-muted-foreground">No projects yet</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

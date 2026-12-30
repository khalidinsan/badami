import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { getProjects } from "@/db/queries/projects";
import { errorText } from "@/lib/errors";
import { useCredentialStore } from "@/stores/credentialStore";
import type { CredentialRow, ProjectRow } from "@/types/db";
import { itemName } from "./itemFilter";
import { NO_PROJECT, ProjectSelect } from "./ProjectSelect";

export function MoveDialog({ credentials, onClose }: { credentials: CredentialRow[]; onClose: () => void }) {
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [projectId, setProjectId] = useState(credentials[0].project_id ?? NO_PROJECT);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    getProjects().then(setProjects, setError);
  }, []);

  const move = async () => {
    setBusy(true);
    const target = projectId === NO_PROJECT ? null : projectId;
    const name = projects.find((p) => p.id === target)?.name ?? "the project";
    await useCredentialStore.getState().moveToProject(credentials.map((c) => c.id), target, name);
    onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Move to a project</DialogTitle>
          <DialogDescription>
            {credentials.length === 1 ? itemName(credentials[0]) : `${credentials.length} items`}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="move-project" className="text-xs">
            Project
          </Label>
          <ProjectSelect id="move-project" projects={projects} value={projectId} onChange={setProjectId} />
          {error !== null && (
            <p role="alert" className="text-xs text-danger-ink">
              Couldn't load your projects: {errorText(error)}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void move()} loading={busy}>
            {busy ? "Moving" : "Move"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

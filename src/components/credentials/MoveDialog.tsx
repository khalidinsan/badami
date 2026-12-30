import { useEffect, useState } from "react";
import { Folder } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFoot, DialogForm, DialogHead } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Notice, NoticeSlot } from "@/components/ui/notice";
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
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    getProjects().then(setProjects, setError);
  }, []);

  const one = credentials.length === 1;
  const nameOf = (id: string | null) => projects.find((p) => p.id === id)?.name;
  const now = one ? nameOf(credentials[0].project_id) : undefined;

  const move = async () => {
    setBusy(true);
    setFailure(null);
    const target = projectId === NO_PROJECT ? null : projectId;
    try {
      await useCredentialStore.getState().moveToProject(credentials.map((c) => c.id), target, nameOf(target) ?? "the project");
      onClose();
    } catch (err) {
      console.error("Couldn't move the items", err);
      setFailure(errorText(err));
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent size="sm">
        <DialogForm onSubmit={() => !busy && void move()}>
          <DialogHead
            lead={Folder}
            title={one ? `Move “${itemName(credentials[0])}”` : `Move ${credentials.length} items`}
            description={
              one ? (now ? `It is in ${now} now.` : "It isn't in a project now.") : "All of them go to the same project."
            }
          />
          <DialogBody>
            <Field label="Project" error={error !== null && `Couldn't load your projects. ${errorText(error)}`}>
              {(c) => <ProjectSelect id={c.id} projects={projects} value={projectId} onChange={setProjectId} />}
            </Field>
          </DialogBody>
          <NoticeSlot className="px-6 pb-3">
            {failure && (
              <Notice tone="danger" title={one ? "Couldn't move it" : "Couldn't move them"}>
                {failure} Nothing was changed.
              </Notice>
            )}
          </NoticeSlot>
          <DialogFoot>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              {busy ? "Moving" : failure ? "Try again" : "Move"}
            </Button>
          </DialogFoot>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}

import { useRef, useState } from "react";
import { Bookmark } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFoot,
  DialogForm,
  DialogHead,
  useLeaveGuard,
} from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { showFirstError } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Textarea } from "@/components/ui/textarea";
import * as savedCommandQueries from "@/db/queries/savedCommands";
import { explainRefusal } from "@/lib/serverErrors";
import type { SavedCommandRow } from "@/types/db";

/** Add a command, or change `command`. */
export function SavedCommandDialog({
  command: existing,
  serverId,
  serverName,
  projectId,
  onSaved,
  onClose,
}: {
  command: SavedCommandRow | null;
  serverId: string;
  serverName: string;
  projectId?: string | null;
  onSaved: (id: string) => void;
  onClose: () => void;
}) {
  const [initial] = useState({
    name: existing?.name ?? "",
    command: existing?.command ?? "",
    description: existing?.description ?? "",
    everywhere: false,
  });
  const [values, setValues] = useState(initial);
  const [problems, setProblems] = useState<{ name?: string; command?: string }>({});
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const form = useRef<HTMLFormElement>(null);
  const guard = useLeaveGuard({ dirty: JSON.stringify(values) !== JSON.stringify(initial), onClose });

  const change = (changes: Partial<typeof values>) => {
    setValues((v) => ({ ...v, ...changes }));
    setProblems((p) => ({
      name: "name" in changes ? undefined : p.name,
      command: "command" in changes ? undefined : p.command,
    }));
  };

  const save = async () => {
    if (saving) return;
    const name = values.name.trim();
    const command = values.command.trim();
    if (!name || !command) {
      setProblems({ name: name ? undefined : "Enter a name", command: command ? undefined : "Enter a command" });
      requestAnimationFrame(() => showFirstError(form.current));
      return;
    }
    const data = { name, command, description: values.description.trim() || null };
    setSaving(true);
    setFailure(null);
    try {
      const saved = existing
        ? await savedCommandQueries.updateSavedCommand(existing.id, data)
        : await savedCommandQueries.createSavedCommand({
            ...data,
            server_id: values.everywhere ? null : serverId,
            project_id: values.everywhere ? null : (projectId ?? null),
          });
      if (!saved) throw new Error("This command no longer exists.");
      onSaved(saved.id);
      onClose();
    } catch (err) {
      setFailure(err);
      setSaving(false);
    }
  };

  const refusal = failure !== null ? explainRefusal(failure) : null;
  return (
    <Dialog open onOpenChange={(next) => !saving && guard.onOpenChange(next)}>
      <DialogContent size="md" stay>
        <DialogForm ref={form} onSubmit={() => void save()}>
          <DialogHead
            lead={Bookmark}
            title={existing ? `Edit ${existing.name}` : "Add command"}
            description={existing && !existing.server_id ? "For all servers" : `For ${serverName}`}
          />
          <DialogBody className="space-y-3.5">
            <Field label="Name" error={problems.name}>
              {(c) => (
                <Input {...c} value={values.name} onChange={(e) => change({ name: e.target.value })} placeholder="Restart nginx" />
              )}
            </Field>
            <Field label="Command" error={problems.command}>
              {(c) => (
                <Textarea
                  {...c}
                  value={values.command}
                  onChange={(e) => change({ command: e.target.value })}
                  placeholder="sudo systemctl restart nginx"
                  spellCheck={false}
                  autoCapitalize="off"
                  className="max-h-60 resize-none font-mono text-[13px]"
                />
              )}
            </Field>
            <Field label="Description" optional>
              {(c) => (
                <Input
                  {...c}
                  value={values.description}
                  onChange={(e) => change({ description: e.target.value })}
                  placeholder="Restart the web server"
                />
              )}
            </Field>
            {!existing && (
              <Label className="w-fit text-[13px] font-normal">
                <Checkbox checked={values.everywhere} onCheckedChange={(on) => change({ everywhere: on === true })} />
                Use it on all servers
              </Label>
            )}
          </DialogBody>
          <NoticeSlot className="px-6 pb-3">
            {refusal && (
              <Notice title="The command wasn't saved" raw={refusal.raw}>
                {refusal.text}
              </Notice>
            )}
          </NoticeSlot>
          <DialogFoot>
            <Button type="button" variant="ghost" disabled={saving} onClick={guard.leave}>
              Cancel
            </Button>
            <Button type="submit" loading={saving}>
              {saving ? "Saving" : existing ? "Save changes" : "Add command"}
            </Button>
          </DialogFoot>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}

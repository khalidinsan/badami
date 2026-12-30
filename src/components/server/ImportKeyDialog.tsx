import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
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
import { showFirstError } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import * as serverQueries from "@/db/queries/servers";
import { emitDataChanged } from "@/lib/dataEvents";
import { withDeviceKey } from "@/lib/deviceKey";
import { explainRefusal } from "@/lib/serverErrors";
import { useServerStore } from "@/stores/serverStore";

interface Problems {
  name?: string;
  file?: string;
}

export function ImportKeyDialog({ onClose, onImported }: { onClose: () => void; onImported?: (id: string) => void }) {
  const [name, setName] = useState("");
  const [comment, setComment] = useState("");
  const [path, setPath] = useState("");
  const [importing, setImporting] = useState(false);
  const [problems, setProblems] = useState<Problems>({});
  const [failure, setFailure] = useState<{ title: string; error: unknown } | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const guard = useLeaveGuard({ dirty: !!(name || comment || path), onClose });

  const mark = (found: Problems) => {
    setProblems(found);
    requestAnimationFrame(() => showFirstError(form.current));
  };

  const chooseFile = async () => {
    try {
      // No filter: many private keys, such as id_ed25519, have no extension
      const selected = await open({ title: "Choose a private key file" });
      if (!selected) return;
      setPath(selected);
      setProblems((p) => ({ name: name ? p.name : undefined }));
      setFailure(null);
      if (!name) setName(selected.split(/[\\/]/).pop()!.replace(/(.)\.[^.]+$/, "$1"));
    } catch (error) {
      setFailure({ title: "Couldn't open the file picker", error });
    }
  };

  const importKey = async () => {
    if (importing) return;
    const alias = name.trim();
    const found: Problems = {};
    if (!alias) found.name = "Enter a name";
    else if (useServerStore.getState().pemKeys.some((k) => k.alias === alias)) {
      found.name = "A key with this name exists. Choose another.";
    }
    if (!path) found.file = "Choose a key file";
    if (found.name || found.file) return mark(found);
    setImporting(true);
    setFailure(null);
    try {
      const pemContent = await readTextFile(path);
      if (!pemContent.includes("PRIVATE KEY-----")) {
        mark({ file: "This isn't a PEM or OpenSSH key. Convert a .ppk file with PuTTYgen first." });
        return;
      }
      let id: string | null = null;
      const imported = await withDeviceKey(async () => {
        const [encryptedData, iv] = await invoke<[number[], number[]]>("encrypt_pem_key", { pemContent });
        const key = await serverQueries.createPemKey({
          alias,
          encrypted_data: encryptedData,
          iv,
          comment: comment.trim() || null,
        });
        id = key.id;
      });
      if (!imported || !id) return;
      emitDataChanged("servers");
      await useServerStore.getState().loadPemKeys();
      onImported?.(id);
      onClose();
    } catch (error) {
      setFailure({ title: "The key wasn't imported", error });
    } finally {
      setImporting(false);
    }
  };

  const reason = failure && explainRefusal(failure.error, { action: "read" });
  return (
    <Dialog open onOpenChange={(next) => !importing && guard.onOpenChange(next)}>
      <DialogContent size="md" stay>
        <DialogForm ref={form} onSubmit={() => void importKey()}>
          <DialogHead
            lead={KeyRound}
            title="Import key"
            description="Encrypted with a key that only this computer has."
          />
          <DialogBody className="space-y-3.5">
            <Field label="Name" error={problems.name}>
              {(c) => (
                <Input
                  {...c}
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setProblems((p) => ({ ...p, name: undefined }));
                  }}
                  placeholder="AWS production"
                />
              )}
            </Field>
            <Field label="Key file" error={problems.file}>
              {(c) => (
                <div className="flex gap-2">
                  <Input {...c} value={path} readOnly placeholder="No file chosen" className="font-mono text-[13px]" />
                  <Button type="button" variant="secondary" onClick={() => void chooseFile()}>
                    Choose file
                  </Button>
                </div>
              )}
            </Field>
            <Field label="Comment" optional>
              {(c) => (
                <Input {...c} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Notes about this key" />
              )}
            </Field>
          </DialogBody>
          <NoticeSlot className="px-6 pb-3">
            {failure && reason && (
              <Notice title={failure.title} raw={reason.raw}>
                {reason.text}
              </Notice>
            )}
          </NoticeSlot>
          <DialogFoot>
            <Button type="button" variant="ghost" disabled={importing} onClick={guard.leave}>
              Cancel
            </Button>
            <Button type="submit" loading={importing}>
              {importing ? "Importing" : "Import key"}
            </Button>
          </DialogFoot>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}

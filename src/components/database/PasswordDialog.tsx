import { useState } from "react";
import { EnginePlate } from "@/components/database/connectionMeta";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFoot, DialogForm, DialogHead } from "@/components/ui/dialog";
import { Field, PasswordInput } from "@/components/ui/field";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Switch } from "@/components/ui/switch";
import type { PasswordRequest } from "@/hooks/useDbConnection";
import { explainFailure } from "@/lib/dbConnections";
import { useDbStore } from "@/stores/dbStore";

interface PasswordDialogProps {
  request: PasswordRequest;
  onSubmit: (password: string, saveToKeychain: boolean) => void;
  onCancel: () => void;
}

/** Asks for the password of a connection that has none saved. */
export function PasswordDialog({ request, onSubmit, onCancel }: PasswordDialogProps) {
  const { connection, error } = request;
  const [password, setPassword] = useState("");
  const [saveToKeychain, setSaveToKeychain] = useState(false);
  const connecting = useDbStore((s) => s.poolActivity[connection.id] === "connecting");
  const failure = error === null || connecting ? null : explainFailure(connection, error);

  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent size="md" stay>
        <DialogForm onSubmit={() => !connecting && onSubmit(password, saveToKeychain && password !== "")}>
          <DialogHead
            lead={<EnginePlate engine={connection.engine} size="md" />}
            title={`Connect to ${connection.name}`}
            description={`Enter the password${connection.username ? ` for ${connection.username}` : ""}. Leave it empty if the account has none.`}
          />
          <DialogBody className="space-y-4">
            <NoticeSlot>
              {failure && !failure.isPassword && <Notice title={failure.title} raw={error ?? undefined} />}
            </NoticeSlot>
            <Field label="Password" error={failure?.isPassword ? error : undefined}>
              {(control) => (
                <PasswordInput
                  {...control}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoFocus
                />
              )}
            </Field>
            <div className="flex items-center justify-between gap-3">
              <label htmlFor="db-save-password" className="text-[13px] font-medium">
                Save to keychain
                <span className="block text-xs font-normal text-muted-foreground">Once connected</span>
              </label>
              <Switch id="db-save-password" checked={saveToKeychain} onCheckedChange={setSaveToKeychain} />
            </div>
          </DialogBody>
          <DialogFoot>
            <Button type="button" variant="ghost" onClick={onCancel}>
              {connecting ? "Stop" : "Cancel"}
            </Button>
            <Button type="submit" loading={connecting}>
              {connecting ? "Connecting" : "Connect"}
            </Button>
          </DialogFoot>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}

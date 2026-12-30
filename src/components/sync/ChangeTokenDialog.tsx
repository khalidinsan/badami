import { useRef, useState } from "react";
import { AppTile } from "@/components/ui/app-tile";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFoot, DialogForm, DialogHead } from "@/components/ui/dialog";
import { Field, PasswordInput } from "@/components/ui/field";
import { showFirstError } from "@/components/ui/motion";
import { errorText } from "@/lib/errors";
import { changeSyncToken, describeSyncError } from "@/stores/syncStore";

/** For a token that expired or was revoked. Sync stays on, with the same database. */
export function ChangeTokenDialog({ onClose }: { onClose: () => void }) {
  const form = useRef<HTMLFormElement>(null);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fail = (text: string) => {
    setError(text);
    requestAnimationFrame(() => showFirstError(form.current));
  };

  const save = async () => {
    if (busy) return;
    if (!token.trim()) return fail("Paste the new token first");
    setBusy(true);
    setError(null);
    try {
      await changeSyncToken(token.trim());
      onClose();
    } catch (err) {
      const { title, hint, fix } = describeSyncError(errorText(err));
      setBusy(false);
      fail(
        fix === "token"
          ? "The server did not accept this token. Check that it was made for this database, and that you copied all of it."
          : `${title}. ${hint}`,
      );
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent size="md" stay>
        <DialogForm ref={form} onSubmit={() => void save()}>
          <DialogHead
            lead={<AppTile name="sync" className="size-10" />}
            title="Change the access token"
            description="Create one for your database in the Turso dashboard. Your data stays as it is."
          />
          <DialogBody>
            <Field label="New access token" error={error}>
              {(c) => (
                <PasswordInput
                  {...c}
                  autoFocus
                  value={token}
                  onChange={(e) => {
                    setToken(e.target.value);
                    setError(null);
                  }}
                  placeholder="eyJ"
                  className="font-mono text-[13px] md:text-[13px]"
                />
              )}
            </Field>
          </DialogBody>
          <DialogFoot>
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              {busy ? "Checking the token" : "Change token"}
            </Button>
          </DialogFoot>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}

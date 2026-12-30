import { useState } from "react";
import { Notice } from "@/components/settings/Notice";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { errorText } from "@/lib/errors";
import { changeSyncToken, describeSyncError } from "@/stores/syncStore";
import { SecretInput } from "./SecretInput";

/** For a token that expired or was revoked. Sync stays on, with the same database. */
export function ChangeTokenDialog({ onClose }: { onClose: () => void }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ title: string; hint: string } | null>(null);

  const save = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await changeSyncToken(token.trim());
      onClose();
    } catch (err) {
      const problem = describeSyncError(errorText(err));
      setFailure(
        problem.title === "The server did not accept the access token"
          ? { title: problem.title, hint: "Check that it was made for this database, and that you copied all of it." }
          : problem,
      );
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-[440px]">
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && token.trim()) void save();
          }}
        >
          <DialogTitle className="pr-8">Change the access token</DialogTitle>
          <DialogDescription>
            In the Turso dashboard, open your database and create a token for it. Your data stays as it is.
          </DialogDescription>
          <div className="space-y-2">
            <Label htmlFor="new-sync-token">New database token</Label>
            <SecretInput
              id="new-sync-token"
              value={token}
              onChange={(value) => {
                setToken(value);
                setFailure(null);
              }}
              placeholder="eyJ"
            />
          </div>
          {failure && (
            <Notice tone="danger" title={failure.title}>
              {failure.hint}
            </Notice>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy} disabled={!token.trim()}>
              {busy ? "Checking the token" : "Use this token"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

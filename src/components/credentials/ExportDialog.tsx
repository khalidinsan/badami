import { useId, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { toast } from "sonner";
import { Notice } from "@/components/settings/Notice";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Segmented } from "@/components/ui/segmented";
import { useVault, vaultErrorText } from "@/hooks/useVault";
import { today } from "@/lib/dateUtils";

const MIN_LENGTH = 8;

export function ExportDialog({
  ids,
  onClose,
}: {
  /** Null exports everything that isn't in the trash */
  ids: string[] | null;
  onClose: () => void;
}) {
  const { hasMasterPassword } = useVault();
  const id = useId();
  const [kind, setKind] = useState<"encrypted" | "plain">("encrypted");
  const [password, setPassword] = useState("");
  const [repeated, setRepeated] = useState("");
  const [masterPassword, setMasterPassword] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const encrypted = kind === "encrypted";

  const run = async () => {
    if (busy) return;
    if (encrypted && password.length < MIN_LENGTH) return setError(`Use at least ${MIN_LENGTH} characters.`);
    if (encrypted && password !== repeated) return setError("The two passwords for the file don't match.");
    if (!encrypted && !understood) return setError("Tick the box first.");
    if (hasMasterPassword && !masterPassword) return setError("Enter your master password.");
    setError("");
    setBusy(true);
    try {
      const text = await invoke<string>("vault_export", {
        password: encrypted ? password : null,
        masterPassword: hasMasterPassword ? masterPassword : null,
        ids,
      });
      const path = await save({
        defaultPath: `badami-vault-${today()}${encrypted ? "" : "-not-encrypted"}.json`,
        filters: [{ name: "Badami export", extensions: ["json"] }],
      });
      if (!path) return;
      await writeTextFile(path, text);
      toast.success("Vault exported", {
        description: encrypted
          ? "Keep the file's password somewhere else. Without it the file can't be opened."
          : "Everyone who opens the file can read your passwords. Delete it when you're done.",
      });
      onClose();
    } catch (err) {
      setError(vaultErrorText(err) === "Wrong password. Try again." ? "The master password is wrong." : vaultErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  const field = (name: string, label: string, value: string, onChange: (value: string) => void) => (
    <div className="space-y-1.5">
      <Label htmlFor={`${id}-${name}`} className="text-xs">
        {label}
      </Label>
      <Input
        id={`${id}-${name}`}
        type="password"
        autoComplete="off"
        value={value}
        readOnly={busy}
        onChange={(e) => {
          onChange(e.target.value);
          setError("");
        }}
      />
    </div>
  );

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {ids ? `Export ${ids.length} ${ids.length === 1 ? "item" : "items"}` : "Export the vault"}
          </DialogTitle>
          <DialogDescription>Without the trash and without earlier passwords.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3.5"
          onSubmit={(e) => {
            e.preventDefault();
            void run();
          }}
        >
          <Segmented
            label="Kind of file"
            value={kind}
            onChange={(next) => {
              setKind(next);
              setError("");
            }}
            options={[
              { value: "encrypted", label: "With a password" },
              { value: "plain", label: "Readable" },
            ]}
          />
          {encrypted ? (
            <>
              {field("password", `Password for the file (at least ${MIN_LENGTH} characters)`, password, setPassword)}
              {field("repeat", "Repeat it", repeated, setRepeated)}
              <p className="text-xs text-muted-foreground">
                Only Badami opens this file. It is the safe choice for a backup.
              </p>
            </>
          ) : (
            <>
              <Notice tone="danger">
                All passwords, keys, and notes are in the file as normal text. Any app or person that gets the file
                can read them, also from a backup or a synced folder.
              </Notice>
              <div className="flex items-center gap-2">
                <Checkbox
                  id={`${id}-understood`}
                  checked={understood}
                  onCheckedChange={(on) => {
                    setUnderstood(on === true);
                    setError("");
                  }}
                />
                <Label htmlFor={`${id}-understood`} className="text-[13px] font-normal">
                  I understand, and I delete the file afterwards
                </Label>
              </div>
            </>
          )}
          {hasMasterPassword && field("master", "Your master password", masterPassword, setMasterPassword)}
          {error && <Notice tone="danger">{error}</Notice>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant={encrypted ? "default" : "destructive"} loading={busy}>
              {busy ? "Exporting" : encrypted ? "Export" : "Export readable file"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

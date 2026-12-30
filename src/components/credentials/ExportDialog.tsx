import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { Download, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogFoot, DialogForm, DialogHead } from "@/components/ui/dialog";
import { Field, PasswordInput } from "@/components/ui/field";
import { showFirstError } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Plate } from "@/components/ui/plate";
import { Segmented } from "@/components/ui/segmented";
import { useVault, vaultErrorText } from "@/hooks/useVault";
import { today } from "@/lib/dateUtils";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";

const MIN_LENGTH = 8;

type Errors = Partial<Record<"password" | "repeated" | "understood" | "master", string>>;

export function ExportDialog({
  ids,
  onClose,
}: {
  /** Null exports everything that isn't in the trash */
  ids: string[] | null;
  onClose: () => void;
}) {
  const { hasMasterPassword } = useVault();
  const [kind, setKind] = useState<"encrypted" | "plain">("encrypted");
  const [password, setPassword] = useState("");
  const [repeated, setRepeated] = useState("");
  const [masterPassword, setMasterPassword] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState("");
  /** The window for the place of the file was closed */
  const [cancelled, setCancelled] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const encrypted = kind === "encrypted";

  const change = (changes: Partial<Errors>) => {
    setErrors((now) => ({ ...now, ...changes }));
    setFailure("");
    setCancelled(false);
  };

  const run = async () => {
    if (busy) return;
    const found: Errors = {
      password: encrypted && password.length < MIN_LENGTH ? `Use at least ${MIN_LENGTH} characters` : undefined,
      repeated: encrypted && password !== repeated ? "They don't match" : undefined,
      understood: !encrypted && !understood ? "Say that you understand" : undefined,
      master: hasMasterPassword && !masterPassword ? "Enter your master password" : undefined,
    };
    setErrors(found);
    setFailure("");
    setCancelled(false);
    if (Object.values(found).some(Boolean)) {
      return void requestAnimationFrame(() => showFirstError(form.current));
    }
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
      if (!path) return setCancelled(true);
      await writeTextFile(path, text);
      toast.success(ids ? "Items exported" : "Vault exported", {
        description: encrypted
          ? "Keep the file's password somewhere else. Without it the file can't be opened."
          : "Everyone who opens the file can read your passwords. Delete it when you're done.",
      });
      onClose();
    } catch (err) {
      if (errorText(err) === "WRONG_PASSWORD") {
        setErrors({ master: "The master password is wrong" });
        requestAnimationFrame(() => showFirstError(form.current));
      } else setFailure(vaultErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent size="lg" stay>
        <DialogForm ref={form} onSubmit={() => void run()}>
          <DialogHead
            lead={<Plate icon={Download} size="md" tone={encrypted ? "blue" : "danger"} />}
            title={ids ? `Export ${ids.length} ${ids.length === 1 ? "item" : "items"}` : "Export the vault"}
            description="Without the trash and earlier passwords."
          />
          <DialogBody className="space-y-3.5">
            <Segmented
              label="Kind of file"
              value={kind}
              onChange={(next) => {
                setKind(next);
                setErrors({});
                setFailure("");
                setCancelled(false);
              }}
              options={[
                { value: "encrypted", label: "With a password" },
                { value: "plain", label: "Readable" },
              ]}
              className="w-full *:flex-1 *:justify-center *:text-center"
            />
            <div key={kind} className="animate-[view-state-in_160ms_ease-out] space-y-3.5">
              {encrypted ? (
                <div className="grid items-start gap-3.5 sm:grid-cols-2">
                  <Field label="Password for the file" error={errors.password} hint={`At least ${MIN_LENGTH} characters`}>
                    {(c) => (
                      <PasswordInput
                        {...c}
                        autoFocus
                        value={password}
                        readOnly={busy}
                        onChange={(e) => {
                          setPassword(e.target.value);
                          change({ password: undefined, repeated: undefined });
                        }}
                      />
                    )}
                  </Field>
                  <Field label="Repeat it" error={errors.repeated}>
                    {(c) => (
                      <PasswordInput
                        {...c}
                        value={repeated}
                        readOnly={busy}
                        onChange={(e) => {
                          setRepeated(e.target.value);
                          change({ repeated: undefined });
                        }}
                      />
                    )}
                  </Field>
                </div>
              ) : (
                <>
                  <Notice tone="danger" icon={ShieldAlert} title="Anyone with the file can read everything">
                    All passwords, keys, and notes are in it as normal text. Also from a backup or a synced folder.
                  </Notice>
                  <div>
                    <label className="flex cursor-pointer items-center gap-2.5 text-[13px]">
                      <Checkbox
                        checked={understood}
                        aria-invalid={errors.understood ? true : undefined}
                        className={cn(errors.understood && "border-destructive ring-1 ring-destructive")}
                        onCheckedChange={(on) => {
                          setUnderstood(on === true);
                          change({ understood: undefined });
                        }}
                      />
                      I understand, and I delete the file afterwards
                    </label>
                    {errors.understood && (
                      <p role="alert" className="pt-1.5 text-xs text-danger-ink">
                        {errors.understood}
                      </p>
                    )}
                  </div>
                </>
              )}
            </div>
            {hasMasterPassword && (
              <Field label="Your master password" error={errors.master}>
                {(c) => (
                  <PasswordInput
                    {...c}
                    value={masterPassword}
                    readOnly={busy}
                    onChange={(e) => {
                      setMasterPassword(e.target.value);
                      change({ master: undefined });
                    }}
                  />
                )}
              </Field>
            )}
            {encrypted && (
              <p className="text-xs text-muted-foreground">Only Badami opens this file. The safe choice for a backup.</p>
            )}
          </DialogBody>
          <NoticeSlot className="px-6 pb-3">
            {failure && (
              <Notice tone="danger" title="Couldn't export">
                {failure}
              </Notice>
            )}
          </NoticeSlot>
          <DialogFoot
            left={
              cancelled && (
                <span role="status" className="pl-2 text-xs text-muted-foreground">
                  No file was made
                </span>
              )
            }
          >
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant={encrypted ? "default" : "danger"} loading={busy}>
              {busy ? "Exporting" : encrypted ? "Export" : "Export readable file"}
            </Button>
          </DialogFoot>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}

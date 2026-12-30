import { useCallback, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFoot, DialogForm, DialogHead } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { showFirstError } from "@/components/ui/motion";
import type { IconLike } from "@/components/ui/plate";
import { errorText } from "@/lib/errors";

export interface NameRequest {
  title: string;
  /** What it is, or where it goes */
  description: string;
  icon: IconLike;
  placeholder: string;
  /** Names the action, such as "Create folder" */
  confirmLabel: string;
  /** Rejects when nothing was saved. The dialog stays open then. */
  onSubmit: (name: string) => Promise<unknown>;
}

/** Ask for the name of something new. Mount it with a new `key` per question. */
export function NameDialog({
  title,
  description,
  icon,
  placeholder,
  confirmLabel,
  onSubmit,
  open,
  onClose,
}: NameRequest & { open: boolean; onClose: () => void }) {
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);

  const handleSubmit = async () => {
    if (saving) return;
    if (!name.trim()) {
      setError("Type a name");
      requestAnimationFrame(() => showFirstError(form.current));
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onSubmit(name.trim());
      onClose();
    } catch (err) {
      setError(`Couldn't save. ${errorText(err)}`);
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !saving && onClose()}>
      <DialogContent
        size="sm"
        stay
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          // After the menu that opened it gave its focus back
          setTimeout(() => inputRef.current?.focus(), 50);
        }}
      >
        <DialogForm ref={form} onSubmit={() => void handleSubmit()}>
          <DialogHead lead={icon} title={title} description={description} />
          <DialogBody>
            <Field label="Name" error={error}>
              {(control) => (
                <Input
                  {...control}
                  ref={inputRef}
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setError("");
                  }}
                  placeholder={placeholder}
                  autoComplete="off"
                />
              )}
            </Field>
          </DialogBody>
          <DialogFoot>
            <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" loading={saving}>
              {saving ? "Creating" : confirmLabel}
            </Button>
          </DialogFoot>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}

/** Ask for names. Returns a stable function, and the dialog to render. */
export function useNameDialog() {
  /** The latest question. It stays while its dialog closes. */
  const [asked, setAsked] = useState<{ key: number; request: NameRequest } | null>(null);
  const [open, setOpen] = useState(false);
  const askName = useCallback((request: NameRequest) => {
    setAsked((previous) => ({ key: (previous?.key ?? 0) + 1, request }));
    setOpen(true);
  }, []);
  const dialog = asked && (
    <NameDialog key={asked.key} {...asked.request} open={open} onClose={() => setOpen(false)} />
  );
  return [askName, dialog] as const;
}

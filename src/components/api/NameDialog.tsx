import { useCallback, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorText } from "@/lib/errors";

export interface NameRequest {
  title: string;
  /** Names the action, such as "Create" */
  confirmLabel: string;
  initial?: string;
  /** Rejects when nothing was saved. The dialog stays open then. */
  onSubmit: (name: string) => Promise<unknown>;
}

/** Ask for the name of something. Mount it with a new `key` per question. */
export function NameDialog({
  title,
  confirmLabel,
  initial = "",
  onSubmit,
  open,
  onClose,
}: NameRequest & { open: boolean; onClose: () => void }) {
  const [name, setName] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const trimmed = name.trim();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmed || saving) return;
    if (trimmed === initial) return onClose();
    setSaving(true);
    setError("");
    try {
      await onSubmit(trimmed);
      onClose();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !saving && onClose()}>
      <DialogContent
        className="sm:max-w-xs"
        aria-describedby={undefined}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          // After the menu that opened it gave its focus back
          setTimeout(() => inputRef.current?.select(), 50);
        }}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <div className="space-y-1.5">
            <Input
              ref={inputRef}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Name"
              aria-label="Name"
              aria-invalid={!!error}
            />
            {error && (
              <p role="alert" className="text-xs text-danger-ink">
                Couldn't save. {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" loading={saving} disabled={!trimmed}>
              {saving ? "Saving" : confirmLabel}
            </Button>
          </DialogFooter>
        </form>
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

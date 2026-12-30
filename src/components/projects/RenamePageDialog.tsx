import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { PageListItem } from "@/db/queries/pages";
import { errorText } from "@/lib/errors";

/** Mount it with a page to open it. `onRename` has to reject on failure. */
export function RenamePageDialog({
  page,
  onRename,
  onClose,
}: {
  page: PageListItem;
  onRename: (id: string, title: string) => Promise<void>;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(page.title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (!title.trim()) return setError("Give the page a title first.");
    setSaving(true);
    setError(null);
    try {
      await onRename(page.id, title.trim());
      onClose();
    } catch (err) {
      setError(`Couldn't rename the page: ${errorText(err)}`);
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent aria-describedby={undefined}>
        <form onSubmit={handleSubmit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Rename page</DialogTitle>
          </DialogHeader>
          <Input
            autoFocus
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              setError(null);
            }}
            aria-invalid={(!!error && !title.trim()) || undefined}
            aria-label="Page title"
            placeholder="Page title"
          />
          {error && (
            <p role="alert" className="rounded-xl bg-danger-soft px-3 py-2 text-xs text-danger-ink">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" loading={saving}>
              {saving ? "Renaming" : "Rename"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

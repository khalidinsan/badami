import { useEffect, useRef, useState } from "react";
import { AnimatePresence } from "framer-motion";
import { Pencil, Tag, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ColorPicker } from "@/components/ui/color-picker";
import { Dialog, DialogBody, DialogContent, DialogFoot, DialogForm, DialogHead } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Collapse, ListRow } from "@/components/ui/motion";
import { Tip } from "@/components/ui/tooltip";
import * as labelQueries from "@/db/queries/labels";
import { confirmAction } from "@/lib/confirm";
import { useDataChanged } from "@/lib/dataEvents";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useTaskStore } from "@/stores/taskStore";
import type { LabelRow } from "@/types/db";

const FIRST_COLOR = "#a855f7";
const TAKEN = "A label with this name already exists.";
const reason = (what: string, err: unknown) => (/unique/i.test(errorText(err)) ? TAKEN : `${what} ${errorText(err)}`);

/** Add, rename, recolor, and delete labels. Mount it to open it. */
export function LabelsDialog({ onClose }: { onClose: () => void }) {
  const labels = useTaskStore((s) => s.labels);
  const { createLabel, loadLabels } = useTaskStore.getState();
  const [name, setName] = useState("");
  const [color, setColor] = useState(FIRST_COLOR);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [counts, setCounts] = useState<Map<string, number> | null>(null);
  const field = useRef<HTMLInputElement>(null);

  const loadCounts = () =>
    labelQueries
      .countTasksByLabel()
      .then(setCounts, (err) => console.error("Failed to count the tasks of labels", err));
  useEffect(() => {
    void loadLabels();
    void loadCounts();
  }, [loadLabels]);
  useDataChanged(["tasks"], () => void loadCounts());

  const add = async () => {
    const text = name.trim();
    if (adding) return;
    if (!text) setError("Give the label a name first.");
    else if (labels.some((l) => l.name.toLowerCase() === text.toLowerCase())) setError(TAKEN);
    else {
      setAdding(true);
      try {
        setAdded((await createLabel({ name: text, color })).id);
        setName("");
        setError(null);
      } catch (err) {
        setError(reason("Couldn't add the label.", err));
      } finally {
        setAdding(false);
      }
    }
    field.current?.focus();
  };

  // The newest is on top until the dialog is opened again
  const rows = added ? [...labels].sort((a, b) => Number(b.id === added) - Number(a.id === added)) : labels;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="md"
        onEscapeKeyDown={(e) => {
          // Only leaves the row that is being changed
          if (!editing) return;
          e.preventDefault();
          setEditing(null);
        }}
      >
        <DialogHead lead={Tag} title="Manage labels" description="Labels work across all projects." />
        <DialogForm onSubmit={() => void add()} className="shrink-0 px-6 pt-2 pb-2">
          <div className="flex items-center gap-2">
            <ColorPicker value={color} onChange={setColor} label="Label color" />
            <Input
              ref={field}
              autoFocus
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setError(null);
              }}
              placeholder="Label name"
              aria-label="Label name"
              aria-invalid={!!error || undefined}
              aria-describedby={error ? "label-error" : undefined}
              maxLength={60}
            />
            <Button type="submit" variant="secondary" loading={adding}>
              {adding ? "Adding" : "Add label"}
            </Button>
          </div>
          <Collapse open={!!error}>
            <p id="label-error" role="alert" className="pt-1.5 text-xs text-danger-ink">
              {error}
            </p>
          </Collapse>
        </DialogForm>
        <DialogBody className="px-4">
          {labels.length === 0 ? (
            <p className="rounded-2xl bg-well px-4 py-5 text-center text-[13px] text-muted-foreground">
              No labels yet. Add the first one above.
            </p>
          ) : (
            <AnimatePresence initial={false}>
              {rows.map((label) => (
                <ListRow key={label.id}>
                  {editing === label.id ? (
                    <EditRow label={label} others={labels} onDone={() => setEditing(null)} />
                  ) : (
                    <Row
                      label={label}
                      count={counts?.get(label.id) ?? (counts ? 0 : undefined)}
                      isNew={label.id === added}
                      onEdit={() => setEditing(label.id)}
                    />
                  )}
                </ListRow>
              ))}
            </AnimatePresence>
          )}
        </DialogBody>
        <DialogFoot>
          <Button onClick={onClose}>Done</Button>
        </DialogFoot>
      </DialogContent>
    </Dialog>
  );
}

const plural = (count: number) => (count === 1 ? "1 task" : `${count} tasks`);

function Row({
  label,
  count,
  isNew,
  onEdit,
}: {
  label: LabelRow;
  /** Undefined until it is known */
  count: number | undefined;
  isNew: boolean;
  onEdit: () => void;
}) {
  const remove = () =>
    void confirmAction({
      title: `Delete the label “${label.name}”?`,
      description: count ? `It comes off ${plural(count)}. The tasks stay.` : "No tasks use this label.",
      confirmLabel: "Delete label",
      destructive: true,
      icon: Tag,
      run: () => useTaskStore.getState().deleteLabel(label.id),
      runningLabel: "Deleting",
      failedTitle: "Couldn't delete the label",
    });
  return (
    <div
      className={cn("group flex h-10 items-center gap-3 rounded-xl pr-1.5 pl-3 hover:bg-well", isNew && "motion-glow")}
    >
      <span className="size-3 shrink-0 rounded-full" style={{ backgroundColor: label.color }} />
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{label.name}</span>
      <span className="text-xs text-muted-foreground tabular-nums group-focus-within:hidden group-hover:hidden">
        {count !== undefined && plural(count)}
      </span>
      {/* Reachable with Tab, so not taken out of the page while they can't be seen */}
      <span className="flex gap-1 not-group-hover:not-group-focus-within:sr-only">
        <Tip label="Rename or recolor">
          <Button size="icon-sm" variant="ghost" aria-label={`Edit label ${label.name}`} onClick={onEdit}>
            <Pencil />
          </Button>
        </Tip>
        <Tip label="Delete">
          <Button
            size="icon-sm"
            variant="ghost"
            className="hover:bg-danger-soft hover:text-danger-ink"
            aria-label={`Delete label ${label.name}`}
            onClick={remove}
          >
            <Trash2 />
          </Button>
        </Tip>
      </span>
    </div>
  );
}

function EditRow({ label, others, onDone }: { label: LabelRow; others: LabelRow[]; onDone: () => void }) {
  const [name, setName] = useState(label.name);
  const [color, setColor] = useState(label.color);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const text = name.trim();
    if (saving) return;
    if (!text) return setError("Give the label a name first.");
    if (others.some((l) => l.id !== label.id && l.name.toLowerCase() === text.toLowerCase())) return setError(TAKEN);
    if (text === label.name && color === label.color) return onDone();
    setSaving(true);
    try {
      await useTaskStore.getState().updateLabel(label.id, { name: text, color });
      onDone();
    } catch (err) {
      setError(reason("Couldn't save the label.", err));
      setSaving(false);
    }
  };

  return (
    <form
      className="py-1"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="flex items-center gap-2">
        <ColorPicker value={color} onChange={setColor} label="Label color" />
        <Input
          autoFocus
          value={name}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
          aria-label={`Name of ${label.name}`}
          aria-invalid={!!error || undefined}
          maxLength={60}
        />
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" variant="secondary" loading={saving}>
          {saving ? "Saving" : "Save"}
        </Button>
      </div>
      <Collapse open={!!error}>
        <p role="alert" className="pt-1.5 text-xs text-danger-ink">
          {error}
        </p>
      </Collapse>
    </form>
  );
}

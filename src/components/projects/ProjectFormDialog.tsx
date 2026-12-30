import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Plus, X } from "lucide-react";
import { confirmAction } from "@/lib/confirm";
import { errorText, toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useProjectStore, type ProjectFormData } from "@/stores/projectStore";
import { PROJECT_ICONS } from "./ProjectCard";
import { PROJECT_STATUSES } from "./projectStatus";
import type { ProjectRow, ProjectCategoryRow } from "@/types/db";

const COLORS = [
  { name: "red", class: "bg-red-500" },
  { name: "orange", class: "bg-orange-500" },
  { name: "yellow", class: "bg-yellow-500" },
  { name: "green", class: "bg-green-500" },
  { name: "blue", class: "bg-blue-500" },
  { name: "purple", class: "bg-purple-500" },
  { name: "pink", class: "bg-pink-500" },
  { name: "indigo", class: "bg-indigo-500" },
];

const ICON_KEYS = Object.keys(PROJECT_ICONS);

interface ProjectFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Has to reject on failure: the form then stays open with the reason. */
  onSubmit: (data: ProjectFormData) => Promise<unknown>;
  project?: ProjectRow | null;
}

export function ProjectFormDialog({
  open,
  onOpenChange,
  onSubmit,
  project,
}: ProjectFormDialogProps) {
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (data: ProjectFormData) => {
    setSaving(true);
    try {
      await onSubmit(data);
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent
        className="sm:max-w-md"
        aria-describedby={undefined}
        // Escape in the category field closes only that field.
        onEscapeKeyDown={(e) => {
          if ((e.target as HTMLElement).id === "new-category") e.preventDefault();
        }}
      >
        {/* Mounted per opening, so it always starts from the current project. */}
        <ProjectForm
          project={project}
          saving={saving}
          onSubmit={handleSubmit}
          onCancel={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function ProjectForm({
  project,
  saving,
  onSubmit,
  onCancel,
}: {
  project?: ProjectRow | null;
  saving: boolean;
  onSubmit: (data: ProjectFormData) => Promise<void>;
  onCancel: () => void;
}) {
  const isEdit = !!project;
  const [name, setName] = useState(project?.name ?? "");
  const [description, setDescription] = useState(project?.description ?? "");
  const [icon, setIcon] = useState(project?.icon ?? "folder");
  const [color, setColor] = useState(project?.color ?? "blue");
  const [category, setCategory] = useState(project?.category ?? "");
  const [status, setStatus] = useState(project?.status ?? "active");
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || saving) return;
    setError(null);
    try {
      await onSubmit({
        name: name.trim(),
        description: description.trim() || null,
        icon,
        color,
        category: category || null,
        ...(isEdit && { status }),
      });
    } catch (err) {
      setError(errorText(err));
    }
  };

  return (
    <form onSubmit={handleSubmit}>
      <DialogHeader>
        <DialogTitle>{isEdit ? "Edit project" : "New project"}</DialogTitle>
      </DialogHeader>

      <div className="mt-4 space-y-4">
        <div className="space-y-2">
          <Label htmlFor="project-name">Name</Label>
          <Input
            id="project-name"
            placeholder="Project name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="project-desc">Description</Label>
          <Textarea
            id="project-desc"
            placeholder="Brief description (optional)"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={2}
          />
        </div>

        <div className="space-y-2">
          <Label>Icon</Label>
          <div className="flex flex-wrap gap-2">
            {ICON_KEYS.map((key) => {
              const IconComp = PROJECT_ICONS[key];
              return (
                <button
                  key={key}
                  type="button"
                  aria-label={`${key} icon`}
                  aria-pressed={icon === key}
                  className={cn(
                    "flex h-9 w-9 items-center justify-center rounded-md border transition-colors",
                    icon === key
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-transparent text-muted-foreground hover:bg-muted",
                  )}
                  onClick={() => setIcon(key)}
                >
                  <IconComp className="h-4 w-4" />
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          <Label>Color</Label>
          <div className="flex flex-wrap gap-2">
            {COLORS.map((c) => (
              <button
                key={c.name}
                type="button"
                aria-label={c.name}
                aria-pressed={color === c.name}
                className={cn(
                  "h-7 w-7 rounded-full transition-all",
                  c.class,
                  color === c.name
                    ? "ring-2 ring-primary ring-offset-2 ring-offset-background"
                    : "opacity-60 hover:opacity-100",
                )}
                onClick={() => setColor(c.name)}
              />
            ))}
          </div>
        </div>

        {isEdit && (
          <div className="space-y-2">
            <Label htmlFor="project-status">Status</Label>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger id="project-status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PROJECT_STATUSES.map((s) => (
                  <SelectItem key={s.value} value={s.value}>
                    {s.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        <CategoryField value={category} onChange={setCategory} />
      </div>

      {error && (
        <p role="alert" className="mt-4 text-xs text-destructive">
          {isEdit ? "Couldn't save the project" : "Couldn't create the project"}: {error}
        </p>
      )}

      <DialogFooter className="mt-6">
        <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" disabled={!name.trim() || saving}>
          {saving ? "Saving…" : isEdit ? "Save changes" : "Create project"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function CategoryField({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const { categories, projects, createCategory, deleteCategory } = useProjectStore();
  const [mode, setMode] = useState<"choose" | "add" | "manage">("choose");
  const [newName, setNewName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const closeAdd = () => {
    setMode("choose");
    setNewName("");
    setError(null);
  };

  const handleAdd = async () => {
    const name = newName.trim();
    if (!name || busy) return;
    setBusy(true);
    setError(null);
    try {
      onChange((await createCategory(name)).id);
      closeAdd();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (category: ProjectCategoryRow) => {
    const used = projects.filter((p) => p.category === category.id).length;
    const confirmed = await confirmAction({
      title: `Delete category "${category.name}"?`,
      description:
        used === 0
          ? "No project uses it."
          : `${used} ${used === 1 ? "project uses" : "projects use"} it and will have no category.`,
      confirmLabel: "Delete category",
      destructive: true,
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      await deleteCategory(category.id);
      if (value === category.id) onChange("");
    } catch (err) {
      toastError("Couldn't delete category", err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <Label htmlFor="project-category">Category</Label>
      <Select value={value || "__none__"} onValueChange={(v) => onChange(v === "__none__" ? "" : v)}>
        <SelectTrigger id="project-category">
          <SelectValue placeholder="No category" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__none__">No category</SelectItem>
          {categories.map((c) => (
            <SelectItem key={c.id} value={c.id}>
              {c.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {mode === "add" ? (
        <div className="space-y-1">
          <div className="flex items-center gap-1.5">
            <Input
              id="new-category"
              aria-label="New category name"
              autoFocus
              value={newName}
              onChange={(e) => {
                setNewName(e.target.value);
                setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleAdd();
                }
                if (e.key === "Escape") closeAdd();
              }}
              placeholder="Category name"
              className="h-7 text-xs"
            />
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="h-7 px-2 text-xs"
              onClick={handleAdd}
              disabled={!newName.trim() || busy}
            >
              Add
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              onClick={closeAdd}
            >
              Cancel
            </Button>
          </div>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
      ) : (
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <button
            type="button"
            className="flex items-center gap-1 hover:text-foreground"
            onClick={() => setMode("add")}
          >
            <Plus className="h-3 w-3" />
            New category
          </button>
          {categories.length > 0 && (
            <button
              type="button"
              className="hover:text-foreground"
              aria-expanded={mode === "manage"}
              onClick={() => setMode(mode === "manage" ? "choose" : "manage")}
            >
              {mode === "manage" ? "Done" : "Manage categories"}
            </button>
          )}
        </div>
      )}

      {mode === "manage" && (
        <div className="flex flex-wrap gap-1.5">
          {categories.map((c) => (
            <span
              key={c.id}
              className="flex items-center gap-1 rounded-full bg-muted py-0.5 pl-2.5 pr-1 text-xs"
            >
              {c.name}
              <button
                type="button"
                aria-label={`Delete category ${c.name}`}
                className="rounded-full p-0.5 text-muted-foreground hover:text-destructive"
                disabled={busy}
                onClick={() => handleDelete(c)}
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

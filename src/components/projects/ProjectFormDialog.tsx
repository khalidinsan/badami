import { useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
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
import { Check, Plus, X } from "lucide-react";
import { confirmAction } from "@/lib/confirm";
import { errorText, toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useProjectStore, type ProjectFormData } from "@/stores/projectStore";
import { PROJECT_ICON_COLORS, PROJECT_ICONS, ProjectPlate } from "./ProjectCard";
import { PROJECT_STATUSES } from "./projectStatus";
import type { ProjectRow, ProjectCategoryRow } from "@/types/db";

const ICON_KEYS = Object.keys(PROJECT_ICONS);
const COLORS = Object.entries(PROJECT_ICON_COLORS);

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
        className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-md"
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
  const nameRef = useRef<HTMLInputElement>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (!name.trim()) {
      setError("Give the project a name first.");
      nameRef.current?.focus();
      return;
    }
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
      setError(`${isEdit ? "Couldn't save the project" : "Couldn't create the project"}: ${errorText(err)}`);
    }
  };

  return (
    <form onSubmit={handleSubmit}>
      <DialogHeader>
        <DialogTitle>{isEdit ? "Edit project" : "New project"}</DialogTitle>
        <DialogDescription>
          {isEdit ? "Changes show everywhere this project is used." : "Tasks, pages, servers, and data in one place."}
        </DialogDescription>
      </DialogHeader>

      <div className="mt-4 space-y-4">
        <div className="space-y-2">
          <Label htmlFor="project-name">Name</Label>
          <div className="flex items-center gap-3">
            {/* Shows the icon and colour as they are picked */}
            <ProjectPlate icon={icon} color={color} className="transition-colors" />
            <Input
              ref={nameRef}
              id="project-name"
              placeholder="Project name"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setError(null);
              }}
              aria-invalid={(!!error && !name.trim()) || undefined}
              autoFocus
            />
          </div>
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
          <div className="grid grid-cols-12 gap-0.5">
            {ICON_KEYS.map((key) => {
              const IconComp = PROJECT_ICONS[key];
              return (
                <button
                  key={key}
                  type="button"
                  aria-label={`${key} icon`}
                  aria-pressed={icon === key}
                  className={cn(
                    "flex h-8 items-center justify-center rounded-lg outline-none transition-[background-color,color,transform] duration-150 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring",
                    icon === key
                      ? "bg-blue-soft text-blue-ink"
                      : "text-ink-2 hover:bg-well",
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
          <div className="flex flex-wrap gap-2.5">
            {COLORS.map(([value, background]) => (
              <button
                key={value}
                type="button"
                aria-label={value}
                aria-pressed={color === value}
                className={cn(
                  "grid size-7 place-items-center rounded-full text-white outline-none transition-transform duration-150 hover:scale-110 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card",
                  background,
                )}
                onClick={() => setColor(value)}
              >
                {color === value && <Check className="size-4" strokeWidth={3} />}
              </button>
            ))}
          </div>
        </div>

        {isEdit && (
          <div className="space-y-2">
            <Label htmlFor="project-status">Status</Label>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger id="project-status" className="w-full">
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
        <p role="alert" className="mt-4 rounded-xl bg-danger-soft px-3 py-2 text-xs text-danger-ink">
          {error}
        </p>
      )}

      <DialogFooter className="mt-6">
        <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" loading={saving}>
          {saving ? (isEdit ? "Saving" : "Creating") : isEdit ? "Save changes" : "Create project"}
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
        <SelectTrigger id="project-category" className="w-full">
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
              className="h-8"
            />
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={handleAdd}
              disabled={!newName.trim()}
              loading={busy}
            >
              {busy ? "Adding" : "Add"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={closeAdd}
            >
              Cancel
            </Button>
          </div>
          {error && (
            <p role="alert" className="text-xs text-danger-ink">
              {error}
            </p>
          )}
        </div>
      ) : (
        <div className="flex items-center gap-4 text-xs font-semibold text-blue-ink">
          <button
            type="button"
            className="flex items-center gap-1 hover:underline"
            onClick={() => setMode("add")}
          >
            <Plus className="h-3 w-3" />
            New category
          </button>
          {categories.length > 0 && (
            <button
              type="button"
              className="hover:underline"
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
              className="flex items-center gap-1 rounded-md bg-track py-1 pr-1 pl-2 text-xs font-medium text-ink-2"
            >
              {c.name}
              <button
                type="button"
                aria-label={`Delete category ${c.name}`}
                className="rounded-full p-0.5 text-muted-foreground hover:text-danger-ink"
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

import { useRef, useState, type ReactNode } from "react";
import { Dot } from "@/components/tasks/taskOptions";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFoot,
  DialogForm,
  DialogHead,
  useLeaveGuard,
} from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { showFirstError } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useProjectStore, type ProjectFormData } from "@/stores/projectStore";
import type { ProjectRow } from "@/types/db";
import { CategoryField } from "./CategoryField";
import { ProjectPlate } from "./ProjectCard";
import { ProjectLookPicker } from "./ProjectLookPicker";
import { suggestProjectColor } from "./projectLook";
import { PROJECT_STATUSES } from "./projectStatus";

/** New, or edit when there is a `project`. Mount it to open it. */
export function ProjectFormDialog({
  onClose,
  onSubmit,
  project,
}: {
  onClose: () => void;
  /** Has to reject on failure: the form then stays open with the reason. */
  onSubmit: (data: ProjectFormData) => Promise<unknown>;
  project?: ProjectRow | null;
}) {
  const isEdit = !!project;
  const [first] = useState(() => ({
    name: project?.name ?? "",
    description: project?.description ?? "",
    icon: project?.icon ?? "folder",
    color: project ? (project.color ?? "blue") : suggestProjectColor(useProjectStore.getState().projects),
    category: project?.category ?? "",
    status: project?.status ?? "active",
  }));
  const [values, setValues] = useState(first);
  const set = (patch: Partial<typeof first>) => setValues((v) => ({ ...v, ...patch }));
  const { name, description, icon, color, category, status } = values;
  const [saving, setSaving] = useState(false);
  const [nameMissing, setNameMissing] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const form = useRef<HTMLFormElement>(null);

  const guard = useLeaveGuard({
    dirty: Object.keys(first).some(
      (key) => first[key as keyof typeof first] !== values[key as keyof typeof first],
    ),
    onClose,
  });

  const handleSubmit = async () => {
    if (saving) return;
    if (!name.trim()) {
      setNameMissing(true);
      requestAnimationFrame(() => showFirstError(form.current));
      return;
    }
    setSaving(true);
    setFailure(null);
    try {
      await onSubmit({
        name: name.trim(),
        description: description.trim() || null,
        icon,
        color,
        category: category || null,
        ...(isEdit && { status }),
      });
      onClose();
    } catch (err) {
      setFailure(err);
      setSaving(false);
    }
  };

  const categoryField = (
    <Field label="Category" optional className="flex-1">
      {(control) => (
        <CategoryField
          control={control}
          value={category}
          onChange={(id) => set({ category: id })}
        />
      )}
    </Field>
  );

  return (
    <Dialog open onOpenChange={(open) => !saving && guard.onOpenChange(open)}>
      <DialogContent size="md" stay>
        <DialogForm ref={form} onSubmit={() => void handleSubmit()}>
          <DialogHead
            // Shows the icon and color as they are picked
            lead={
              <ProjectPlate
                key={`${icon} ${color}`}
                icon={icon}
                color={color}
                className={cn((icon !== first.icon || color !== first.color) && "motion-mark")}
              />
            }
            title={isEdit ? "Edit project" : "New project"}
            description={
              isEdit
                ? "Changes show everywhere this project is used."
                : "Tasks, pages, servers, and data in one place."
            }
          />
          <DialogBody className="space-y-4">
            <Field label="Name" error={nameMissing && "Give the project a name first."}>
              {(control) => (
                <Input
                  {...control}
                  autoFocus
                  placeholder="Such as Kopi Shop"
                  value={name}
                  onChange={(e) => {
                    set({ name: e.target.value });
                    setNameMissing(false);
                  }}
                />
              )}
            </Field>
            <Field label="Description" optional>
              {(control) => (
                <Textarea
                  {...control}
                  placeholder="What is it for?"
                  value={description}
                  onChange={(e) => set({ description: e.target.value })}
                  rows={2}
                />
              )}
            </Field>
            <Group label="Icon and color">
              <ProjectLookPicker icon={icon} color={color} onChange={set} />
            </Group>
            {isEdit ? (
              <div className="flex gap-3">
                <Field label="Status" className="flex-1">
                  {(control) => (
                    <Select value={status} onValueChange={(v) => set({ status: v })}>
                      <SelectTrigger {...control} className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {PROJECT_STATUSES.map((s) => (
                          <SelectItem key={s.value} value={s.value}>
                            <Dot className={s.dot} />
                            {s.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </Field>
                {categoryField}
              </div>
            ) : (
              categoryField
            )}
          </DialogBody>
          <NoticeSlot className="px-6 pb-3">
            {failure !== null && (
              <Notice title={isEdit ? "Couldn't save the project" : "Couldn't create the project"}>
                {errorText(failure)}
              </Notice>
            )}
          </NoticeSlot>
          <DialogFoot>
            <Button type="button" variant="ghost" onClick={guard.leave} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" loading={saving}>
              {saving
                ? isEdit
                  ? "Saving"
                  : "Creating"
                : isEdit
                  ? "Save changes"
                  : "Create project"}
            </Button>
          </DialogFoot>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label}>
      <p className="mb-1.5 text-xs leading-4 font-medium text-ink-2">{label}</p>
      {children}
    </div>
  );
}

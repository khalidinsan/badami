import { useState } from "react";
import { Paperclip, SquareCheckBig } from "lucide-react";
import { useQuickProjects } from "@/components/quick-add/projects";
import { QuickLine } from "@/components/quick-add/QuickLine";
import { Button } from "@/components/ui/button";
import type { ShelfItem } from "@/db/queries/shelf";
import { newDraft } from "@/lib/quickAdd/draft";
import { readDraft } from "@/lib/quickAdd/meaning";
import type { Draft, Meaning } from "@/lib/quickAdd/types";
import { goesAlong } from "./shelfText";

/** "Make a task" in the foot of the item, filled in from its title */
export function TaskForm({
  item,
  saving,
  hasNext,
  onSave,
  onCancel,
}: {
  item: ShelfItem;
  saving: boolean;
  hasNext: boolean;
  onSave: (meaning: Meaning) => void;
  onCancel: () => void;
}) {
  const { projects } = useQuickProjects();
  const [draft, setDraft] = useState<Draft>(() => ({ ...newDraft(), line: item.title, destination: "task" }));
  const along = goesAlong(item);

  const save = () => {
    if (saving) return;
    const { meaning } = readDraft(draft, projects);
    // Nothing but a day or a project says what to do with it, not what it is
    onSave({ ...meaning, title: meaning.title || item.title });
  };

  return (
    <div
      role="group"
      aria-label="Make a task"
      className="motion-page min-w-0 flex-1"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }}
    >
      <QuickLine
        autoFocus
        draft={draft}
        onDraft={(change) => setDraft((now) => ({ ...now, ...change }))}
        projects={projects}
        readOnly={saving}
        label="Task"
        placeholder="What needs to be done"
        list="above"
        offer={["date", "project", "priority"]}
        lead={<SquareCheckBig aria-hidden className="size-4 shrink-0 text-blue-ink" />}
        className="h-11 rounded-2xl bg-card px-4 ring-[1.5px] ring-primary"
        chipsClassName="mt-2.5 flex flex-wrap items-center gap-2"
        moreChips={
          along && (
            <span className="flex h-7 items-center gap-1.5 rounded-full bg-track px-3 text-xs font-medium text-ink-2">
              <Paperclip aria-hidden className="size-3.5" />
              {along}
            </span>
          )
        }
        onEnter={save}
      />
      <div className="mt-2.5 flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{hasNext && "The next one opens by itself"}</p>
        <Button variant="ghost" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button onClick={save} loading={saving}>
          {saving ? "Adding task" : "Add task"}
        </Button>
      </div>
    </div>
  );
}

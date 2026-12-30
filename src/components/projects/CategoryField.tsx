import { useState } from "react";
import { Check, ChevronDown, Minus, Pencil, Plus, Tag, Trash2 } from "lucide-react";
import { AnimatePresence } from "framer-motion";
import { SearchField, type FieldControl } from "@/components/ui/field";
import { Collapse, ListRow } from "@/components/ui/motion";
import { Popover, PopoverContent, PopoverRow, PopoverRows, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { confirmAction } from "@/lib/confirm";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useProjectStore } from "@/stores/projectStore";
import type { ProjectCategoryRow } from "@/types/db";

/** Choose a category, and find, create, rename, or delete one in the same list. */
export function CategoryField({
  value,
  onChange,
  control,
}: {
  /** Empty for none */
  value: string;
  onChange: (id: string) => void;
  control: FieldControl;
}) {
  const categories = useProjectStore((s) => s.categories);
  const [open, setOpen] = useState(false);
  const name = categories.find((c) => c.id === value)?.name;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          {...control}
          className={cn(
            "flex h-9 w-full items-center justify-between gap-2 rounded-xl border border-input bg-card px-3 text-left text-sm outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring active:scale-100 aria-expanded:border-ring aria-expanded:ring-1 aria-expanded:ring-ring [&>svg]:aria-expanded:rotate-180",
            !name && "text-muted-foreground",
          )}
        >
          <span className="truncate">{name ?? "No category"}</span>
          <ChevronDown className="size-4 shrink-0 text-ink-2 transition-transform duration-200 ease-out-quint" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="flex w-64 flex-col overflow-hidden p-1.5">
        <CategoryList
          value={value}
          onChoose={(id) => {
            onChange(id);
            setOpen(false);
          }}
          onDeleted={(id) => id === value && onChange("")}
        />
      </PopoverContent>
    </Popover>
  );
}

function CategoryList({
  value,
  onChoose,
  onDeleted,
}: {
  value: string;
  onChoose: (id: string) => void;
  onDeleted: (id: string) => void;
}) {
  const { categories, createCategory } = useProjectStore();
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const name = query.trim();
  const found = categories.filter((c) => c.name.toLowerCase().includes(name.toLowerCase()));
  const isNew = !!name && !categories.some((c) => c.name.toLowerCase() === name.toLowerCase());

  const create = async () => {
    if (creating) return;
    setCreating(true);
    setError(null);
    try {
      onChoose((await createCategory(name)).id);
    } catch (err) {
      setError(errorText(err));
      setCreating(false);
    }
  };

  return (
    <>
      <SearchField
        autoFocus
        value={query}
        onChange={(text) => {
          setQuery(text);
          setError(null);
        }}
        label="Find or create a category"
        placeholder="Find or create"
        maxLength={60}
        className="mb-1.5 shrink-0 [&_input]:rounded-xl [&_input]:text-[13px]"
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          // The field is inside the form of the project
          e.preventDefault();
          e.stopPropagation();
          if (name && found.length > 0) onChoose(found[0].id);
          else if (isNew) void create();
        }}
      />
      <Collapse open={!!error} className="shrink-0">
        <p role="alert" className="px-2.5 pb-1.5 text-xs text-danger-ink">
          {error}
        </p>
      </Collapse>
      <div className="min-h-0 overflow-y-auto">
        <PopoverRows>
          {!name && (
            <PopoverRow icon={Minus} checked={!value} onClick={() => onChoose("")}>
              No category
            </PopoverRow>
          )}
          <AnimatePresence initial={false}>
            {found.map((category) => (
              <ListRow key={category.id}>
                {renaming === category.id ? (
                  <RenameRow category={category} onDone={() => setRenaming(null)} />
                ) : (
                  <CategoryRow
                    category={category}
                    checked={category.id === value}
                    onChoose={() => onChoose(category.id)}
                    onRename={() => setRenaming(category.id)}
                    onDeleted={() => onDeleted(category.id)}
                  />
                )}
              </ListRow>
            ))}
          </AnimatePresence>
          {isNew && (
            <PopoverRow
              icon={Plus}
              keys={found.length === 0 ? "↩" : undefined}
              running={creating}
              onClick={() => void create()}
            >
              {creating ? "Creating" : `Create “${name}”`}
            </PopoverRow>
          )}
        </PopoverRows>
      </div>
    </>
  );
}

const small =
  "grid size-7 place-items-center rounded-full text-ink-2 outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5";

function CategoryRow({
  category,
  checked,
  onChoose,
  onRename,
  onDeleted,
}: {
  category: ProjectCategoryRow;
  checked: boolean;
  onChoose: () => void;
  onRename: () => void;
  onDeleted: () => void;
}) {
  const remove = async () => {
    const { projects, deleteCategory } = useProjectStore.getState();
    const used = projects.filter((p) => p.category === category.id).length;
    const deleted = await confirmAction({
      title: `Delete the category “${category.name}”?`,
      description:
        used === 0
          ? "No project uses it."
          : `${used} ${used === 1 ? "project uses" : "projects use"} it and will have no category.`,
      confirmLabel: "Delete category",
      destructive: true,
      icon: Tag,
      run: () => deleteCategory(category.id),
      runningLabel: "Deleting",
      failedTitle: "Couldn't delete the category",
    });
    if (deleted) onDeleted();
  };
  return (
    <div className="group relative">
      <PopoverRow
        icon={Tag}
        onClick={onChoose}
        aria-pressed={checked}
        className="group-focus-within:pr-17 group-hover:pr-17"
      >
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate">{category.name}</span>
          {checked && <Check className="size-4 text-blue-ink group-focus-within:hidden group-hover:hidden" />}
        </span>
      </PopoverRow>
      <span className="absolute inset-y-0 right-1 z-[2] flex items-center gap-0.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
        <button
          type="button"
          aria-label={`Rename category ${category.name}`}
          className={cn(small, "hover:bg-card hover:text-foreground")}
          onClick={onRename}
        >
          <Pencil />
        </button>
        <button
          type="button"
          aria-label={`Delete category ${category.name}`}
          className={cn(small, "text-danger-ink hover:bg-danger-soft")}
          onClick={() => void remove()}
        >
          <Trash2 />
        </button>
      </span>
    </div>
  );
}

/** Enter or leaving saves, Escape puts the old name back. */
function RenameRow({ category, onDone }: { category: ProjectCategoryRow; onDone: () => void }) {
  const [name, setName] = useState(category.name);
  const [error, setError] = useState<string | null>(null);

  const save = async (leaving: boolean) => {
    const text = name.trim();
    if (text === category.name || (leaving && !text)) return onDone();
    if (!text) return setError("Give the category a name first.");
    try {
      await useProjectStore.getState().renameCategory(category.id, text);
      onDone();
    } catch (err) {
      setError(errorText(err));
    }
  };

  return (
    <div className="px-1 py-0.5">
      <Input
        autoFocus
        value={name}
        aria-label={`New name of ${category.name}`}
        aria-invalid={!!error || undefined}
        maxLength={60}
        className="h-8 rounded-[10px] text-[13px]"
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          setName(e.target.value);
          setError(null);
        }}
        onBlur={() => void save(true)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void save(false);
          }
          if (e.key === "Escape") {
            // Read by the popover too, which stays open for a handled key
            e.preventDefault();
            e.nativeEvent.stopImmediatePropagation();
            onDone();
          }
        }}
      />
      <Collapse open={!!error}>
        <p role="alert" className="px-1.5 pt-1 text-xs text-danger-ink">
          {error}
        </p>
      </Collapse>
    </div>
  );
}

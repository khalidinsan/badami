import { useEffect, useState, useRef, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Filter, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { DatePicker } from "@/components/ui/date-picker";
import type { ProjectRow, LabelRow } from "@/types/db";
import type { TaskSortBy } from "@/types/task";
import type { TaskFilters } from "@/stores/taskStore";
import { dayLabel, PRIORITIES, STATUSES } from "./taskDisplay";

export const SORT_LABELS: Record<TaskSortBy, string> = {
  manual: "Manual",
  due_date: "Due date",
  priority: "Priority",
  title: "Title (A to Z)",
  created_at: "Date created",
};

/** The filters without the ones that are set in the filter popover */
export const withoutPopoverFilters = (filters: TaskFilters): TaskFilters => ({
  hide_completed: filters.hide_completed,
  search: filters.search,
  smart_list: filters.smart_list,
});

export const hasPopoverFilters = (f: TaskFilters) =>
  !!(f.status || f.priority || f.project_id || f.label_id || f.date_from || f.date_to);

interface TaskFiltersBarProps {
  filters: TaskFilters;
  labels: LabelRow[];
  projects: ProjectRow[];
  onFilterChange: (filters: TaskFilters) => void;
}

export function TaskSearch({ filters, onFilterChange }: Pick<TaskFiltersBarProps, "filters" | "onFilterChange">) {
  const [searchInput, setSearchInput] = useState(filters.search ?? "");
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  // The filters can change while the search waits for the user to stop typing
  const latest = useRef({ filters, onFilterChange });
  latest.current = { filters, onFilterChange };

  useEffect(() => () => clearTimeout(debounceRef.current), []);

  useEffect(() => {
    setSearchInput(filters.search ?? "");
  }, [filters.search]);

  const handleSearchChange = (value: string) => {
    setSearchInput(value);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      const { filters, onFilterChange } = latest.current;
      onFilterChange({ ...filters, search: value.trim() ? value : undefined });
    }, 300);
  };

  return (
    <div className="relative">
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <input
        value={searchInput}
        onChange={(e) => handleSearchChange(e.target.value)}
        placeholder="Search tasks"
        aria-label="Search tasks"
        className="elev-card h-[34px] w-48 rounded-full bg-card pr-8 pl-9 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
      />
      {searchInput && (
        <button
          type="button"
          aria-label="Clear search"
          className="absolute top-1/2 right-2 flex size-5 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:bg-track hover:text-foreground"
          onClick={() => handleSearchChange("")}
        >
          <X className="size-3" />
        </button>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      {children}
    </div>
  );
}

export function TaskFiltersBar({ filters, labels, projects, onFilterChange }: TaskFiltersBarProps) {
  const isActive = hasPopoverFilters(filters);

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="data-[state=open]:bg-track">
          <Filter />
          Filter
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={12}
        className="max-h-(--radix-popover-content-available-height) w-72 overflow-y-auto"
      >
        <div className="space-y-4">
          <div className="flex h-5 items-center justify-between">
            <p className="font-display text-[15px] font-semibold">Filter</p>
            {isActive && (
              <button
                type="button"
                onClick={() => onFilterChange(withoutPopoverFilters(filters))}
                className="text-xs font-semibold text-blue-ink hover:underline"
              >
                Clear all
              </button>
            )}
          </div>

          <Field label="Status">
            <Select
              value={filters.status ?? "__all__"}
              onValueChange={(v) => onFilterChange({ ...filters, status: v === "__all__" ? undefined : v })}
            >
              <SelectTrigger size="sm" aria-label="Status" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">All statuses</SelectItem>
                {STATUSES.map((s) => (
                  <SelectItem key={s.value} value={s.value}>
                    {s.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          <Field label="Priority">
            <Select
              value={filters.priority ?? "__all__"}
              onValueChange={(v) => onFilterChange({ ...filters, priority: v === "__all__" ? undefined : v })}
            >
              <SelectTrigger size="sm" aria-label="Priority" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">All priorities</SelectItem>
                {PRIORITIES.map((p) => (
                  <SelectItem key={p.value} value={p.value}>
                    {p.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          {projects.length > 0 && (
            <Field label="Project">
              <Select
                value={filters.project_id ?? "__all__"}
                onValueChange={(v) => onFilterChange({ ...filters, project_id: v === "__all__" ? undefined : v })}
              >
                <SelectTrigger size="sm" aria-label="Project" className="w-full">
                  <SelectValue placeholder="All projects" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all__">All projects</SelectItem>
                  {projects.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}

          {labels.length > 0 && (
            <Field label="Label">
              <div className="flex flex-wrap gap-1.5">
                {labels.map((label) => {
                  const selected = filters.label_id === label.id;
                  return (
                    <button
                      key={label.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => onFilterChange({ ...filters, label_id: selected ? undefined : label.id })}
                      className={cn(
                        "flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
                        selected ? "bg-blue-soft text-blue-ink" : "bg-track text-ink-2 hover:text-foreground",
                      )}
                    >
                      <span className="size-2 rounded-full" style={{ backgroundColor: label.color }} />
                      {label.name}
                    </button>
                  );
                })}
              </div>
            </Field>
          )}

          <Field label="Due between">
            <div className="flex items-center gap-2">
              <DatePicker
                value={filters.date_from ?? null}
                onChange={(date) => onFilterChange({ ...filters, date_from: date ?? undefined })}
                placeholder="From"
                className="min-w-0 flex-1 bg-card"
              />
              <span className="text-xs text-muted-foreground">to</span>
              <DatePicker
                value={filters.date_to ?? null}
                onChange={(date) => onFilterChange({ ...filters, date_to: date ?? undefined })}
                placeholder="To"
                className="min-w-0 flex-1 bg-card"
              />
            </div>
          </Field>
        </div>
      </PopoverContent>
    </Popover>
  );
}

interface ActiveFilterChipsProps extends TaskFiltersBarProps {
  sortBy: TaskSortBy;
  onSortChange: (sortBy: TaskSortBy) => void;
}

/** What narrows or orders the list now. Each chip takes its own part away. */
export function ActiveFilterChips({
  filters,
  labels,
  projects,
  onFilterChange,
  sortBy,
  onSortChange,
}: ActiveFilterChipsProps) {
  const { date_from: from, date_to: to } = filters;
  const chips: { key: string; label: string; remove: () => void }[] = [];
  const add = (key: string, label: string, cleared: Partial<TaskFilters>) =>
    chips.push({ key, label, remove: () => onFilterChange({ ...filters, ...cleared }) });

  if (filters.status) {
    add("status", STATUSES.find((s) => s.value === filters.status)?.label ?? filters.status, { status: undefined });
  }
  if (filters.priority) {
    const label = PRIORITIES.find((p) => p.value === filters.priority)?.label ?? filters.priority;
    add("priority", `Priority: ${label}`, { priority: undefined });
  }
  if (filters.project_id) {
    const name = projects.find((p) => p.id === filters.project_id)?.name ?? "Project";
    add("project", name, { project_id: undefined });
  }
  if (filters.label_id) {
    const name = labels.find((l) => l.id === filters.label_id)?.name ?? "Label";
    add("label", name, { label_id: undefined });
  }
  if (from || to) {
    const label =
      from && to
        ? `Due ${dayLabel(from)} to ${dayLabel(to)}`
        : from
          ? `Due from ${dayLabel(from)}`
          : `Due until ${dayLabel(to!)}`;
    add("dates", label, { date_from: undefined, date_to: undefined });
  }
  if (filters.hide_completed) add("done", "Done hidden", { hide_completed: undefined });
  if (sortBy !== "manual") {
    chips.push({
      key: "sort",
      label: `Sorted by ${SORT_LABELS[sortBy].toLowerCase()}`,
      remove: () => onSortChange("manual"),
    });
  }

  if (chips.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 px-6 pb-3" role="group" aria-label="Active filters">
      <AnimatePresence initial={false} mode="popLayout">
        {chips.map((chip) => (
          <motion.span
            key={chip.key}
            layout
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.9, transition: { duration: 0.12 } }}
            transition={{ type: "spring", stiffness: 420, damping: 34 }}
            className="inline-flex h-7 max-w-64 items-center gap-1 rounded-full bg-blue-soft pr-1 pl-3 text-xs font-semibold text-blue-ink"
          >
            <span className="truncate">{chip.label}</span>
            <button
              type="button"
              aria-label={`Remove: ${chip.label}`}
              onClick={chip.remove}
              className="flex size-5 shrink-0 items-center justify-center rounded-full outline-none hover:bg-primary/15 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-3" />
            </button>
          </motion.span>
        ))}
      </AnimatePresence>
    </div>
  );
}

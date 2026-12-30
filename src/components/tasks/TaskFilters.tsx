import { useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ALargeSmall, CalendarDays, Clock, EyeOff, Filter, Flag, Folder, Hand, X, type LucideIcon } from "lucide-react";
import { ProjectDot } from "@/components/projects/ProjectDot";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { SearchField } from "@/components/ui/field";
import { Collapse, GLIDE } from "@/components/ui/motion";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { watchScrollEdges } from "@/components/ui/scroll-edges";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { ProjectRow, LabelRow } from "@/types/db";
import type { TaskSortBy } from "@/types/task";
import type { TaskFilters } from "@/stores/taskStore";
import { dayLabel, PRIORITIES, STATUSES } from "./taskDisplay";
import { Dot } from "./taskOptions";

export const SORTS: Record<TaskSortBy, { label: string; icon: LucideIcon }> = {
  manual: { label: "Manual", icon: Hand },
  due_date: { label: "Due date", icon: CalendarDays },
  priority: { label: "Priority", icon: Flag },
  title: { label: "Title, A to Z", icon: ALargeSmall },
  created_at: { label: "Date created", icon: Clock },
};

/** The filters without the ones that are set in the filter popover */
export const withoutPopoverFilters = (filters: TaskFilters): TaskFilters => ({
  hide_completed: filters.hide_completed,
  search: filters.search,
  smart_list: filters.smart_list,
});

const countPopoverFilters = (f: TaskFilters) =>
  [f.status, f.priority, f.project_id, f.label_id, f.date_from || f.date_to].filter(Boolean).length;
export const hasPopoverFilters = (f: TaskFilters) => countPopoverFilters(f) > 0;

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
    <SearchField
      value={searchInput}
      onChange={handleSearchChange}
      label="Search tasks"
      className="elev-card w-48 rounded-full [&_input]:h-[34px] [&_input]:border-transparent [&_input]:text-[13px]"
    />
  );
}

function Group({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="space-y-1.5">
      <p className="flex justify-between text-xs text-muted-foreground">
        <span className="font-medium text-ink-2">{label}</span>
        {hint}
      </p>
      {children}
    </div>
  );
}

/** One choice of a few. Pressing it again clears it. */
function Choice({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        "press flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5",
        selected ? "bg-blue-soft text-blue-ink" : "bg-well text-ink-2 hover:bg-track",
      )}
    >
      {children}
    </button>
  );
}

export function TaskFiltersBar({ filters, labels, projects, onFilterChange }: TaskFiltersBarProps) {
  const count = countPopoverFilters(filters);
  const toggle = (key: "status" | "priority" | "label_id", value: string) =>
    onFilterChange({ ...filters, [key]: filters[key] === value ? undefined : value });

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className={cn("aria-expanded:bg-track", count > 0 && "text-blue-ink")}>
          <Filter />
          Filter
          {count > 0 && (
            <span
              key={count}
              aria-label={`${count} on`}
              className="motion-mark grid size-[18px] place-items-center rounded-full bg-primary text-[11px] leading-none font-semibold text-white"
            >
              {count}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-[348px] flex-col overflow-hidden p-0">
        <div className="flex h-12 shrink-0 items-center justify-between px-4 pt-1">
          <p className="font-display text-[15px] font-semibold">Filter</p>
          {count > 0 && (
            <button
              type="button"
              onClick={() => onFilterChange(withoutPopoverFilters(filters))}
              className="rounded-md text-xs font-semibold text-blue-ink outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            >
              Clear all
            </button>
          )}
        </div>
        <div ref={watchScrollEdges} className="scroll-fade min-h-0 overflow-y-auto">
          <div className="space-y-4 px-4 pb-4">
            <Group label="Status">
              <div className="flex flex-wrap gap-1.5">
                {STATUSES.map((s) => (
                  <Choice key={s.value} selected={filters.status === s.value} onClick={() => toggle("status", s.value)}>
                    <Dot className={cn("mx-0", s.dot)} />
                    {s.label}
                  </Choice>
                ))}
              </div>
            </Group>

            <Group label="Priority">
              <div className="flex flex-wrap gap-1.5">
                {PRIORITIES.map(({ value, label, icon: Icon, color }) => (
                  <Choice key={value} selected={filters.priority === value} onClick={() => toggle("priority", value)}>
                    <Icon className={color} />
                    {label}
                  </Choice>
                ))}
              </div>
            </Group>

            {projects.length > 0 && (
              <Group label="Project">
                <Select
                  value={filters.project_id ?? "__all__"}
                  onValueChange={(v) => onFilterChange({ ...filters, project_id: v === "__all__" ? undefined : v })}
                >
                  <SelectTrigger aria-label="Project" className="w-full text-[13px]">
                    <SelectValue placeholder="All projects" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all__">
                      <Folder className="size-4" />
                      All projects
                    </SelectItem>
                    <SelectSeparator />
                    {projects.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        <ProjectDot color={p.color} />
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Group>
            )}

            {labels.length > 0 && (
              <Group label="Label" hint="One at a time">
                <div className="flex flex-wrap gap-1.5">
                  {labels.map((label) => (
                    <Choice
                      key={label.id}
                      selected={filters.label_id === label.id}
                      onClick={() => toggle("label_id", label.id)}
                    >
                      <Dot color={label.color} className="mx-0" />
                      {label.name}
                    </Choice>
                  ))}
                </div>
              </Group>
            )}

            <Group label="Due between">
              <div className="flex items-center gap-2">
                <DatePicker
                  value={filters.date_from ?? null}
                  onChange={(date) => onFilterChange({ ...filters, date_from: date ?? undefined })}
                  placeholder="From"
                  aria-label="Due from"
                  className="min-w-0 flex-1"
                />
                <DatePicker
                  value={filters.date_to ?? null}
                  onChange={(date) => onFilterChange({ ...filters, date_to: date ?? undefined })}
                  placeholder="To"
                  aria-label="Due until"
                  className="min-w-0 flex-1"
                />
              </div>
            </Group>
          </div>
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
  const chips: { key: string; label: string; icon?: ReactNode; remove: () => void }[] = [];
  const add = (key: string, label: string, cleared: Partial<TaskFilters>, icon?: ReactNode) =>
    chips.push({ key, label, icon, remove: () => onFilterChange({ ...filters, ...cleared }) });

  if (filters.status) {
    const status = STATUSES.find((s) => s.value === filters.status);
    add("status", status?.label ?? filters.status, { status: undefined }, <Dot className={cn("mx-0", status?.dot)} />);
  }
  if (filters.priority) {
    const priority = PRIORITIES.find((p) => p.value === filters.priority);
    const name = priority?.value === "none" ? "No priority" : (priority?.label ?? filters.priority);
    add(
      "priority",
      name,
      { priority: undefined },
      priority && <priority.icon className={cn("size-3.5", priority.color)} />,
    );
  }
  if (filters.project_id) {
    const project = projects.find((p) => p.id === filters.project_id);
    add(
      "project",
      project?.name ?? "Project",
      { project_id: undefined },
      project && <ProjectDot color={project.color} className="mx-0" />,
    );
  }
  if (filters.label_id) {
    const label = labels.find((l) => l.id === filters.label_id);
    add(
      "label",
      label?.name ?? "Label",
      { label_id: undefined },
      label && <Dot color={label.color} className="mx-0" />,
    );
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
  if (filters.hide_completed) {
    add("done", "Done hidden", { hide_completed: undefined }, <EyeOff className="size-3.5" />);
  }
  if (sortBy !== "manual") {
    chips.push({
      key: "sort",
      label: `Sorted by ${SORTS[sortBy].label.toLowerCase()}`,
      remove: () => onSortChange("manual"),
    });
  }

  const clearAll = () => {
    onFilterChange({ search: filters.search, smart_list: filters.smart_list });
    if (sortBy !== "manual") onSortChange("manual");
  };

  return (
    <Collapse open={chips.length > 0} className="shrink-0">
      <div className="flex flex-wrap items-center gap-1.5 px-6 pt-0.5 pb-3" role="group" aria-label="Active filters">
        <AnimatePresence initial={false} mode="popLayout">
          {chips.map((chip) => (
            <motion.span
              key={chip.key}
              layout
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9, transition: { duration: 0.12 } }}
              transition={GLIDE}
              className="elev-card inline-flex h-7 max-w-64 items-center gap-1.5 rounded-full bg-card pr-1 pl-3 text-xs font-medium [&>svg]:shrink-0"
            >
              {chip.icon}
              <span className="truncate">{chip.label}</span>
              <button
                type="button"
                aria-label={`Remove: ${chip.label}`}
                onClick={chip.remove}
                className="grid size-5 shrink-0 place-items-center rounded-full text-ink-2 outline-none hover:bg-track hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="size-3" />
              </button>
            </motion.span>
          ))}
          {chips.length > 1 && (
            <motion.button
              key="clear"
              layout
              type="button"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, transition: { duration: 0.12 } }}
              transition={GLIDE}
              onClick={clearAll}
              className="rounded-md px-1.5 text-xs font-semibold text-blue-ink outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            >
              Clear all
            </motion.button>
          )}
        </AnimatePresence>
      </div>
    </Collapse>
  );
}

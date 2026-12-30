import { useState } from "react";
import { DropdownMenu as MenuPrimitive } from "radix-ui";
import { CalendarDays, Check, ChevronRight, Ellipsis, Filter, Inbox, RotateCw, Timer } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { isMacOS } from "@/lib/platform";
import { cn } from "@/lib/utils";
import type { ProjectRow, TaskRow } from "@/types/db";
import { ProjectDot } from "./parts";

export const TEXT_SIZES = [
  { value: "sm", label: "Small", root: "15px", sample: "text-[12px]" },
  { value: "md", label: "Medium", root: "17px", sample: "text-[15px]" },
  { value: "lg", label: "Large", root: "19px", sample: "text-[19px]" },
] as const;

/** `tint` colours the light at the edges of the window, `swatch` is its colour in the menu. */
export const NOTE_COLORS = [
  { value: "default", label: "Blue", tint: "bg-background [--tint:#b3c8ff] [--tint-2:#b9deff] dark:[--tint:#15307f] dark:[--tint-2:#0c3a6b]", swatch: "#dbe7ff" },
  { value: "yellow", label: "Yellow", tint: "bg-[#fdf8ec] [--tint:#ffdc96] dark:bg-[#0f0c08] dark:[--tint:#59420f]", swatch: "#ffeac2" },
  { value: "green", label: "Green", tint: "bg-[#eefaf4] [--tint:#a9ebcc] dark:bg-[#07100e] dark:[--tint:#0f4c39]", swatch: "#cdf3e1" },
  { value: "purple", label: "Purple", tint: "bg-[#f5f1fe] [--tint:#d3c1ff] dark:bg-[#0c0918] dark:[--tint:#3b2682]", swatch: "#e5dbff" },
  { value: "pink", label: "Pink", tint: "bg-[#fef1f5] [--tint:#ffbdd2] dark:bg-[#12080d] dark:[--tint:#621f3e]", swatch: "#ffd9e4" },
  { value: "slate", label: "Slate", tint: "bg-[#f1f4f8] [--tint:#c5d0de] dark:bg-[#0a0d12] dark:[--tint:#2c394b]", swatch: "#d5dde8" },
] as const;

/** Reads `--tint` of the element it is set on, and `--tint-2` for the bottom when there is one */
export const NOTE_LIGHT = {
  backgroundImage:
    "radial-gradient(75% 45% at 88% -4%, var(--tint), transparent 80%), radial-gradient(65% 38% at 12% 106%, color-mix(in srgb, var(--tint-2, var(--tint)) 70%, transparent), transparent 80%)",
};

interface TodayMenuProps {
  tasks: TaskRow[];
  projects: ProjectRow[];
  /** "all", "inbox", or the id of a project */
  filter: string;
  onFilterChange: (filter: string) => void;
  refreshing: boolean;
  onRefresh: () => void;
  onOpenPlanning: () => void;
  /** Left out while the timer runs */
  onStartTimer?: () => void;
  textSize: string;
  onTextSizeChange: (size: string) => void;
  color: string;
  onColorChange: (color: string) => void;
}

export function TodayMenu({
  tasks,
  projects,
  filter,
  onFilterChange,
  refreshing,
  onRefresh,
  onOpenPlanning,
  onStartTimer,
  textSize,
  onTextSizeChange,
  color,
  onColorChange,
}: TodayMenuProps) {
  const [open, setOpen] = useState(false);
  // In place of the menu, because a submenu beside it doesn't fit in a small window
  const [choosingProject, setChoosingProject] = useState(false);

  const counts = new Map<string, number>();
  for (const { project_id } of tasks) {
    const key = project_id ?? "inbox";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const filterName =
    filter === "all" ? "All projects" : filter === "inbox" ? "Inbox" : projects.find((p) => p.id === filter)?.name;

  const filterItem = (value: string, icon: React.ReactNode, name: string, count: number) => (
    <DropdownMenuItem key={value} className="text-xs" onSelect={() => onFilterChange(value)}>
      <span className="flex w-4 shrink-0 justify-center">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {filter === value && <Check className="text-primary" aria-label="Chosen" />}
      <span className="text-muted-foreground tabular-nums">{count}</span>
    </DropdownMenuItem>
  );

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setChoosingProject(false);
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={refreshing ? "Menu, refreshing" : "Menu"}
          title={refreshing ? "Refreshing" : "Menu"}
          className="data-[state=open]:bg-card/70"
        >
          {refreshing ? <RotateCw className="animate-spin" /> : <Ellipsis />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={8} className="w-60 max-w-[calc(100vw-16px)]">
        {choosingProject ? (
          <>
            <DropdownMenuLabel className="text-xs font-semibold text-muted-foreground">Show tasks from</DropdownMenuLabel>
            {filterItem("all", <Filter />, "All projects", tasks.length)}
            {counts.has("inbox") && filterItem("inbox", <Inbox />, "Inbox", counts.get("inbox")!)}
            {projects
              .filter((p) => counts.has(p.id))
              .map((p) => filterItem(p.id, <ProjectDot color={p.color} />, p.name, counts.get(p.id)!))}
          </>
        ) : (
          <>
            <DropdownMenuItem
              className="text-xs"
              aria-label={`Filter by project: ${filterName}`}
              onSelect={(e) => {
                e.preventDefault();
                setChoosingProject(true);
              }}
            >
              <Filter />
              <span className="min-w-0 flex-1 truncate">{filterName}</span>
              <ChevronRight />
            </DropdownMenuItem>
            <DropdownMenuItem className="text-xs" disabled={refreshing} onSelect={onRefresh}>
              <RotateCw />
              {refreshing ? "Refreshing" : "Refresh"}
              <DropdownMenuShortcut>{isMacOS() ? "⌘R" : "Ctrl+R"}</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem className="text-xs" onSelect={onOpenPlanning}>
              <CalendarDays />
              Open Planning
            </DropdownMenuItem>
            {onStartTimer && (
              <DropdownMenuItem className="text-xs" onSelect={onStartTimer}>
                <Timer />
                Start focus without a task
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            {/* These two keep the menu open, to try more than one */}
            <DropdownMenuRadioGroup
              aria-label="Text size"
              value={textSize}
              onValueChange={onTextSizeChange}
              className="flex h-9 items-center gap-0.5 px-2 text-xs"
            >
              <span className="mr-auto text-ink-2">Text size</span>
              {TEXT_SIZES.map((size) => (
                <MenuPrimitive.RadioItem
                  key={size.value}
                  value={size.value}
                  aria-label={size.label}
                  title={size.label}
                  onSelect={(e) => e.preventDefault()}
                  className={cn(
                    "grid size-8 place-items-center rounded-full font-semibold outline-none focus:bg-accent data-[state=checked]:text-blue-ink data-[state=checked]:ring-2 data-[state=checked]:ring-primary data-[state=checked]:ring-inset",
                    size.sample,
                  )}
                >
                  A
                </MenuPrimitive.RadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuRadioGroup
              aria-label="Color"
              value={color}
              onValueChange={onColorChange}
              className="flex h-9 items-center gap-1.5 px-2 text-xs"
            >
              <span className="mr-auto text-ink-2">Color</span>
              {NOTE_COLORS.map((c) => (
                <MenuPrimitive.RadioItem
                  key={c.value}
                  value={c.value}
                  aria-label={c.label}
                  title={c.label}
                  onSelect={(e) => e.preventDefault()}
                  style={{ backgroundColor: c.swatch }}
                  className="size-5 rounded-full inset-ring inset-ring-black/10 outline-offset-1 outline-primary transition-transform duration-150 focus:scale-115 data-[state=checked]:outline-2"
                />
              ))}
            </DropdownMenuRadioGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

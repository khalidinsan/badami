import { DropdownMenu as MenuPrimitive } from "radix-ui";
import { CalendarDays, Check, Ellipsis, Filter, Inbox, LayoutGrid, RotateCw, Timer } from "lucide-react";
import { ProjectDot } from "@/components/projects/ProjectDot";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tip } from "@/components/ui/tooltip";
import type { MenuAction, MenuDef } from "@/components/ui/menu";
import { isMacOS } from "@/lib/platform";
import { cn } from "@/lib/utils";
import type { ProjectRow, TaskRow } from "@/types/db";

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
  const counts = new Map<string, number>();
  for (const { project_id } of tasks) {
    const key = project_id ?? "inbox";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const filterName =
    filter === "all" ? "All projects" : filter === "inbox" ? "No project" : projects.find((p) => p.id === filter)?.name;

  const source = (value: string, icon: MenuAction["icon"], label: string, count: number): MenuAction => ({
    label,
    icon,
    value: String(count),
    checked: filter === value,
    onSelect: () => onFilterChange(value),
  });

  const menu = (): MenuDef => ({
    groups: [
      {
        items: [
          {
            label: "Show tasks from",
            icon: Filter,
            value: filterName,
            // Below 560 px it takes the place of the menu
            groups: [
              {
                items: [
                  source("all", LayoutGrid, "All projects", tasks.length),
                  counts.has("inbox") && source("inbox", Inbox, "No project", counts.get("inbox")!),
                  ...projects
                    .filter((p) => counts.has(p.id))
                    .map((p) => source(p.id, <ProjectDot color={p.color} />, p.name, counts.get(p.id)!)),
                ],
              },
            ],
          },
          {
            label: refreshing ? "Refreshing" : "Refresh",
            icon: RotateCw,
            running: refreshing,
            keys: isMacOS() ? "⌘R" : ["Ctrl", "R"],
            stay: true,
            onSelect: onRefresh,
          },
          { label: "Open Planning", icon: CalendarDays, onSelect: onOpenPlanning },
          onStartTimer && { label: "Start focus without a task", icon: Timer, onSelect: onStartTimer },
        ],
      },
    ],
  });

  return (
    <DropdownMenu>
      <Tip label={refreshing ? "Refreshing" : "Menu"}>
        <DropdownMenuTrigger asChild>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={refreshing ? "Menu, refreshing" : "Menu"}
            className="aria-expanded:bg-card/70"
          >
            {refreshing ? <RotateCw className="animate-spin" /> : <Ellipsis />}
          </Button>
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="end" className="w-[260px]" menu={menu}>
        <DropdownMenuSeparator />
        {/* These two keep the menu open, to try more than one */}
        <DropdownMenuRadioGroup
          aria-label="Text size"
          value={textSize}
          onValueChange={onTextSizeChange}
          className="flex h-10 items-center gap-0.5 px-2.5 text-[13px] font-medium"
        >
          <span className="mr-auto">Text size</span>
          <span className="flex rounded-full bg-track p-0.5">
            {TEXT_SIZES.map((size) => (
              <MenuPrimitive.RadioItem
                key={size.value}
                value={size.value}
                aria-label={size.label}
                onSelect={(e) => e.preventDefault()}
                className={cn(
                  "grid h-7 w-8 place-items-center rounded-full font-semibold text-ink-2 outline-none transition-[background-color,color] duration-150 focus:text-blue-ink data-[state=checked]:elev-card data-[state=checked]:bg-card data-[state=checked]:text-blue-ink",
                  size.sample,
                )}
              >
                A
              </MenuPrimitive.RadioItem>
            ))}
          </span>
        </DropdownMenuRadioGroup>
        <DropdownMenuRadioGroup
          aria-label="Color"
          value={color}
          onValueChange={onColorChange}
          className="flex h-9 items-center gap-1.5 px-2.5 text-[13px] font-medium"
        >
          <span className="mr-auto">Color</span>
          {NOTE_COLORS.map((c) => (
            <MenuPrimitive.RadioItem
              key={c.value}
              value={c.value}
              aria-label={c.label}
              onSelect={(e) => e.preventDefault()}
              style={{ backgroundColor: c.swatch }}
              className="grid size-[22px] place-items-center rounded-full text-[#0b1430] inset-ring inset-ring-black/10 outline-offset-1 outline-primary transition-transform duration-150 focus:scale-115 data-[state=checked]:outline-2"
            >
              {c.value === color && <Check className="motion-mark size-3" strokeWidth={3} />}
            </MenuPrimitive.RadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

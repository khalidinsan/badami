import { Archive, Folder, Inbox } from "lucide-react";
import { ProjectDot } from "@/components/projects/ProjectDot";
import type { MenuAction, MenuGroup } from "@/components/ui/menu";
import { cn } from "@/lib/utils";
import type { ProjectRow } from "@/types/db";
import type { TaskStatus } from "@/types/task";
import { PRIORITIES, STATUSES } from "./taskDisplay";

/** A round dot as wide as an icon, for a status or a label */
export function Dot({ color, className }: { color?: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("mx-1 size-2 shrink-0 rounded-full", className)}
      style={color ? { backgroundColor: color } : undefined}
    />
  );
}

// The rows of every menu in which one of these is chosen. Without `value` nothing is checked,
// such as for many tasks that can differ.

export const statusItems = (value: string | undefined, onSelect: (status: TaskStatus) => void): MenuAction[] =>
  STATUSES.map((s) => ({
    label: s.label,
    icon: <Dot className={s.dot} />,
    ...(value !== undefined && { checked: s.value === value }),
    onSelect: () => onSelect(s.value),
  }));

export const priorityItems = (value: string | undefined, onSelect: (priority: string) => void): MenuAction[] =>
  PRIORITIES.map(({ value: priority, label, icon: Icon, color }) => ({
    label,
    icon: <Icon className={color} />,
    ...(value !== undefined && { checked: priority === value }),
    onSelect: () => onSelect(priority),
  }));

/** `current` is null for a task without a project, and left out for many tasks. */
export function projectGroups(
  projects: ProjectRow[],
  current: string | null | undefined,
  onSelect: (project: ProjectRow | null) => void,
): MenuGroup[] {
  const checked = (id: string | null) => (current === undefined ? {} : { checked: id === current });
  return [
    {
      items: projects
        .filter((p) => p.status === "active" || p.id === current)
        .map((p) => ({
          label: p.name,
          icon: p.status === "active" ? <ProjectDot color={p.color} /> : p.status === "archived" ? Archive : Folder,
          value: p.status === "active" ? undefined : p.status === "archived" ? "Archived" : "Not active",
          ...checked(p.id),
          onSelect: () => onSelect(p),
        })),
    },
    { items: [{ label: "No project", icon: Inbox, ...checked(null), onSelect: () => onSelect(null) }] },
  ];
}

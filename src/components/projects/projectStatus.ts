import type { StatusTone } from "@/components/ui/status-pill";

export const PROJECT_STATUSES: { value: string; label: string; tone: StatusTone; dot: string }[] = [
  { value: "active", label: "Active", tone: "ok", dot: "bg-success" },
  { value: "on_hold", label: "On hold", tone: "slow", dot: "bg-warning" },
  { value: "completed", label: "Completed", tone: "ok", dot: "bg-primary" },
  { value: "archived", label: "Archived", tone: "idle", dot: "bg-muted-foreground/50" },
];

export function projectStatus(value: string) {
  return PROJECT_STATUSES.find((s) => s.value === value) ?? { value, label: value, tone: "idle" as const };
}

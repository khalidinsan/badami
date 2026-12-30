import type { StatusTone } from "@/components/ui/status-pill";

export const PROJECT_STATUSES: { value: string; label: string; tone: StatusTone }[] = [
  { value: "active", label: "Active", tone: "ok" },
  { value: "on_hold", label: "On hold", tone: "slow" },
  { value: "completed", label: "Completed", tone: "ok" },
  { value: "archived", label: "Archived", tone: "idle" },
];

export function projectStatus(value: string) {
  return PROJECT_STATUSES.find((s) => s.value === value) ?? { value, label: value, tone: "idle" as const };
}

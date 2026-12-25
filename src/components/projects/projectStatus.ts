export const PROJECT_STATUSES = [
  { value: "active", label: "Active", dot: "bg-green-500" },
  { value: "on_hold", label: "On hold", dot: "bg-yellow-500" },
  { value: "completed", label: "Completed", dot: "bg-blue-400" },
  { value: "archived", label: "Archived", dot: "bg-gray-400" },
];

export function projectStatus(value: string) {
  return (
    PROJECT_STATUSES.find((s) => s.value === value) ?? { value, label: value, dot: "bg-gray-400" }
  );
}

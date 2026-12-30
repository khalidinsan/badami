import { Skeleton } from "@/components/ui/skeleton";

/** Rows of a task list that is loading for the first time. */
export function RowsSkeleton({ rows, label }: { rows: number; label: string }) {
  return (
    <div role="status" aria-label={label} className="view-state-delayed space-y-2 py-1">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-9 rounded-xl" />
      ))}
    </div>
  );
}

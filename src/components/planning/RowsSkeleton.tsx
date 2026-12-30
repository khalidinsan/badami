import { Skeleton } from "@/components/ui/skeleton";

/** Rows of a task list that is loading for the first time. */
export function RowsSkeleton({ rows, label }: { rows: number; label: string }) {
  return (
    <div role="status" aria-label={label} className="view-state-delayed py-1">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex h-10 items-center gap-3 px-2">
          <Skeleton className="size-[18px] shrink-0 rounded-full" />
          <Skeleton className="h-3 rounded-full" style={{ width: `${[75, 50, 62, 40][i % 4]}%` }} />
        </div>
      ))}
    </div>
  );
}

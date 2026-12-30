import { Skeleton } from "@/components/ui/skeleton";

const WIDTHS = ["w-10", "w-36", "w-20", "w-16", "w-24"];

/** First load of a table, in the shape of its rows */
export function GridSkeleton({ label }: { label: string }) {
  return (
    <div role="status" className="view-state-delayed min-h-0 flex-1 overflow-hidden px-5">
      <span className="sr-only">{label}</span>
      {Array.from({ length: 12 }, (_, row) => (
        <div key={row} className="flex h-[37px] items-center border-b border-border">
          {WIDTHS.map((width) => (
            <div key={width} className="flex-1">
              <Skeleton className={`h-3 ${width}`} />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

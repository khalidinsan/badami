import { cn } from "@/lib/utils";
import type { ProjectRow } from "@/types/db";
import { PROJECT_COLORS } from "./projectLook";

export const projectHex = (color: string | null | undefined) => PROJECT_COLORS[color ?? ""]?.hex ?? "#64748b";

/** A project in a list: a small square in its colour, as wide as an icon with its margin */
export function ProjectDot({ color, className }: Pick<ProjectRow, "color"> & { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "mx-0.5 size-3 shrink-0 rounded-[4px]",
        PROJECT_COLORS[color ?? ""]?.className ?? "bg-muted-foreground",
        className,
      )}
    />
  );
}

import { useSyncExternalStore } from "react";
import { PROJECT_ICON_COLORS } from "@/components/projects/ProjectCard";
import { cn } from "@/lib/utils";
import type { ProjectRow } from "@/types/db";

/** Small text that follows the text size of the window, but never gets below 11 px. */
export const CAPTION = "text-[length:max(11px,0.67rem)] leading-snug";

export const QUICK = { duration: 0.16, ease: "easeOut" } as const;

/** Whether the window matches a media query, such as "(min-width: 560px)". */
export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
  );
}

export function ProjectDot({ color }: Pick<ProjectRow, "color">) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-2 shrink-0 rounded-[3px]",
        PROJECT_ICON_COLORS[color ?? ""] ?? "bg-muted-foreground",
      )}
    />
  );
}

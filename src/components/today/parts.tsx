import { useSyncExternalStore } from "react";
import { CircleAlert, TriangleAlert } from "lucide-react";
import { ProjectDot as Dot } from "@/components/projects/ProjectDot";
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

/** The colour of a project beside small text */
export const ProjectDot = ({ color }: Pick<ProjectRow, "color">) => (
  <Dot color={color} className="mx-0 size-2 rounded-[3px]" />
);

/** What went wrong, at its own place, always with a way on */
export function Problem({
  tone = "danger",
  text,
  actions,
}: {
  tone?: "danger" | "warning";
  text: string;
  actions: { label: string; run: () => void }[];
}) {
  const Icon = tone === "danger" ? CircleAlert : TriangleAlert;
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl px-2.5 py-1.5 text-xs",
        tone === "danger"
          ? "bg-danger-soft text-danger-ink"
          : "bg-warning-soft text-warning-ink",
      )}
    >
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-32 flex-1">{text}</span>
      {actions.map(({ label, run }) => (
        <button
          key={label}
          type="button"
          onClick={run}
          className="rounded-md font-semibold text-blue-ink outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {label}
        </button>
      ))}
    </div>
  );
}

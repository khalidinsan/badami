import type { ProjectRow, ProjectCategoryRow } from "@/types/db";
import { cn } from "@/lib/utils";
import { useAppTabStore } from "@/stores/appTabStore";
import { projectStatus } from "./projectStatus";
import {
  Folder,
  Rocket,
  Lightbulb,
  Target,
  Smartphone,
  Globe,
  Palette,
  BarChart3,
  Wrench,
  FileText,
  Building2,
  Zap,
} from "lucide-react";

export const PROJECT_ICON_COLORS: Record<string, string> = {
  red:    "bg-red-500/15 text-red-600",
  orange: "bg-orange-500/15 text-orange-600",
  yellow: "bg-yellow-500/15 text-yellow-600",
  green:  "bg-green-500/15 text-green-600",
  blue:   "bg-blue-500/15 text-blue-600",
  purple: "bg-purple-500/15 text-purple-600",
  pink:   "bg-pink-500/15 text-pink-600",
  indigo: "bg-indigo-500/15 text-indigo-600",
};

export const PROJECT_ICONS: Record<
  string,
  React.ComponentType<{ className?: string }>
> = {
  folder: Folder,
  rocket: Rocket,
  lightbulb: Lightbulb,
  target: Target,
  smartphone: Smartphone,
  globe: Globe,
  palette: Palette,
  chart: BarChart3,
  wrench: Wrench,
  file: FileText,
  building: Building2,
  zap: Zap,
};

interface ProjectCardProps {
  project: ProjectRow;
  categories: ProjectCategoryRow[];
}

export function ProjectCard({ project, categories }: ProjectCardProps) {
  const iconColor = PROJECT_ICON_COLORS[project.color ?? ""] ?? "bg-muted text-muted-foreground";
  const IconComponent = PROJECT_ICONS[project.icon ?? ""] ?? Folder;
  const categoryName = categories.find((c) => c.id === project.category)?.name;

  // Extract plain text from BlockNote JSON description
  let plainText = "";
  if (project.description) {
    try {
      const blocks = JSON.parse(project.description);
      plainText = Array.isArray(blocks)
        ? blocks
            .map((b: { content?: { text?: string }[] }) =>
              Array.isArray(b.content)
                ? b.content.map((c) => c.text ?? "").join("")
                : "",
            )
            .join(" ")
            .trim()
        : "";
    } catch {
      plainText = project.description;
    }
  }

  const status = projectStatus(project.status);

  return (
    <button
      type="button"
      onClick={() => useAppTabStore.getState().openPath(`/projects/${project.id}`, project.name)}
      className="flex h-full min-h-[88px] w-full cursor-pointer flex-col gap-3 rounded-xl border border-border/60 bg-card p-4 text-left outline-none transition-all hover:border-border/80 hover:shadow-sm focus-visible:ring-2 focus-visible:ring-ring"
    >
      {/* Top row: icon + name + status */}
      <span className="flex w-full items-start gap-3">
        <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", iconColor)}>
          <IconComponent className="h-4 w-4" />
        </span>
        <span className="min-w-0 flex-1 pt-0.5">
          <span className="block truncate text-sm font-semibold leading-tight">{project.name}</span>
          {categoryName && (
            <span className="mt-0.5 block truncate text-[10px] font-medium uppercase tracking-wider text-muted-foreground/70">
              {categoryName}
            </span>
          )}
        </span>
        <span className="flex shrink-0 items-center gap-1.5 pt-0.5">
          <span className={cn("h-1.5 w-1.5 rounded-full", status.dot)} />
          <span className="text-[10px] text-muted-foreground">{status.label}</span>
        </span>
      </span>

      {/* Description — always takes space so cards are uniform height */}
      <span className={cn(
        "line-clamp-2 text-xs leading-relaxed",
        plainText ? "text-muted-foreground/70" : "text-muted-foreground/50 italic",
      )}>
        {plainText || "No description"}
      </span>
    </button>
  );
}

import type { ProjectRow, ProjectCategoryRow } from "@/types/db";
import { cn } from "@/lib/utils";
import { useAppTabStore } from "@/stores/appTabStore";
import { Badge } from "@/components/ui/badge";
import { ProgressBar } from "@/components/ui/progress";
import { StatusPill } from "@/components/ui/status-pill";
import { ActionMenuButton, type MenuAction } from "./ActionMenu";
import { editedAgo } from "./editedAgo";
import { projectStatus } from "./projectStatus";
import type { ProjectSummary } from "./useProjectSummaries";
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

/** The colours a user can give a project, as the background of its plate */
export const PROJECT_ICON_COLORS: Record<string, string> = {
  red: "bg-linear-to-br from-red-400 to-red-600",
  orange: "bg-linear-to-br from-orange-300 to-orange-500",
  yellow: "bg-linear-to-br from-yellow-400 to-yellow-600",
  green: "bg-linear-to-br from-emerald-400 to-emerald-600",
  blue: "bg-lead",
  purple: "bg-linear-to-br from-purple-400 to-purple-600",
  pink: "bg-linear-to-br from-pink-400 to-pink-600",
  indigo: "bg-linear-to-br from-indigo-400 to-indigo-600",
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

/** The icon of a project on its own colour */
export function ProjectPlate({
  icon,
  color,
  className,
}: Pick<ProjectRow, "icon" | "color"> & { className?: string }) {
  const Icon = PROJECT_ICONS[icon ?? ""] ?? Folder;
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-10 shrink-0 place-items-center rounded-xl text-white shadow-[inset_0_1px_0_#ffffff59] [&_svg]:size-[45%]",
        PROJECT_ICON_COLORS[color ?? ""] ?? "bg-linear-to-br from-slate-500 to-slate-700",
        className,
      )}
    >
      <Icon />
    </span>
  );
}

/** The description as text. Older projects have a BlockNote document in it. */
export function projectDescription({ description }: Pick<ProjectRow, "description">): string {
  if (!description) return "";
  try {
    const blocks = JSON.parse(description);
    if (!Array.isArray(blocks)) return "";
    return blocks
      .map((b: { content?: { text?: string }[] }) =>
        Array.isArray(b.content) ? b.content.map((c) => c.text ?? "").join("") : "",
      )
      .join(" ")
      .trim();
  } catch {
    return description;
  }
}

interface ProjectCardProps {
  project: ProjectRow;
  categories: ProjectCategoryRow[];
  /** Missing while it loads */
  summary?: ProjectSummary;
  actions: MenuAction[];
}

export function ProjectCard({ project, categories, summary, actions }: ProjectCardProps) {
  const categoryName = categories.find((c) => c.id === project.category)?.name;
  const description = projectDescription(project);
  const status = projectStatus(project.status);
  const editedAt =
    summary && summary.editedAt > project.updated_at ? summary.editedAt : project.updated_at;

  return (
    <div className="surface-card relative flex h-full min-h-[186px] flex-col p-[18px] transition-[box-shadow,transform] duration-150 ease-out hover:elev-raised has-[h2_button:active]:scale-[0.985]">
      <div className="flex items-start gap-2">
        <ProjectPlate icon={project.icon} color={project.color} />
        <span className="flex-1" />
        {project.status !== "active" && <StatusPill tone={status.tone}>{status.label}</StatusPill>}
        <ActionMenuButton
          label={`Actions for ${project.name}`}
          actions={actions}
          className="relative z-10 -mt-1 -mr-1.5"
        />
      </div>

      <h2 className="mt-3 min-w-0 font-display text-[17px] leading-6 font-semibold">
        {/* Covers the card, so a click anywhere opens the project. */}
        <button
          type="button"
          onClick={() => useAppTabStore.getState().openPath(`/projects/${project.id}`, project.name)}
          className="block w-full truncate text-left outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-ring"
        >
          {project.name}
        </button>
      </h2>
      <p className="truncate text-xs text-muted-foreground">
        {editedAgo(editedAt)}
        {categoryName && `, ${categoryName}`}
      </p>
      {description && <p className="mt-1.5 line-clamp-2 text-[13px] leading-[18px] text-ink-2">{description}</p>}

      {!!summary?.links.length && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {summary.links.map((link) => (
            <Badge key={link} variant="secondary">
              {link}
            </Badge>
          ))}
        </div>
      )}

      {/* At the bottom, so it is on one line across a row of cards */}
      <div className="mt-auto flex items-center gap-3 pt-3.5">
        {summary && summary.tasks > 0 ? (
          <ProgressBar
            value={summary.tasksDone / summary.tasks}
            label={`Tasks done in ${project.name}`}
            className="flex-1"
          />
        ) : (
          <div className="h-1.5 flex-1 rounded-full bg-track" />
        )}
        {summary && (
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {summary.tasks > 0 ? `${summary.tasksDone} of ${summary.tasks} tasks` : "No tasks yet"}
          </span>
        )}
      </div>
    </div>
  );
}

import { useRef, useState } from "react";
import { FolderX } from "lucide-react";
import { ProjectDot } from "@/components/projects/ProjectDot";
import { MenuSearch } from "@/components/ui/menu";
import { PopoverRow, PopoverRows, PopoverSeparator } from "@/components/ui/popover";
import { matchProjects, type QuickProject } from "./projects";

/** How much of the window the picker needs: the field, up to 192 px of rows, and "No project" */
export const projectPickerHeight = (count: number) => 62 + Math.min(Math.max(count, 1) * 34 + 48, 192);

/** A project to choose from a popover. Letters filter, Return takes the first. */
export function ProjectPicker({
  projects,
  value,
  onSelect,
  clearable,
}: {
  projects: QuickProject[];
  value: string | null;
  /** Null for "No project" */
  onSelect: (id: string | null) => void;
  clearable?: boolean;
}) {
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const matches = matchProjects(projects, query);
  return (
    <div ref={root} className="w-60">
      <MenuSearch
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Find a project"
        aria-label="Find a project"
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "ArrowDown") {
            root.current?.querySelector<HTMLElement>("[data-row]")?.focus();
            e.preventDefault();
          }
          if (e.key === "Enter" && !e.repeat && matches.length > 0) {
            e.preventDefault();
            onSelect(matches[0].id);
          }
        }}
      />
      <PopoverRows className="max-h-48 overflow-y-auto">
        {matches.map((project) => (
          <PopoverRow
            key={project.id}
            icon={<ProjectDot color={project.color} className="rounded-full" />}
            checked={project.id === value}
            onClick={() => onSelect(project.id)}
          >
            {project.name}
          </PopoverRow>
        ))}
        {matches.length === 0 && (
          <p role="status" className="truncate px-2.5 py-2 text-[13px] text-muted-foreground">
            {query.trim() ? `No project called “${query.trim()}”` : "No projects yet"}
          </p>
        )}
        {clearable && value && (
          <>
            <PopoverSeparator />
            <PopoverRow icon={FolderX} onClick={() => onSelect(null)}>No project</PopoverRow>
          </>
        )}
      </PopoverRows>
    </div>
  );
}

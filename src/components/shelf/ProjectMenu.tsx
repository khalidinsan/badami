import { useCallback, useEffect, useState } from "react";
import { FilePlus2, Folder, FolderPlus, RotateCcw } from "lucide-react";
import { ProjectDot } from "@/components/projects/ProjectDot";
import { pageIcon } from "@/components/projects/ProjectPagesContext";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { MenuSearch } from "@/components/ui/menu";
import { LoadingState } from "@/components/ui/view-state";
import { getPagesByProject, type PageListItem } from "@/db/queries/pages";
import { useActiveProjects } from "@/hooks/useTasks";
import { errorText } from "@/lib/errors";
import { openTarget } from "@/lib/openTarget";
import type { ProjectRow } from "@/types/db";
import { ButtonKey } from "./ButtonKey";
import { projectsInText } from "./sorting";

export interface PageTarget {
  projectId: string;
  pageId: string | null;
}

/** "Save to a project": the project, then a new page or one that is there already. */
export function ProjectMenu({
  open,
  onOpenChange,
  title,
  text,
  saving,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** Everything the item says, to find a project named in it */
  text: string;
  /** It is being saved now */
  saving: boolean;
  onPick: (target: PageTarget) => void;
}) {
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" loading={saving}>
          <Folder />
          {saving ? "Saving" : "Save to a project"}
          <ButtonKey>P</ButtonKey>
        </Button>
      </DropdownMenuTrigger>
      <Projects title={title} text={text} onPick={onPick} />
    </DropdownMenu>
  );
}

function Projects({ title, text, onPick }: { title: string; text: string; onPick: (target: PageTarget) => void }) {
  const projects = useActiveProjects();
  const [query, setQuery] = useState("");
  const search = query.trim().toLowerCase();
  const found = projects.filter((p) => p.name.toLowerCase().includes(search));
  const suggested = projectsInText(text, found);
  const others = found.filter((p) => !suggested.includes(p));

  const row = (project: ProjectRow) => (
    <DropdownMenuSub key={project.id}>
      <DropdownMenuSubTrigger icon={<ProjectDot color={project.color} />}>{project.name}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-60">
        <Pages projectId={project.id} title={title} onPick={(pageId) => onPick({ projectId: project.id, pageId })} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );

  return (
    <DropdownMenuContent
      align="start"
      side="top"
      className="w-64"
      onCloseAutoFocus={() => setQuery("")}
      header={
        <MenuSearch
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Find a project"
          aria-label="Find a project"
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            const first = e.currentTarget
              .closest("[role=menu]")
              ?.querySelector<HTMLElement>("[data-slot=dropdown-menu-sub-trigger]");
            // The same as Down and then Right: the pages open with the focus in them
            first?.focus();
            first?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
          }}
        />
      }
    >
      {suggested.length > 0 && (
        <DropdownMenuGroup>
          <DropdownMenuLabel>Suggested, from the text</DropdownMenuLabel>
          {suggested.map(row)}
        </DropdownMenuGroup>
      )}
      {others.length > 0 && (
        <DropdownMenuGroup>
          <DropdownMenuLabel>Projects</DropdownMenuLabel>
          {others.map(row)}
        </DropdownMenuGroup>
      )}
      {found.length === 0 && (
        <>
          <DropdownMenuLabel>{projects.length === 0 ? "No projects yet" : "No project has this name"}</DropdownMenuLabel>
          <DropdownMenuItem icon={FolderPlus} onSelect={() => openTarget("/projects?create=1")}>
            New project
          </DropdownMenuItem>
        </>
      )}
    </DropdownMenuContent>
  );
}

function Pages({
  projectId,
  title,
  onPick,
}: {
  projectId: string;
  title: string;
  onPick: (pageId: string | null) => void;
}) {
  const [pages, setPages] = useState<PageListItem[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const load = useCallback(() => {
    setError(null);
    getPagesByProject(projectId).then(setPages, setError);
  }, [projectId]);
  useEffect(load, [load]);

  return (
    <>
      <DropdownMenuLabel>Put it in</DropdownMenuLabel>
      <DropdownMenuItem
        icon={FilePlus2}
        sub={<span className="block truncate">{`Named “${title}”`}</span>}
        onSelect={() => onPick(null)}
      >
        New page
      </DropdownMenuItem>
      {(pages === null || pages.length > 0) && <DropdownMenuSeparator />}
      {error !== null ? (
        <DropdownMenuItem
          icon={RotateCcw}
          sub={errorText(error)}
          onSelect={(e) => {
            e.preventDefault();
            load();
          }}
        >
          Couldn't load the pages. Try again
        </DropdownMenuItem>
      ) : pages === null ? (
        <LoadingState compact label="Loading the pages" />
      ) : (
        pages.map((page) => (
          <DropdownMenuItem key={page.id} icon={pageIcon(page.category)} onSelect={() => onPick(page.id)}>
            {page.title || "Untitled page"}
          </DropdownMenuItem>
        ))
      )}
    </>
  );
}

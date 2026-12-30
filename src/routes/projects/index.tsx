import { createFileRoute } from "@tanstack/react-router";
import { useState, useMemo, useEffect } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Plus, Search, X, Pencil, Archive, ArchiveRestore, Trash2 } from "lucide-react";
import { Art } from "@/components/ui/art";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/ui/page-header";
import { Segmented } from "@/components/ui/segmented";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { ActionContextMenu, type MenuAction } from "@/components/projects/ActionMenu";
import { PageResults, usePageSearch } from "@/components/projects/PageResults";
import { ProjectCard } from "@/components/projects/ProjectCard";
import { ProjectFormDialog } from "@/components/projects/ProjectFormDialog";
import { PROJECT_STATUSES, projectStatus } from "@/components/projects/projectStatus";
import { confirmDeleteProject } from "@/components/projects/confirmDeleteProject";
import { useProjectSummaries } from "@/components/projects/useProjectSummaries";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import { useOpenIntent } from "@/lib/openIntent";
import { useProjectStore } from "@/stores/projectStore";
import type { ProjectRow } from "@/types/db";

export const Route = createFileRoute("/projects/")({
  component: () => null,
});

const STATUS_OPTIONS = [...PROJECT_STATUSES.map(({ value, label }) => ({ value, label })), { value: "__all__", label: "All" }];
const GRID = "relative grid grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] gap-4";
const SPRING = { type: "spring", stiffness: 420, damping: 34 } as const;

export function ProjectsPage() {
  const { projects, categories, loaded, loading, error, loadProjects, createProject, updateProject, setArchived } =
    useProjectStore();
  const summaries = useProjectSummaries();
  // `project` stays set while the dialog closes, so its content doesn't change.
  const [form, setForm] = useState<{ open: boolean; project: ProjectRow | null }>({
    open: false,
    project: null,
  });
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("active");
  const [categoryFilter, setCategoryFilter] = useState("__all__");
  const pageResults = usePageSearch(search);

  const openNewProject = () => setForm({ open: true, project: null });

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  useOpenIntent("projects", (intent) => {
    if (intent.type === "create") openNewProject();
  });

  const filtered = useMemo(() => {
    return projects.filter((p) => {
      const matchesStatus =
        statusFilter === "__all__" || p.status === statusFilter;
      const matchesCategory =
        categoryFilter === "__all__" || p.category === categoryFilter;
      const matchesSearch =
        !search.trim() ||
        p.name.toLowerCase().includes(search.toLowerCase().trim());
      return matchesStatus && matchesCategory && matchesSearch;
    });
  }, [projects, search, statusFilter, categoryFilter]);

  const searching = !!search.trim();
  const hasActiveFilters = searching || statusFilter !== "active" || categoryFilter !== "__all__";
  const pageMatches = pageResults?.pages.length ?? 0;

  const clearFilters = () => {
    setSearch("");
    setStatusFilter("active");
    setCategoryFilter("__all__");
  };

  const showAll = () => {
    clearFilters();
    setStatusFilter("__all__");
  };

  const saveProject = async (data: Parameters<typeof createProject>[0]) => {
    if (form.project) return updateProject(form.project.id, data);
    await createProject(data);
    // Or the new project could be hidden by a filter.
    clearFilters();
  };

  const actionsFor = (project: ProjectRow): MenuAction[] => [
    { label: "Edit", icon: Pencil, run: () => setForm({ open: true, project }) },
    project.status === "archived"
      ? { label: "Restore", icon: ArchiveRestore, run: () => void setArchived(project.id, false) }
      : { label: "Archive", icon: Archive, run: () => void setArchived(project.id, true) },
    { label: "Delete", icon: Trash2, run: () => void confirmDeleteProject(project), destructive: true },
  ];

  const subtitle = !loaded
    ? error && !loading
      ? "Not loaded"
      : "Loading projects"
    : hasActiveFilters
      ? `${filtered.length} of ${projects.length} shown`
      : `${filtered.length} active`;

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Projects"
        subtitle={subtitle}
        actions={
          <Button onClick={openNewProject}>
            <Plus />
            New project
          </Button>
        }
      />

      <div className="flex shrink-0 flex-wrap items-center gap-3 px-6 pt-1.5 pb-4">
        <div className="relative w-[280px] max-w-full">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-ink-2" />
          <input
            placeholder="Search projects and pages"
            aria-label="Search projects and pages"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="elev-card h-[34px] w-full rounded-full bg-card pr-9 pl-10 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
          />
          {search && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => setSearch("")}
              className="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-track hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>

        <Segmented value={statusFilter} onChange={setStatusFilter} options={STATUS_OPTIONS} label="Status" />

        {categories.length > 0 && (
          <Select value={categoryFilter} onValueChange={setCategoryFilter}>
            <SelectTrigger
              aria-label="Category"
              className="elev-card rounded-full border-0 bg-card px-3.5 text-[13px] font-medium text-ink-2 data-[size=default]:h-[34px]"
            >
              <SelectValue placeholder="All categories" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">All categories</SelectItem>
              {categories.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        {hasActiveFilters && (
          <Button variant="ghost" size="sm" onClick={clearFilters}>
            <X />
            Clear
          </Button>
        )}
      </div>

      <div className="min-h-0 flex-1 space-y-6 overflow-auto px-6 pt-0.5 pb-24">
        {!loaded && error && !loading ? (
          <ErrorState title="Couldn't load projects" error={error} onRetry={loadProjects} />
        ) : !loaded ? (
          <div className={GRID} role="status" aria-label="Loading projects">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="surface-card flex h-[186px] flex-col p-[18px]">
                <Skeleton className="size-10 rounded-xl" />
                <Skeleton className="mt-4 h-4 w-1/2" />
                <Skeleton className="mt-2 h-3 w-1/3" />
                <Skeleton className="mt-auto h-1.5 w-full" />
                <div className="mt-3 flex gap-1.5">
                  <Skeleton className="h-5 w-16" />
                  <Skeleton className="h-5 w-20" />
                </div>
              </div>
            ))}
          </div>
        ) : projects.length === 0 ? (
          <EmptyState
            art="projects"
            title="Start your first project"
            description="A project keeps tasks, pages, servers, and data in one place."
            action={
              <Button onClick={openNewProject} size="lg">
                <Plus />
                New project
              </Button>
            }
          />
        ) : (
          <>
            {(filtered.length > 0 || !hasActiveFilters) && (
              <div className={GRID}>
                <AnimatePresence initial={false} mode="popLayout">
                  {filtered.map((p) => {
                    const actions = actionsFor(p);
                    return (
                      <motion.div
                        key={p.id}
                        layout={filtered.length < 100 ? "position" : false}
                        initial={{ opacity: 0, scale: 0.96 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.96 }}
                        transition={SPRING}
                      >
                        <ContextMenu>
                          <ContextMenuTrigger className="block h-full">
                            <ProjectCard
                              project={p}
                              categories={categories}
                              summary={summaries?.get(p.id)}
                              actions={actions}
                            />
                          </ContextMenuTrigger>
                          <ActionContextMenu actions={actions} />
                        </ContextMenu>
                      </motion.div>
                    );
                  })}
                </AnimatePresence>
                {!hasActiveFilters && (
                  <button
                    type="button"
                    onClick={openNewProject}
                    className="group flex min-h-[186px] flex-col items-center justify-center rounded-2xl border-2 border-dashed border-input px-4 py-3 text-center outline-none transition-[background-color,border-color,transform] duration-150 ease-out hover:border-primary/50 hover:bg-card/50 focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.985]"
                  >
                    <Art
                      name="projects"
                      className="size-24 transition-transform duration-150 ease-out group-hover:-translate-y-0.5"
                    />
                    <span className="mt-1 text-sm font-semibold">Start a new project</span>
                    <span className="mt-1 text-xs text-muted-foreground">
                      Tasks, pages, servers, and data in one place
                    </span>
                  </button>
                )}
              </div>
            )}

            {searching && pageResults && <PageResults {...pageResults} />}

            {filtered.length === 0 && hasActiveFilters && pageMatches === 0 && (!searching || pageResults) && (
              <EmptyState
                art={searching ? "searchempty" : "projects"}
                title={
                  searching
                    ? "Nothing found"
                    : statusFilter === "__all__"
                      ? "No projects in this category"
                      : `No ${projectStatus(statusFilter).label.toLowerCase()} projects`
                }
                description={
                  searching
                    ? `No project or page is called "${search.trim()}" here.`
                    : "Your other projects are still there."
                }
                action={
                  <Button onClick={showAll} variant="outline">
                    Show all projects
                  </Button>
                }
              />
            )}
          </>
        )}
      </div>

      <ProjectFormDialog
        open={form.open}
        onOpenChange={(open) => setForm((f) => ({ ...f, open }))}
        onSubmit={saveProject}
        project={form.project}
      />
    </div>
  );
}

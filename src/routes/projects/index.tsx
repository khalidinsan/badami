import { createFileRoute } from "@tanstack/react-router";
import { useState, useMemo, useEffect } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { LayoutGrid, Plus, Tag, X } from "lucide-react";
import { Art } from "@/components/ui/art";
import { SearchField } from "@/components/ui/field";
import { EASE_OUT, GLIDE, SkeletonSwap } from "@/components/ui/motion";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/ui/page-header";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { ActionContextMenu, projectMenu } from "@/components/projects/ActionMenu";
import { PageResults, usePageSearch } from "@/components/projects/PageResults";
import { ProjectCard } from "@/components/projects/ProjectCard";
import { ProjectFormDialog } from "@/components/projects/ProjectFormDialog";
import { PROJECT_STATUSES, projectStatus } from "@/components/projects/projectStatus";
import { confirmDeleteProject } from "@/components/projects/confirmDeleteProject";
import { useProjectSummaries } from "@/components/projects/useProjectSummaries";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import { useOpenIntent } from "@/lib/openIntent";
import { useAppTabStore } from "@/stores/appTabStore";
import { useProjectStore } from "@/stores/projectStore";
import type { ProjectRow } from "@/types/db";

export const Route = createFileRoute("/projects/")({
  component: () => null,
});

const STATUS_OPTIONS = [
  ...PROJECT_STATUSES.map(({ value, label }) => ({ value, label })),
  { value: "__all__", label: "All" },
];
const GRID = "relative grid grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] gap-4";

export function ProjectsPage() {
  const { projects, categories, loaded, loading, error, loadProjects, createProject, updateProject, setArchived } =
    useProjectStore();
  const summaries = useProjectSummaries();
  const [form, setForm] = useState<{ project: ProjectRow | null } | null>(null);
  /** Its card is lit for a moment */
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("active");
  const [categoryFilter, setCategoryFilter] = useState("__all__");
  const pageResults = usePageSearch(search);

  const openNewProject = () => setForm({ project: null });

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  useOpenIntent("projects", (intent) => {
    if (intent.type === "create") openNewProject();
  });

  const filtered = useMemo(() => {
    return projects.filter((p) => {
      const matchesStatus = statusFilter === "__all__" || p.status === statusFilter;
      const matchesCategory = categoryFilter === "__all__" || p.category === categoryFilter;
      const matchesSearch = !search.trim() || p.name.toLowerCase().includes(search.toLowerCase().trim());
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
    if (form?.project) return updateProject(form.project.id, data);
    setCreatedId((await createProject(data)).id);
    // Or the new project could be hidden by a filter.
    clearFilters();
  };

  const menuFor = (project: ProjectRow) => () => {
    const summary = summaries?.get(project.id);
    return projectMenu(project, {
      openTasks: summary && summary.tasks - summary.tasksDone,
      onOpen: () => useAppTabStore.getState().openPath(`/projects/${project.id}`, project.name),
      onEdit: () => setForm({ project }),
      onArchive: () => void setArchived(project.id, project.status !== "archived"),
      onDelete: () => void confirmDeleteProject(project),
    });
  };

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
        <SearchField
          value={search}
          onChange={setSearch}
          label="Search projects and pages"
          className="elev-card w-[280px] max-w-full rounded-full [&_input]:h-[34px] [&_input]:border-transparent [&_input]:text-[13px]"
        />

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
              <SelectItem value="__all__" icon={LayoutGrid}>
                All categories
              </SelectItem>
              <SelectSeparator />
              {categories.map((c) => (
                <SelectItem key={c.id} value={c.id} icon={Tag}>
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
          <ErrorState
            className="surface-card"
            title="Couldn't load projects"
            error={error}
            onRetry={() => void loadProjects()}
          />
        ) : (
          <SkeletonSwap
            loading={!loaded}
            skeleton={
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
            }
          >
            {projects.length === 0 ? (
              <EmptyState
                className="surface-card"
                art="projects"
                title="Start your first project"
                description="A project keeps tasks, pages, servers, and data in one place."
                action={
                  <Button onClick={openNewProject}>
                    <Plus />
                    New project
                  </Button>
                }
              />
            ) : (
              <div className="space-y-6">
                {(filtered.length > 0 || !hasActiveFilters) && (
                  <div className={GRID}>
                    <AnimatePresence initial={false} mode="popLayout">
                      {filtered.map((p) => {
                        const menu = menuFor(p);
                        return (
                          <motion.div
                            key={p.id}
                            layout={filtered.length < 100 ? "position" : false}
                            initial={{ opacity: 0, scale: 0.94 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.16 } }}
                            transition={{ duration: 0.26, ease: EASE_OUT, layout: GLIDE }}
                          >
                            <ContextMenu>
                              <ContextMenuTrigger className="block h-full">
                                <ProjectCard
                                  project={p}
                                  categories={categories}
                                  summary={summaries?.get(p.id)}
                                  menu={menu}
                                  isNew={p.id === createdId}
                                />
                              </ContextMenuTrigger>
                              <ActionContextMenu menu={menu} />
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
                    className="surface-card"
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
                        ? `No project or page is called “${search.trim()}” here.`
                        : "Your other projects are still there."
                    }
                    action={
                      <Button onClick={showAll} variant="secondary">
                        Show all projects
                      </Button>
                    }
                  />
                )}
              </div>
            )}
          </SkeletonSwap>
        )}
      </div>

      {form && <ProjectFormDialog onClose={() => setForm(null)} onSubmit={saveProject} project={form.project} />}
    </div>
  );
}

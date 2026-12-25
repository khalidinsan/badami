import { createFileRoute } from "@tanstack/react-router";
import { useState, useMemo, useEffect } from "react";
import { Plus, Search, X, Pencil, Archive, ArchiveRestore, FolderKanban, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { ProjectCard } from "@/components/projects/ProjectCard";
import { ProjectFormDialog } from "@/components/projects/ProjectFormDialog";
import { PROJECT_STATUSES } from "@/components/projects/projectStatus";
import { confirmDeleteProject } from "@/components/projects/confirmDeleteProject";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import { useOpenIntent } from "@/lib/openIntent";
import { useProjectStore } from "@/stores/projectStore";
import type { ProjectRow } from "@/types/db";

export const Route = createFileRoute("/projects/")({
  component: () => null,
});

const STATUS_OPTIONS = [{ value: "__all__", label: "All statuses" }, ...PROJECT_STATUSES];

export function ProjectsPage() {
  const { projects, categories, loaded, loading, error, loadProjects, createProject, updateProject, setArchived } =
    useProjectStore();
  // `project` stays set while the dialog closes, so its content doesn't change.
  const [form, setForm] = useState<{ open: boolean; project: ProjectRow | null }>({
    open: false,
    project: null,
  });
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("active");
  const [categoryFilter, setCategoryFilter] = useState("__all__");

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

  const hasActiveFilters =
    !!search.trim() || statusFilter !== "active" || categoryFilter !== "__all__";

  const clearFilters = () => {
    setSearch("");
    setStatusFilter("active");
    setCategoryFilter("__all__");
  };

  const showAll = () => {
    clearFilters();
    setStatusFilter("__all__");
  };

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="border-b border-border/50 px-6 py-5">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-bold tracking-tight">Projects</h1>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {!loaded
                ? error && !loading
                  ? "Not loaded"
                  : "Loading..."
                : `${filtered.length}${filtered.length !== projects.length ? ` of ${projects.length}` : ""} project${projects.length !== 1 ? "s" : ""}`}
            </p>
          </div>
          <Button onClick={openNewProject} size="sm">
            <Plus className="mr-1.5 h-4 w-4" />
            New project
          </Button>
        </div>

        {/* Filter toolbar */}
        <div className="mt-4 flex items-center gap-2">
          {/* Search */}
          <div className="relative flex-1">
            <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/40" />
            <Input
              placeholder="Search projects..."
              aria-label="Search projects"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-8 border-0 bg-muted/50 pl-8 text-sm shadow-none focus-visible:ring-1"
            />
            {search && (
              <button
                aria-label="Clear search"
                onClick={() => setSearch("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground/40 hover:text-muted-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger aria-label="Status" className="h-8 w-32 border-0 bg-muted/50 text-xs shadow-none">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STATUS_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value} className="text-xs">
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={categoryFilter} onValueChange={setCategoryFilter}>
            <SelectTrigger aria-label="Category" className="h-8 w-36 border-0 bg-muted/50 text-xs shadow-none">
              <SelectValue placeholder="All categories" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__" className="text-xs">All categories</SelectItem>
              {categories.map((c) => (
                <SelectItem key={c.id} value={c.id} className="text-xs">
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {hasActiveFilters && (
            <button
              onClick={clearFilters}
              className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              <X className="h-3 w-3" />
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-auto p-6">
        {!loaded && error && !loading ? (
          <ErrorState title="Couldn't load projects" error={error} onRetry={loadProjects} />
        ) : !loaded ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="flex gap-3 rounded-xl border border-l-4 border-border/40 p-4">
                <Skeleton className="h-9 w-9 shrink-0 rounded-lg" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-3 w-1/2" />
                  <Skeleton className="h-3 w-full" />
                </div>
              </div>
            ))}
          </div>
        ) : projects.length === 0 ? (
          <EmptyState
            icon={FolderKanban}
            title="No projects yet"
            description="A project keeps notes, tasks, servers and credentials together."
            action={
              <Button onClick={openNewProject} size="sm">
                <Plus className="mr-1.5 h-4 w-4" />
                Create your first project
              </Button>
            }
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={Search}
            title="No projects match"
            action={
              <Button onClick={showAll} size="sm" variant="outline">
                Show all projects
              </Button>
            }
          />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((p) => (
              <ContextMenu key={p.id}>
                <ContextMenuTrigger className="block">
                  <ProjectCard project={p} categories={categories} />
                </ContextMenuTrigger>
                <ContextMenuContent>
                  <ContextMenuItem
                    onClick={() => setForm({ open: true, project: p })}
                  >
                    <Pencil /> Edit
                  </ContextMenuItem>
                  <ContextMenuItem
                    onClick={() => setArchived(p.id, p.status !== "archived")}
                  >
                    {p.status === "archived" ? (
                      <>
                        <ArchiveRestore /> Restore
                      </>
                    ) : (
                      <>
                        <Archive /> Archive
                      </>
                    )}
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem
                    variant="destructive"
                    onClick={() => confirmDeleteProject(p)}
                  >
                    <Trash2 /> Delete
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            ))}
          </div>
        )}
      </div>

      <ProjectFormDialog
        open={form.open}
        onOpenChange={(open) => setForm((f) => ({ ...f, open }))}
        onSubmit={(data) => (form.project ? updateProject(form.project.id, data) : createProject(data))}
        project={form.project}
      />
    </div>
  );
}

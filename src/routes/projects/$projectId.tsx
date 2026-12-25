import {
  createFileRoute,
  Outlet,
  useNavigate,
  useParams,
  useRouter,
} from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FolderKanban, PanelLeft } from "lucide-react";
import { ProjectApiPanel } from "@/components/api/ProjectApiPanel";
import { CredentialList } from "@/components/credentials/CredentialList";
import { ProjectDatabasePanel } from "@/components/database/ProjectDatabasePanel";
import { ProjectSitePanel } from "@/components/local-dev/ProjectSitePanel";
import { ProjectFormDialog } from "@/components/projects/ProjectFormDialog";
import { ProjectPagesContext } from "@/components/projects/ProjectPagesContext";
import { ProjectPageSidebar } from "@/components/projects/ProjectPageSidebar";
import { ProjectTasks, useProjectTasks } from "@/components/projects/ProjectTasks";
import { RenamePageDialog } from "@/components/projects/RenamePageDialog";
import { confirmDeleteProject } from "@/components/projects/confirmDeleteProject";
import { ServerList } from "@/components/server/ServerList";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import * as pageQueries from "@/db/queries/pages";
import type { PageListItem } from "@/db/queries/pages";
import { cancelAutosave, flushAutosave, hasPendingAutosave } from "@/lib/autosave";
import { confirmAction } from "@/lib/confirm";
import { pageContentKey, pageTitleKey, unsavedDraft } from "@/lib/contentDrafts";
import { emitDataChanged, useDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import { isMacOS } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { useAppTabStore } from "@/stores/appTabStore";
import { renameProjectTab, useProjectStore } from "@/stores/projectStore";
import { useProjectView, type ProjectSection } from "@/stores/projectViewStore";
import type { ProjectRow } from "@/types/db";

export const Route = createFileRoute("/projects/$projectId")({
  component: ProjectLayout,
});

const SECTIONS: { value: ProjectSection; label: string }[] = [
  { value: "content", label: "Content" },
  { value: "tasks", label: "Tasks" },
  { value: "servers", label: "Servers" },
  { value: "credentials", label: "Credentials" },
  { value: "api", label: "API" },
  { value: "database", label: "Database" },
  ...(isMacOS() ? [{ value: "local-sites" as const, label: "Local sites" }] : []),
];

function ProjectLayout() {
  // Soft params: avoid "Invariant failed" if match is briefly missing during
  // tab switches (Outlet is also wrapped in an ErrorBoundary).
  const params = useParams({
    from: "/projects/$projectId",
    shouldThrow: false,
  });
  const projectId = params?.projectId;
  const project = useProjectStore((s) => s.projects.find((p) => p.id === projectId));
  const { loaded, loading, error, loadProjects } = useProjectStore();

  useEffect(() => {
    const state = useProjectStore.getState();
    if (!state.loaded && !state.loading) void state.loadProjects();
  }, []);

  if (!projectId) return null;
  if (project) return <ProjectView key={projectId} project={project} />;
  if (!loaded && error && !loading) {
    return <ErrorState title="Couldn't load this project" error={error} onRetry={loadProjects} />;
  }
  if (!loaded) return <LoadingState label="Loading project..." />;
  return (
    <EmptyState
      icon={FolderKanban}
      title="Project not found"
      description="It may have been deleted."
      action={
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            const { closeProjectTabs, openPath } = useAppTabStore.getState();
            closeProjectTabs(projectId);
            openPath("/projects");
          }}
        >
          Back to projects
        </Button>
      }
    />
  );
}

/** The project's pages. `pages` is null until the first load succeeds. */
function usePageList(projectId: string) {
  const [pages, setPages] = useState<PageListItem[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const run = useRef(0);

  const reload = useCallback(async () => {
    const current = ++run.current;
    setError(null);
    try {
      const rows = await pageQueries.getPagesByProject(projectId);
      if (current !== run.current) return;
      // A title that is still being typed or saved is newer than the stored one.
      setPages((shown) =>
        rows.map((row) => {
          const key = pageTitleKey(row.id);
          if (!hasPendingAutosave(key)) return row;
          const title = shown?.find((p) => p.id === row.id)?.title ?? unsavedDraft(key);
          return title === undefined ? row : { ...row, title };
        }),
      );
    } catch (err) {
      console.error("Failed to load pages", err);
      if (current === run.current) setError(err);
    }
  }, [projectId]);

  useEffect(() => {
    void reload();
    return () => {
      run.current++;
    };
  }, [reload]);
  useDataChanged(["pages"], reload);

  const patchPage = useCallback((id: string, patch: Partial<Omit<PageListItem, "id">>) => {
    setPages((rows) => rows?.map((p) => (p.id === id ? { ...p, ...patch } : p)) ?? rows);
  }, []);

  return { pages, error, reload, patchPage };
}

function ProjectView({ project }: { project: ProjectRow }) {
  const projectId = project.id;
  const navigate = useNavigate();
  const router = useRouter();
  const { updateProject, setArchived } = useProjectStore();
  const [{ section, sidebarOpen }, updateView] = useProjectView(projectId);
  const { pages, error: pagesError, reload: reloadPages, patchPage } = usePageList(projectId);
  const projectTasks = useProjectTasks(projectId);
  const [editOpen, setEditOpen] = useState(false);
  const [renamingPage, setRenamingPage] = useState<PageListItem | null>(null);
  const [creatingPage, setCreatingPage] = useState(false);

  // A tab opened from a bare link doesn't know the name yet.
  useEffect(() => renameProjectTab(projectId, "Project", project.name), [projectId, project.name]);

  const handleDelete = async () => {
    if (await confirmDeleteProject(project)) useAppTabStore.getState().openPath("/projects");
  };

  const handleCreatePage = async () => {
    if (creatingPage) return;
    setCreatingPage(true);
    try {
      const page = await pageQueries.createPage({
        project_id: projectId,
        title: "Untitled Page",
        category: "notes",
      });
      emitDataChanged("pages", page.id);
      updateView({ section: "content", pageSearch: "" });
      void navigate({
        to: "/projects/$projectId/pages/$pageId",
        params: { projectId, pageId: page.id },
      });
    } catch (err) {
      toastError("Couldn't create the page", err);
    } finally {
      setCreatingPage(false);
    }
  };

  const handleRenamePage = async (id: string, title: string) => {
    // Otherwise an older title that is still being saved could win.
    await flushAutosave(pageTitleKey(id));
    await pageQueries.updatePage(id, { title });
    cancelAutosave(pageTitleKey(id));
    patchPage(id, { title });
    emitDataChanged("pages", id);
  };

  const deletePage = useCallback(
    async (id: string) => {
      const title = pages?.find((p) => p.id === id)?.title || "Untitled Page";
      const confirmed = await confirmAction({
        title: `Delete "${title}"?`,
        description: "The page and its content will be permanently deleted. This can't be undone.",
        confirmLabel: "Delete page",
        destructive: true,
      });
      if (!confirmed) return;
      const autosaves = [pageContentKey(id), pageTitleKey(id)];
      try {
        // Let a running save finish, so it doesn't fail on a page that is gone.
        await Promise.all(autosaves.map(flushAutosave));
        await pageQueries.deletePage(id);
      } catch (err) {
        toastError("Couldn't delete the page", err);
        return;
      }
      autosaves.forEach(cancelAutosave);
      emitDataChanged("pages", id);
      if (router.state.location.pathname === `/projects/${projectId}/pages/${id}`) {
        void navigate({ to: "/projects/$projectId", params: { projectId } });
      }
    },
    [pages, projectId, navigate, router],
  );

  const pagesContext = useMemo(
    () => ({ pages: pages ?? [], patchPage, deletePage }),
    [pages, patchPage, deletePage],
  );

  const openTaskCount =
    projectTasks.tasks?.filter((t) => t.status !== "done" && t.status !== "cancelled").length ?? 0;

  return (
    <div className="flex h-full">
      <ProjectPageSidebar
        project={project}
        pages={pages}
        error={pagesError}
        onRetry={reloadPages}
        creating={creatingPage}
        onCreatePage={handleCreatePage}
        onRenamePage={setRenamingPage}
        onDeletePage={deletePage}
        onEdit={() => setEditOpen(true)}
        onArchive={() => setArchived(projectId, project.status !== "archived")}
        onDelete={handleDelete}
      />

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Persistent header: project title + section switcher */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border/50 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => updateView((view) => ({ sidebarOpen: !view.sidebarOpen }))}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              aria-label={sidebarOpen ? "Hide pages" : "Show pages"}
              aria-expanded={sidebarOpen}
              title={sidebarOpen ? "Hide pages" : "Show pages"}
            >
              <PanelLeft className="h-4 w-4" />
            </button>
            <h1 className="truncate text-xl font-bold tracking-tight">{project.name}</h1>
          </div>
          <div className="flex shrink-0 items-center gap-0.5 rounded-lg border border-border/60 bg-muted/40 p-0.5">
            {SECTIONS.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                aria-pressed={section === value}
                onClick={() => updateView({ section: value })}
                className={cn(
                  "flex h-7 items-center rounded-md px-3 text-xs font-medium transition-all",
                  section === value
                    ? "bg-background shadow-sm text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
                {value === "tasks" && openTaskCount > 0 && (
                  <span className="ml-1.5 rounded-full bg-primary/15 px-1.5 py-px text-[10px] font-semibold text-primary">
                    {openTaskCount}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>

        {/* Stays mounted, so undo history survives a look at another section. */}
        <div className={cn("min-h-0 flex-1", section !== "content" && "hidden")}>
          <ProjectPagesContext.Provider value={pagesContext}>
            <Outlet />
          </ProjectPagesContext.Provider>
        </div>

        {section !== "content" && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {section === "tasks" && <ProjectTasks projectId={projectId} {...projectTasks} />}
            {section === "servers" && <ServerList projectId={projectId} />}
            {section === "credentials" && <CredentialList projectId={projectId} />}
            {section === "api" && <ProjectApiPanel projectId={projectId} />}
            {section === "database" && <ProjectDatabasePanel projectId={projectId} />}
            {section === "local-sites" && <ProjectSitePanel projectId={projectId} />}
          </div>
        )}
      </div>

      <ProjectFormDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        onSubmit={(data) => updateProject(projectId, data)}
        project={project}
      />

      {renamingPage && (
        <RenamePageDialog
          page={renamingPage}
          onRename={handleRenamePage}
          onClose={() => setRenamingPage(null)}
        />
      )}
    </div>
  );
}

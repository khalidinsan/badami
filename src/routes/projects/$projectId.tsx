import { createFileRoute, Outlet, useNavigate, useParams } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence } from "framer-motion";
import { ArrowLeft, FileText, PanelLeft } from "lucide-react";
import { ProjectApiPanel } from "@/components/api/ProjectApiPanel";
import { CredentialList } from "@/components/credentials/CredentialList";
import { ProjectDatabasePanel } from "@/components/database/ProjectDatabasePanel";
import { ProjectSitePanel } from "@/components/local-dev/ProjectSitePanel";
import { DocumentSkeleton } from "@/components/projects/DocumentCard";
import { ProjectFormDialog } from "@/components/projects/ProjectFormDialog";
import { ProjectPagesContext } from "@/components/projects/ProjectPagesContext";
import { ProjectPageSidebar } from "@/components/projects/ProjectPageSidebar";
import { ProjectTasks, useProjectTasks } from "@/components/projects/ProjectTasks";
import { confirmDeleteProject } from "@/components/projects/confirmDeleteProject";
import { PROJECT_SECTIONS } from "@/components/projects/projectSections";
import { ServerList } from "@/components/server/ServerList";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { Tip } from "@/components/ui/tooltip";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import * as pageQueries from "@/db/queries/pages";
import type { PageListItem } from "@/db/queries/pages";
import { hasPendingAutosave } from "@/lib/autosave";
import { confirmAction } from "@/lib/confirm";
import { pageTitleKey, unsavedDraft } from "@/lib/contentDrafts";
import { useShowing } from "@/lib/currentView";
import { emitDataChanged, useDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import { changePage, deletePage as removePage } from "@/lib/projectPages";
import { cn } from "@/lib/utils";
import { useAppTabStore } from "@/stores/appTabStore";
import { renameProjectTab, useProjectStore } from "@/stores/projectStore";
import { useMakeRoom } from "@/hooks/useMakeRoom";
import { useProjectView } from "@/stores/projectViewStore";
import type { ProjectRow } from "@/types/db";

export const Route = createFileRoute("/projects/$projectId")({
  component: ProjectLayout,
});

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
    return (
      <div className="grid h-full place-items-center p-6">
        <ErrorState
          className="surface-card w-full max-w-lg"
          title="Couldn't load this project"
          error={error}
          onRetry={() => void loadProjects()}
        />
      </div>
    );
  }
  if (!loaded) return <ProjectSkeleton />;
  return (
    <div className="grid h-full place-items-center p-6">
      <EmptyState
        className="surface-card w-full max-w-lg"
        art="searchempty"
        title="This project no longer exists"
        description="It was deleted, here or on another device."
        action={
          <Button
            variant="secondary"
            onClick={() => {
              const { closeProjectTabs, openPath } = useAppTabStore.getState();
              closeProjectTabs(projectId);
              openPath("/projects");
            }}
          >
            <ArrowLeft />
            Back to projects
          </Button>
        }
      />
    </div>
  );
}

function ProjectSkeleton() {
  return (
    <div className="flex h-full flex-col">
      <div className="flex min-h-14 flex-col justify-center gap-2 px-6">
        <Skeleton className="h-4 w-44" />
        <Skeleton className="h-3 w-24" />
      </div>
      <div className="flex min-h-0 flex-1 gap-4 px-6 pt-1 pb-5">
        <div className="surface-card w-56 shrink-0 space-y-4 p-4">
          <Skeleton className="h-8 w-4/5" />
          {[70, 55, 80, 60, 65].map((width) => (
            <Skeleton key={width} className="h-4" style={{ width: `${width}%` }} />
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <DocumentSkeleton label="Loading project" />
        </div>
      </div>
    </div>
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
  const { updateProject, setArchived } = useProjectStore();
  const [{ section, sidebarOpen, sidebarWidth }, updateView] = useProjectView(projectId);
  const contentRef = useMakeRoom<HTMLDivElement>(sidebarOpen, sidebarWidth + 16);
  const sectionLabel = PROJECT_SECTIONS.find((s) => s.value === section)?.label;
  const pageId = useParams({ from: "/projects/$projectId/pages/$pageId", shouldThrow: false })?.pageId;
  useShowing({
    kind: "project",
    id: projectId,
    title: project.name,
    details: { section: sectionLabel },
  });
  const { pages, error: pagesError, reload: reloadPages, patchPage } = usePageList(projectId);
  const projectTasks = useProjectTasks(projectId);
  const [editOpen, setEditOpen] = useState(false);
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
        title: "Untitled page",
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
    await changePage({ id, project_id: projectId }, { title });
    patchPage(id, { title });
  };

  const deletePage = useCallback(
    async (id: string) => {
      const title = pages?.find((p) => p.id === id)?.title || "Untitled page";
      await confirmAction({
        title: `Delete the page “${title}”?`,
        description: "Its text and images are gone for good.",
        confirmLabel: "Delete page",
        destructive: true,
        icon: FileText,
        run: () => removePage({ id, project_id: projectId }),
        runningLabel: "Deleting",
        failedTitle: "Couldn't delete the page",
      });
    },
    [pages, projectId],
  );

  const createPageRef = useRef(handleCreatePage);
  createPageRef.current = handleCreatePage;
  const createPage = useCallback(() => void createPageRef.current(), []);
  const isNew = pages?.length === 0 && projectTasks.tasks?.length === 0;

  const pagesContext = useMemo(
    () => ({ pages: pages ?? [], patchPage, deletePage, createPage, creating: creatingPage, isNew }),
    [pages, patchPage, deletePage, createPage, creatingPage, isNew],
  );

  const openTaskCount = projectTasks.tasks?.filter((t) => t.status !== "done" && t.status !== "cancelled").length ?? 0;

  const onOverview = section === "content" && !pageId;
  const title = onOverview
    ? project.name
    : section === "content"
      ? pages?.find((p) => p.id === pageId)?.title || "Page"
      : sectionLabel;

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title={title}
        subtitle={onOverview ? "Overview" : project.name}
        actions={
          <Tip label={sidebarOpen ? "Hide pages" : "Show pages"}>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => updateView((view) => ({ sidebarOpen: !view.sidebarOpen }))}
              aria-label={sidebarOpen ? "Hide pages" : "Show pages"}
              aria-expanded={sidebarOpen}
            >
              <PanelLeft />
            </Button>
          </Tip>
        }
      />
      {/* The sidebar has these too, so this is only for when it is hidden. */}
      {!sidebarOpen && (
        <div className="shrink-0 overflow-x-auto px-6 pt-1 pb-3">
          <Segmented
            value={section}
            onChange={(value) => updateView({ section: value })}
            options={PROJECT_SECTIONS.map(({ value, label }) => ({
              value,
              label:
                value === "tasks" && openTaskCount > 0 ? (
                  <>
                    {label}
                    <span className="text-[11px] font-semibold text-muted-foreground">{openTaskCount}</span>
                  </>
                ) : (
                  label
                ),
            }))}
            label="Project section"
          />
        </div>
      )}

      <div className="relative flex min-h-0 flex-1 gap-4 px-6 pt-1 pb-5">
        <AnimatePresence initial={false} mode="popLayout">
          {sidebarOpen && (
            <ProjectPageSidebar
              key="sidebar"
              project={project}
              pages={pages}
              pageId={pageId}
              openTaskCount={openTaskCount}
              error={pagesError}
              onRetry={reloadPages}
              creating={creatingPage}
              onCreatePage={createPage}
              onRenamePage={handleRenamePage}
              onDeletePage={deletePage}
              onEdit={() => setEditOpen(true)}
              onArchive={() => setArchived(projectId, project.status !== "archived")}
              onDelete={handleDelete}
            />
          )}
        </AnimatePresence>

        <div ref={contentRef} className="flex min-w-0 flex-1">
          {/* Stays mounted, so undo history survives a look at another section. */}
          <div className={cn("min-w-0 flex-1", section !== "content" && "hidden")}>
            <ProjectPagesContext.Provider value={pagesContext}>
              <Outlet />
            </ProjectPagesContext.Provider>
          </div>

          {section !== "content" && (
            <div
              key={section}
              className={cn(
                "motion-page flex min-w-0 flex-1 flex-col overflow-hidden",
                // The other sections bring their own cards and the space around them.
                section === "tasks" ? "surface-card" : cn("-mr-6 -mb-5", sidebarOpen ? "-ml-4" : "-ml-6"),
              )}
            >
              {section === "tasks" && <ProjectTasks projectId={projectId} {...projectTasks} />}
              {section === "servers" && <ServerList projectId={projectId} />}
              {section === "credentials" && <CredentialList projectId={projectId} />}
              {section === "api" && <ProjectApiPanel projectId={projectId} />}
              {section === "database" && <ProjectDatabasePanel projectId={projectId} />}
              {section === "local-sites" && <ProjectSitePanel projectId={projectId} />}
            </div>
          )}
        </div>
      </div>

      {editOpen && (
        <ProjectFormDialog
          onClose={() => setEditOpen(false)}
          onSubmit={(data) => updateProject(projectId, data)}
          project={project}
        />
      )}
    </div>
  );
}

import { createFileRoute, useParams } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { BlockNoteEditor } from "@/components/editor/BlockNoteEditor";
import {
  DocumentCard,
  DocumentMessage,
  DocumentSkeleton,
} from "@/components/projects/DocumentCard";
import { editedAgo } from "@/components/projects/editedAgo";
import { projectDescription } from "@/components/projects/ProjectCard";
import { useProjectPages } from "@/components/projects/ProjectPagesContext";
import { SaveStatus } from "@/components/projects/SaveStatus";
import { projectStatus } from "@/components/projects/projectStatus";
import { Art } from "@/components/ui/art";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/ui/status-pill";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import * as projectQueries from "@/db/queries/projects";
import { useSavedContent } from "@/hooks/useSavedContent";
import { projectContentKey } from "@/lib/contentDrafts";
import { emitDataChanged } from "@/lib/dataEvents";
import { useProjectStore } from "@/stores/projectStore";
import { useSavedScroll } from "@/stores/projectViewStore";

export const Route = createFileRoute("/projects/$projectId/")({
  component: ProjectOverview,
});

function ProjectOverview() {
  const params = useParams({
    from: "/projects/$projectId/",
    shouldThrow: false,
  });
  if (!params) return null;
  return <OverviewEditor key={params.projectId} projectId={params.projectId} />;
}

function OverviewEditor({ projectId }: { projectId: string }) {
  const { isNew, createPage, creating } = useProjectPages();
  const shown = useProjectStore((s) => s.projects.find((p) => p.id === projectId));
  const { state, autosave, reload } = useSavedContent({
    autosaveKey: projectContentKey(projectId),
    what: "the project notes",
    kind: "projects",
    fetch: () => projectQueries.getProjectById(projectId),
    save: async (content) => {
      await projectQueries.updateProject(projectId, { content });
      emitDataChanged("projects", projectId);
    },
  });
  const scroll = useSavedScroll(`project:${projectId}`, state.status === "ready");

  if (state.status === "loading") return <DocumentSkeleton label="Loading notes" />;
  if (state.status === "error") {
    return (
      <DocumentMessage>
        <ErrorState title="Couldn't load the project notes" error={state.error} onRetry={reload} />
      </DocumentMessage>
    );
  }
  if (state.status === "missing") {
    return (
      <DocumentMessage>
        <EmptyState
          art="searchempty"
          title="This project no longer exists"
          description="It was deleted, here or on another device."
        />
      </DocumentMessage>
    );
  }

  // The name and description are edited elsewhere, so the loaded row can be older.
  const project = shown ?? state.row;
  const description = projectDescription(project);
  const status = projectStatus(project.status);

  return (
    <DocumentCard
      scroll={scroll}
      meta={
        <>
          <StatusPill tone={status.tone}>{status.label}</StatusPill>
          <SaveStatus autosaves={[autosave]} idle={editedAgo(state.row.updated_at)} />
        </>
      }
    >
      <div className="px-14 pb-3">
        <h2 className="font-display text-[34px] leading-[42px] font-bold break-words">
          {project.name}
        </h2>
        {description && (
          <p className="mt-1.5 text-sm whitespace-pre-wrap text-muted-foreground">{description}</p>
        )}
        {isNew && !state.content && autosave.status === "idle" && (
          <div className="motion-page mt-5 flex items-center gap-5 rounded-2xl bg-well px-5 py-4">
            <Art name="projects" className="size-24" />
            <div className="min-w-0 space-y-1">
              <p className="font-display text-[17px] font-semibold">This project is empty</p>
              <p className="text-[13px] text-ink-2">
                Start with a page for a brief or meeting notes. Quick notes can go right below.
              </p>
              <Button className="mt-2" onClick={createPage} loading={creating}>
                <Plus />
                {creating ? "Adding page" : "Add the first page"}
              </Button>
            </div>
          </div>
        )}
      </div>
      <BlockNoteEditor
        key={state.revision}
        initialContent={state.content}
        onChange={autosave.schedule}
        toolbar
      />
    </DocumentCard>
  );
}

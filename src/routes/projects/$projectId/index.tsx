import { createFileRoute, useParams } from "@tanstack/react-router";
import { BlockNoteEditor } from "@/components/editor/BlockNoteEditor";
import { SaveStatus } from "@/components/projects/SaveStatus";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import * as projectQueries from "@/db/queries/projects";
import { useSavedContent } from "@/hooks/useSavedContent";
import { projectContentKey } from "@/lib/contentDrafts";
import { emitDataChanged } from "@/lib/dataEvents";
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

  if (state.status === "loading") return <LoadingState label="Loading notes..." />;
  if (state.status === "error") {
    return <ErrorState title="Couldn't load the project notes" error={state.error} onRetry={reload} />;
  }
  if (state.status === "missing") return <EmptyState title="This project no longer exists" />;

  return (
    <div {...scroll} className="h-full overflow-auto">
      <SaveStatus
        autosaves={[autosave]}
        className="sticky top-0 z-10 h-7 justify-end bg-background/80 px-8 backdrop-blur-sm"
      />
      <div className="pb-2">
        <BlockNoteEditor
          key={state.revision}
          initialContent={state.content}
          onChange={autosave.schedule}
        />
      </div>
    </div>
  );
}

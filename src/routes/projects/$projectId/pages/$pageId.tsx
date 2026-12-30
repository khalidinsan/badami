import { createFileRoute, Link, useParams } from "@tanstack/react-router";
import { useState } from "react";
import { ArrowLeft, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SavedMark, useFlash } from "@/components/ui/motion";
import { Tip } from "@/components/ui/tooltip";
import { ValueMenu } from "@/components/tasks/PropertyRow";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import { BlockNoteEditor } from "@/components/editor/BlockNoteEditor";
import { TitleField } from "@/components/editor/TitleField";
import {
  DocumentCard,
  DocumentMessage,
  DocumentSkeleton,
} from "@/components/projects/DocumentCard";
import { editedAgo } from "@/components/projects/editedAgo";
import { PAGE_CATEGORIES, useProjectPages } from "@/components/projects/ProjectPagesContext";
import { SaveStatus } from "@/components/projects/SaveStatus";
import * as pageQueries from "@/db/queries/pages";
import { useSavedContent } from "@/hooks/useSavedContent";
import { pageContentKey, pageTitleKey, useDraftAutosave } from "@/lib/contentDrafts";
import { useShowing } from "@/lib/currentView";
import { emitDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import { useProjectStore } from "@/stores/projectStore";
import { useSavedScroll } from "@/stores/projectViewStore";

export const Route = createFileRoute("/projects/$projectId/pages/$pageId")({
  component: PageDetail,
});

function PageDetail() {
  const params = useParams({
    from: "/projects/$projectId/pages/$pageId",
    shouldThrow: false,
  });
  if (!params) return null;
  // One editor per page: nothing of page A can reach page B.
  return <PageEditor key={params.pageId} pageId={params.pageId} projectId={params.projectId} />;
}

function PageEditor({ projectId, pageId }: { projectId: string; pageId: string }) {
  const { pages, patchPage, deletePage } = useProjectPages();
  const [deleting, setDeleting] = useState(false);
  const [categorySaved, flashCategory] = useFlash();
  const projectName = useProjectStore((s) => s.projects.find((p) => p.id === projectId)?.name);

  const title = pages.find((p) => p.id === pageId)?.title;
  useShowing(title === undefined ? null : { kind: "page", id: pageId, title });

  const { state, autosave, reload } = useSavedContent({
    autosaveKey: pageContentKey(pageId),
    what: "the page",
    kind: "pages",
    fetch: () => pageQueries.getPageById(pageId),
    save: async (content) => {
      await pageQueries.updatePage(pageId, { content });
      emitDataChanged("pages", pageId);
    },
  });
  const titleAutosave = useDraftAutosave(pageTitleKey(pageId), "the page title", async (title) => {
    await pageQueries.updatePage(pageId, { title: title.trim() || "Untitled page" });
    emitDataChanged("pages", pageId);
  });
  const scroll = useSavedScroll(`page:${pageId}`, state.status === "ready");

  if (state.status === "loading") return <DocumentSkeleton label="Loading page" />;
  if (state.status === "error") {
    return (
      <DocumentMessage>
        <ErrorState title="Couldn't load this page" error={state.error} onRetry={reload} />
      </DocumentMessage>
    );
  }
  if (state.status === "missing") {
    return (
      <DocumentMessage>
        <EmptyState
          art="searchempty"
          title="This page no longer exists"
          description="It was deleted, here or on another device."
          action={
            <Button variant="secondary" asChild>
              <Link to="/projects/$projectId" params={{ projectId }}>
                <ArrowLeft />
                Back to {projectName ?? "the project"}
              </Link>
            </Button>
          }
        />
      </DocumentMessage>
    );
  }

  const page = pages.find((p) => p.id === pageId) ?? state.row;

  const category =
    PAGE_CATEGORIES.find((c) => c.value === (page.category ?? "notes")) ?? PAGE_CATEGORIES[4];

  const handleCategoryChange = async (category: string) => {
    patchPage(pageId, { category });
    try {
      await pageQueries.updatePage(pageId, { category });
      emitDataChanged("pages", pageId);
      flashCategory();
    } catch (err) {
      patchPage(pageId, { category: page.category });
      toastError("Couldn't change the category", err);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    await deletePage(pageId);
    setDeleting(false);
  };

  return (
    <DocumentCard
      scroll={scroll}
      meta={
        <>
          <ValueMenu
            look="chip"
            arrow
            label={`Page category: ${category.label}`}
            className="h-6 rounded-md bg-almond-soft px-2 font-semibold text-almond-ink hover:bg-almond-soft hover:brightness-95 aria-expanded:bg-almond-soft [&>svg]:text-almond-ink [&>svg]:opacity-100"
            groups={() => [
              {
                items: PAGE_CATEGORIES.map((c) => ({
                  label: c.label,
                  icon: c.icon,
                  checked: c === category,
                  onSelect: () => void handleCategoryChange(c.value),
                })),
              },
            ]}
          >
            {category.label}
          </ValueMenu>
          {categorySaved && <SavedMark saved />}
          <SaveStatus
            autosaves={[titleAutosave, autosave]}
            idle={editedAgo(state.row.updated_at)}
            className="flex-1"
          />
          <Tip label="Delete page">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Delete page"
              className="hover:bg-danger-soft hover:text-danger-ink"
              onClick={handleDelete}
              disabled={deleting}
            >
              <Trash2 />
            </Button>
          </Tip>
        </>
      }
    >
      <TitleField
        value={page.title}
        onChange={(title) => {
          patchPage(pageId, { title });
          titleAutosave.schedule(title);
        }}
        onBlur={() => {
          if (!page.title.trim()) patchPage(pageId, { title: "Untitled page" });
        }}
        label="Page title"
        placeholder="Untitled page"
        className="mb-2 px-14 text-[30px] leading-10 @2xl:text-[40px] @2xl:leading-[52px]"
      />
      <BlockNoteEditor
        key={state.revision}
        initialContent={state.content}
        onChange={autosave.schedule}
        toolbar
      />
    </DocumentCard>
  );
}

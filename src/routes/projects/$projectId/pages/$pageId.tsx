import { createFileRoute, Link, useParams } from "@tanstack/react-router";
import { useState } from "react";
import { FileText, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import { BlockNoteEditor } from "@/components/editor/BlockNoteEditor";
import { TitleField } from "@/components/editor/TitleField";
import { DocumentCard, DocumentMessage, DocumentSkeleton } from "@/components/projects/DocumentCard";
import { editedAgo } from "@/components/projects/editedAgo";
import { PAGE_CATEGORIES, useProjectPages } from "@/components/projects/ProjectPagesContext";
import { SaveStatus } from "@/components/projects/SaveStatus";
import * as pageQueries from "@/db/queries/pages";
import { useSavedContent } from "@/hooks/useSavedContent";
import { pageContentKey, pageTitleKey, useDraftAutosave } from "@/lib/contentDrafts";
import { useShowing } from "@/lib/currentView";
import { emitDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import { useSavedScroll } from "@/stores/projectViewStore";

export const Route = createFileRoute(
  "/projects/$projectId/pages/$pageId",
)({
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
    await pageQueries.updatePage(pageId, { title: title.trim() || "Untitled Page" });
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
          icon={FileText}
          title="Page not found"
          description="It may have been deleted."
          action={
            <Button variant="outline" asChild>
              <Link to="/projects/$projectId" params={{ projectId }}>
                Back to overview
              </Link>
            </Button>
          }
        />
      </DocumentMessage>
    );
  }

  const page = pages.find((p) => p.id === pageId) ?? state.row;

  const handleCategoryChange = async (category: string) => {
    patchPage(pageId, { category });
    try {
      await pageQueries.updatePage(pageId, { category });
      emitDataChanged("pages", pageId);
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
          <Select value={page.category ?? "notes"} onValueChange={handleCategoryChange}>
            <SelectTrigger
              aria-label="Page category"
              className="shrink-0 gap-1 rounded-md border-0 bg-almond-soft px-2 py-0 text-xs font-semibold text-almond-ink data-[size=default]:h-6 dark:bg-almond-soft dark:hover:bg-almond-soft [&_svg:not([class*='text-'])]:text-almond-ink"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PAGE_CATEGORIES.map((cat) => (
                <SelectItem key={cat.value} value={cat.value}>
                  {cat.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <SaveStatus
            autosaves={[titleAutosave, autosave]}
            idle={editedAgo(state.row.updated_at)}
            className="flex-1"
          />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Delete page"
            title="Delete page"
            className="hover:bg-danger-soft hover:text-danger-ink"
            onClick={handleDelete}
            disabled={deleting}
          >
            <Trash2 />
          </Button>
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
          if (!page.title.trim()) patchPage(pageId, { title: "Untitled Page" });
        }}
        label="Page title"
        placeholder="Untitled Page"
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

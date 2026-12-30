import { createFileRoute, Link, useParams } from "@tanstack/react-router";
import { useState } from "react";
import { FileText, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import { BlockNoteEditor } from "@/components/editor/BlockNoteEditor";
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

  if (state.status === "loading") return <LoadingState label="Loading page..." />;
  if (state.status === "error") {
    return <ErrorState title="Couldn't load this page" error={state.error} onRetry={reload} />;
  }
  if (state.status === "missing") {
    return (
      <EmptyState
        icon={FileText}
        title="Page not found"
        description="It may have been deleted."
        action={
          <Button size="sm" variant="outline" asChild>
            <Link to="/projects/$projectId" params={{ projectId }}>
              Back to overview
            </Link>
          </Button>
        }
      />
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
    <div {...scroll} className="h-full overflow-auto">
      {/* Sticky header */}
      <div className="sticky top-0 z-10 flex items-center gap-3 border-b border-border/50 bg-background/80 px-8 py-3 backdrop-blur-sm">
        <Input
          value={page.title}
          onChange={(e) => {
            patchPage(pageId, { title: e.target.value });
            titleAutosave.schedule(e.target.value);
          }}
          onBlur={() => {
            if (!page.title.trim()) patchPage(pageId, { title: "Untitled Page" });
          }}
          aria-label="Page title"
          className="min-w-0 flex-1 border-none bg-transparent px-0 text-xl font-bold tracking-tight shadow-none placeholder:text-muted-foreground/40 focus-visible:ring-0"
          placeholder="Untitled Page"
        />
        <SaveStatus autosaves={[titleAutosave, autosave]} />
        <Select value={page.category ?? "notes"} onValueChange={handleCategoryChange}>
          <SelectTrigger
            aria-label="Page category"
            className="h-7 w-28 shrink-0 rounded-full border-border/50 text-[11px] font-medium"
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
        <Button
          variant="ghost"
          size="icon"
          aria-label="Delete page"
          className="h-7 w-7 shrink-0 text-muted-foreground/50 hover:text-destructive"
          onClick={handleDelete}
          disabled={deleting}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>

      {/* Full-width editor */}
      <div className="py-2">
        <BlockNoteEditor
          key={state.revision}
          initialContent={state.content}
          onChange={autosave.schedule}
        />
      </div>
    </div>
  );
}

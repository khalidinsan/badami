import { useEffect, useState } from "react";
import { FileText } from "lucide-react";
import { searchPages } from "@/db/queries/pages";
import { useAppTabStore } from "@/stores/appTabStore";
import { editedAgo } from "./editedAgo";

const LIMIT = 8;
type Result = Awaited<ReturnType<typeof searchPages>>;

/** Pages whose title matches, from every project. Null while there is no answer yet. */
export function usePageSearch(search: string) {
  const query = search.trim();
  const [answer, setAnswer] = useState<{ query: string; result: Result | null } | null>(null);

  useEffect(() => {
    if (!query) return;
    let current = true;
    const timer = setTimeout(() => {
      searchPages({ search: query, limit: LIMIT, offset: 0 }).then(
        (result) => current && setAnswer({ query, result }),
        (err) => {
          console.error("Failed to search pages", err);
          if (current) setAnswer({ query, result: null });
        },
      );
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query]);

  if (!query || !answer) return null;
  return { failed: answer.result === null, pages: answer.result?.pages ?? [], total: answer.result?.total ?? 0 };
}

export function PageResults({ failed, pages, total }: NonNullable<ReturnType<typeof usePageSearch>>) {
  if (failed) {
    return (
      <p role="alert" className="text-[13px] text-danger-ink">
        Couldn't search the pages. Change the search to try again.
      </p>
    );
  }
  if (pages.length === 0) return null;
  return (
    <section aria-label="Pages" className="space-y-2.5">
      <h2 className="font-display text-[17px] font-semibold">Pages</h2>
      <ul className="surface-card p-1.5">
        {pages.map((page) => (
          <li key={page.id}>
            <button
              type="button"
              onClick={() =>
                useAppTabStore
                  .getState()
                  .openPath(`/projects/${page.project_id}/pages/${page.id}`, page.project)
              }
              className="flex h-10 w-full items-center gap-3 rounded-xl px-3 text-left outline-none transition-colors hover:bg-well focus-visible:ring-2 focus-visible:ring-ring"
            >
              <FileText className="size-4 shrink-0 text-ink-2" />
              <span className="min-w-0 truncate text-sm font-medium">{page.title || "Untitled Page"}</span>
              <span className="min-w-0 truncate text-xs text-muted-foreground">{page.project}</span>
              <span className="ml-auto shrink-0 text-xs text-muted-foreground">{editedAgo(page.updated_at)}</span>
            </button>
          </li>
        ))}
      </ul>
      {total > pages.length && (
        <p className="text-xs text-muted-foreground">
          {total - pages.length} more. Type more of the title to find them.
        </p>
      )}
    </section>
  );
}

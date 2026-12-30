import { useEffect, useState } from "react";
import { searchPages } from "@/db/queries/pages";
import { useAppTabStore } from "@/stores/appTabStore";
import { FailedLine } from "./FailedLine";
import { pageIcon } from "./ProjectPagesContext";
import { editedAgo } from "./editedAgo";

const LIMIT = 8;
type Result = Awaited<ReturnType<typeof searchPages>>;

/** Pages whose title matches, from every project. Null while there is no answer yet. */
export function usePageSearch(search: string) {
  const query = search.trim();
  const [attempt, setAttempt] = useState(0);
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
  }, [query, attempt]);

  if (!query || !answer) return null;
  return {
    retry: () => setAttempt((n) => n + 1),
    failed: answer.result === null,
    pages: answer.result?.pages ?? [],
    total: answer.result?.total ?? 0,
  };
}

export function PageResults({ failed, retry, pages, total }: NonNullable<ReturnType<typeof usePageSearch>>) {
  if (failed) {
    return <FailedLine text="Couldn't search the pages" onRetry={retry} className="surface-card" />;
  }
  if (pages.length === 0) return null;
  return (
    <section aria-label="Pages" className="surface-card motion-page p-1.5">
      <div className="flex items-center justify-between px-3 pt-2 pb-1">
        <h2 className="font-display text-[15px] font-semibold">Pages</h2>
        <span className="text-xs text-muted-foreground tabular-nums">{total}</span>
      </div>
      <ul>
        {pages.map((page) => {
          const Icon = pageIcon(page.category);
          return (
            <li key={page.id}>
              <button
                type="button"
                onClick={() =>
                  useAppTabStore.getState().openPath(`/projects/${page.project_id}/pages/${page.id}`, page.project)
                }
                className="flex h-12 w-full items-center gap-3 rounded-xl px-3 text-left outline-none transition-colors hover:bg-well focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Icon className="size-4 shrink-0 text-ink-2" />
                <span className="min-w-0">
                  <span className="block truncate text-[13px] font-medium">{page.title || "Untitled page"}</span>
                  <span className="block truncate text-xs text-muted-foreground">{page.project}</span>
                </span>
                <span className="ml-auto shrink-0 text-xs text-muted-foreground">{editedAgo(page.updated_at)}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {total > pages.length && (
        <p className="px-3 pt-1 pb-2 text-xs text-muted-foreground">
          {total - pages.length} more. Type more of the title to find them.
        </p>
      )}
    </section>
  );
}

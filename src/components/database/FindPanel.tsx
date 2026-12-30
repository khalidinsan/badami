import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  replaceAll,
  replaceNext,
  search,
  SearchQuery,
  selectMatches,
  setSearchQuery,
} from "@codemirror/search";
import { runScopeHandlers, type EditorView, type Panel } from "@codemirror/view";
import { ArrowDown, ArrowUp, ChevronRight } from "lucide-react";
import { CloseButton } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

const MAX_COUNTED = 999;

/** How many matches there are, and which one is selected. Null when the pattern makes no sense. */
function countMatches(view: EditorView, query: SearchQuery): { total: number; at: number } | null {
  if (!query.valid) return query.search ? null : { total: 0, at: 0 };
  const { from, to } = view.state.selection.main;
  const cursor = query.getCursor(view.state);
  let total = 0;
  let at = 0;
  for (let next = cursor.next(); !next.done && total < MAX_COUNTED; next = cursor.next()) {
    total++;
    if (next.value.from === from && next.value.to === to) at = total;
  }
  return { total, at };
}

/** Find and replace of the query editor, in the look of the app. */
export const findPanel = search({
  createPanel(view): Panel {
    const dom = document.createElement("div");
    dom.className = "dark";
    const root = createRoot(dom);
    const render = () => root.render(<FindPanel view={view} query={getSearchQuery(view.state)} />);
    render();
    return {
      dom,
      update: (update) => {
        const changed = update.transactions.some((tr) => tr.effects.some((e) => e.is(setSearchQuery)));
        if (changed || update.docChanged || update.selectionSet) render();
      },
      // Not while React renders
      destroy: () => setTimeout(() => root.unmount()),
    };
  },
});

const FIELD =
  "h-9 w-full min-w-0 rounded-xl border border-white/15 bg-[#0e1730] px-3 font-mono text-[13px] text-foreground outline-none placeholder:font-sans placeholder:text-muted-foreground focus:border-ring focus:ring-1 focus:ring-ring";
const ROUND =
  "press grid size-8 shrink-0 place-items-center rounded-full text-ink-2 outline-none hover:bg-white/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4";
const WORD =
  "press h-8 shrink-0 rounded-full px-3 text-[13px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring";

function FindPanel({ view, query }: { view: EditorView; query: SearchQuery }) {
  const [replacing, setReplacing] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => field.current?.select(), []);
  useEffect(() => field.current?.focus(), []);

  const change = (patch: Partial<Pick<SearchQuery, "search" | "replace" | "caseSensitive" | "regexp" | "wholeWord">>) => {
    const { search: text, replace, caseSensitive, regexp, wholeWord } = query;
    view.dispatch({
      effects: setSearchQuery.of(
        new SearchQuery({ search: text, replace, caseSensitive, regexp, wholeWord, ...patch }),
      ),
    });
  };
  const matches = countMatches(view, query);
  const total = matches?.total ?? 0;
  const count = !query.search
    ? ""
    : matches === null
      ? "Not a valid pattern"
      : total === 0
        ? "No match"
        : `${matches.at || "–"} of ${total === MAX_COUNTED ? `${MAX_COUNTED}+` : total}`;

  const option = (
    key: "caseSensitive" | "regexp" | "wholeWord",
    mark: string,
    label: string,
  ) => (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={query[key]}
      onClick={() => change({ [key]: !query[key] })}
      className={cn(
        "press h-7 min-w-7 rounded-lg px-1.5 text-xs font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring",
        query[key] ? "bg-blue-soft text-blue-ink" : "text-ink-2 hover:bg-white/10",
      )}
    >
      {mark}
    </button>
  );

  return (
    <div
      role="search"
      aria-label="Find in the query"
      className="motion-page mx-3 mt-1 mr-[76px] mb-3 flex max-w-[620px] items-start gap-1.5 rounded-2xl border border-white/10 bg-[#18243f] p-2 text-foreground"
      onKeyDown={(e) => {
        if (runScopeHandlers(view, e.nativeEvent, "search-panel")) e.preventDefault();
      }}
    >
      <button
        type="button"
        className={ROUND}
        aria-label={replacing ? "Hide replace" : "Show replace"}
        aria-expanded={replacing}
        onClick={() => setReplacing(!replacing)}
      >
        <ChevronRight className={cn("transition-transform duration-200", replacing && "rotate-90")} />
      </button>
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <div className="relative min-w-48 flex-1">
            <input
              ref={field}
              // CodeMirror focuses it when find is opened again
              main-field="true"
              aria-label="Find"
              placeholder="Find"
              autoComplete="off"
              spellCheck={false}
              value={query.search}
              onChange={(e) => change({ search: e.target.value })}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                e.preventDefault();
                (e.shiftKey ? findPrevious : findNext)(view);
              }}
              className={cn(FIELD, "pr-[184px]")}
            />
            <span className="absolute inset-y-0 right-1 flex items-center gap-0.5">
              <span role="status" className="pr-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                {count}
              </span>
              {option("caseSensitive", "Aa", "Match case")}
              {option("regexp", ".*", "Use a pattern")}
              {option("wholeWord", "W", "Whole words")}
            </span>
          </div>
          <button type="button" className={ROUND} aria-label="Previous match" onClick={() => findPrevious(view)}>
            <ArrowUp />
          </button>
          <button type="button" className={ROUND} aria-label="Next match" onClick={() => findNext(view)}>
            <ArrowDown />
          </button>
          <button
            type="button"
            className={cn(WORD, "text-ink-2 hover:bg-white/10 hover:text-foreground")}
            onClick={() => {
              selectMatches(view);
              view.focus();
            }}
          >
            Select all
          </button>
        </div>
        {replacing && (
          <div className="motion-page flex flex-wrap items-center gap-1">
            <input
              aria-label="Replace with"
              placeholder="Replace with"
              autoComplete="off"
              spellCheck={false}
              value={query.replace}
              onChange={(e) => change({ replace: e.target.value })}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                e.preventDefault();
                replaceNext(view);
              }}
              className={cn(FIELD, "min-w-48 flex-1")}
            />
            <button type="button" className={cn(WORD, "bg-blue-soft text-blue-ink")} onClick={() => replaceNext(view)}>
              Replace
            </button>
            <button type="button" className={cn(WORD, "bg-blue-soft text-blue-ink")} onClick={() => replaceAll(view)}>
              Replace all
            </button>
          </div>
        )}
      </div>
      <CloseButton
        label="Close find"
        className="mt-px bg-white/10"
        onClick={() => {
          closeSearchPanel(view);
          view.focus();
        }}
      />
    </div>
  );
}

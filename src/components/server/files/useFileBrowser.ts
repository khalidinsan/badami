import { useCallback, useMemo, useRef, useState } from "react";
import { baseName, isSessionLost, joinRemotePath, parentPath } from "@/lib/remoteFiles";
import type { FileEntry } from "@/types/server";
import { NOTHING, selectOnly, type Selection } from "./selection";

/** A folder in the history, as it looked when it was left */
interface Visit {
  path: string;
  scroll: number;
  selection: Selection;
}

/** Where the list has to scroll to. A new object for each time it has to. */
export interface Arrival {
  scroll?: number;
  /** Bring this entry into view */
  reveal?: string;
}

interface Now {
  path: string;
  entries: FileEntry[] | null;
  selection: Selection;
  opening: string | null;
}

/** What is left of a selection when some entries are gone */
function keepExisting(selection: Selection, entries: FileEntry[]): Selection {
  if (selection.paths.size === 0) return selection;
  const existing = new Set(entries.map((e) => e.path));
  const paths = [...selection.paths].filter((path) => existing.has(path));
  return paths.length === selection.paths.size ? selection : { ...selection, paths: new Set(paths) };
}

/**
 * The folder on screen, how the user got there, and what is selected in it.
 *
 * Answers can arrive in another order than they were asked for. Only the folder
 * that was chosen last is shown, and an older listing never replaces a newer one.
 */
export function useFileBrowser(startPath: string, list: (path: string) => Promise<FileEntry[]>) {
  const [path, setPath] = useState(startPath);
  /** Null until a folder has been listed */
  const [entries, setEntries] = useState<FileEntry[] | null>(null);
  /** The folder that is loading. The old one stays on screen until it's here. */
  const [opening, setOpening] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [arrival, setArrival] = useState<Arrival>({});
  const [selection, setSelectionState] = useState(NOTHING);
  const [trail, setTrail] = useState({ at: 0, length: 1 });

  // Always current, also between renders
  const now = useRef<Now>({ path: startPath, entries: null, selection: NOTHING, opening: null });
  /** Written by the list */
  const scroll = useRef(0);
  const visits = useRef<Visit[]>([{ path: startPath, scroll: 0, selection: NOTHING }]);
  const at = useRef(0);
  const requests = useRef({
    last: 0,
    /** The request that is on screen */
    shown: 0,
    /** The request for another folder, 0 when there is none */
    opening: 0,
    refresh: 0,
    /** Where in the history the running request leads */
    target: null as number | null,
    /** Something changed while a folder was loading, so its listing may be too old */
    stale: false,
  });

  const setSelection = useCallback((next: Selection) => {
    now.current.selection = next;
    setSelectionState(next);
  }, []);

  const refresh = useCallback(async () => {
    const r = requests.current;
    if (r.opening) {
      r.stale = true;
      return;
    }
    const request = ++r.last;
    const folder = now.current.path;
    r.refresh = request;
    setRefreshing(true);
    try {
      const result = await list(folder);
      if (now.current.path !== folder || request < r.shown) return;
      r.shown = request;
      now.current.entries = result;
      setEntries(result);
      setSelection(keepExisting(now.current.selection, result));
    } finally {
      if (r.refresh === request) setRefreshing(false);
    }
  }, [list, setSelection]);

  /**
   * Show a folder. Rejects when it can't be opened, and stays where it was.
   * False when the user moved on before it was here.
   */
  const go = useCallback(
    async (target: string, view: Omit<Visit, "path"> & { reveal?: string }, arrive: () => void) => {
      const r = requests.current;
      const request = ++r.last;
      r.opening = request;
      now.current.opening = target;
      setOpening(target);
      try {
        const result = await list(target);
        if (r.opening !== request) return false;
        visits.current[at.current] = {
          path: now.current.path,
          scroll: scroll.current,
          selection: now.current.selection,
        };
        arrive();
        r.shown = request;
        scroll.current = view.scroll;
        const selection = keepExisting(view.selection, result);
        now.current = { path: target, entries: result, selection, opening: null };
        setPath(target);
        setEntries(result);
        setSelectionState(selection);
        setArrival({ scroll: view.scroll, reveal: view.reveal });
        setTrail({ at: at.current, length: visits.current.length });
        return true;
      } catch (err) {
        if (r.opening !== request) return false;
        throw err;
      } finally {
        if (r.opening === request) {
          r.opening = 0;
          r.target = null;
          now.current.opening = null;
          setOpening(null);
          const { stale } = r;
          r.stale = false;
          if (stale) void refresh().catch(() => {});
        }
      }
    },
    [list, refresh],
  );

  /** Open a folder. `select` is a path in it to select and show. */
  const navigateTo = useCallback(
    (target: string, select?: string): Promise<boolean> => {
      requests.current.target = null;
      const again = target === now.current.path;
      const view = select
        ? { scroll: 0, selection: selectOnly(select), reveal: select }
        : again
          ? { scroll: scroll.current, selection: now.current.selection }
          : { scroll: 0, selection: NOTHING };
      return go(target, view, () => {
        if (again) return;
        visits.current = [...visits.current.slice(0, at.current + 1), { path: target, ...view }];
        at.current++;
      });
    },
    [go],
  );

  /** Go back (-1) or forward (1) in the history. */
  const travel = useCallback(
    async (by: -1 | 1): Promise<boolean> => {
      const r = requests.current;
      // Pressed again while loading: one step further
      const target = (r.target ?? at.current) + by;
      const visit = visits.current[target];
      if (!visit) return false;
      r.target = target;
      try {
        return await go(visit.path, visit, () => {
          at.current = target;
        });
      } catch (err) {
        if (!isSessionLost(err)) {
          // It's gone, so don't offer it again.
          visits.current = visits.current.filter((v) => v !== visit);
          if (target < at.current) at.current--;
          setTrail({ at: at.current, length: visits.current.length });
        }
        throw err;
      }
    },
    [go],
  );

  /** Select an entry and bring it into view, also when it's only in the next listing. */
  const reveal = useCallback(
    (entry: string) => {
      setSelection(selectOnly(entry));
      setArrival({ reveal: entry });
    },
    [setSelection],
  );

  const navigateUp = useCallback(() => {
    const { path: from } = now.current;
    return navigateTo(parentPath(from), from === "/" ? undefined : joinRemotePath(parentPath(from), baseName(from)));
  }, [navigateTo]);

  /**
   * Show a folder without a new step in the history, or the nearest one above
   * it that opens. Resolves to why the folder itself couldn't be opened.
   */
  const openNearest = useCallback(
    async (wanted: string): Promise<{ path: string; reason: unknown } | null> => {
      let reason: unknown = null;
      for (let folder = wanted; ; folder = parentPath(folder)) {
        const same = folder === now.current.path;
        const view = same
          ? { scroll: scroll.current, selection: now.current.selection }
          : { scroll: 0, selection: NOTHING };
        try {
          await go(folder, view, () => {
            visits.current[at.current] = { path: folder, ...view };
          });
          return folder === wanted ? null : { path: folder, reason };
        } catch (err) {
          if (folder === "/" || isSessionLost(err)) throw err;
          reason ??= err;
        }
      }
    },
    [go],
  );

  return useMemo(
    () => ({
      path,
      entries,
      opening,
      refreshing,
      arrival,
      selection,
      setSelection,
      scroll,
      now,
      canGoBack: trail.at > 0,
      canGoForward: trail.at < trail.length - 1,
      navigateTo,
      navigateUp,
      travel,
      reveal,
      refresh,
      openNearest,
    }),
    [path, entries, opening, refreshing, arrival, selection, setSelection, trail, navigateTo, navigateUp, travel, reveal, refresh, openNearest],
  );
}

export type FileBrowser = ReturnType<typeof useFileBrowser>;

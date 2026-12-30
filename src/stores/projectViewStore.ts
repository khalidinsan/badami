import { useCallback, useEffect, useRef, type UIEvent } from "react";
import { create } from "zustand";

export type ProjectSection =
  | "content"
  | "tasks"
  | "servers"
  | "credentials"
  | "api"
  | "database"
  | "local-sites";
export type ProjectTaskView = "list" | "board" | "calendar";

interface ProjectView {
  section: ProjectSection;
  taskView: ProjectTaskView;
  calendarDate: string | null;
  newTaskTitle: string;
  pageSearch: string;
  sidebarOpen: boolean;
  sidebarWidth: number;
}

export const PAGE_SIDEBAR_MIN = 224;
export const PAGE_SIDEBAR_MAX = 480;

const DEFAULT_VIEW: ProjectView = {
  section: "content",
  taskView: "list",
  calendarDate: null,
  newTaskTitle: "",
  pageSearch: "",
  sidebarOpen: true,
  sidebarWidth: PAGE_SIDEBAR_MIN,
};

const useViewStore = create<{ views: Record<string, ProjectView> }>(() => ({ views: {} }));

/**
 * How a project was left. Projects unmount when another app tab is shown, so
 * this cannot live in the component.
 */
export function useProjectView(projectId: string) {
  const view = useViewStore((s) => s.views[projectId] ?? DEFAULT_VIEW);
  const update = useCallback(
    (patch: Partial<ProjectView> | ((view: ProjectView) => Partial<ProjectView>)) =>
      useViewStore.setState(({ views }) => {
        const current = views[projectId] ?? DEFAULT_VIEW;
        const changes = typeof patch === "function" ? patch(current) : patch;
        return { views: { ...views, [projectId]: { ...current, ...changes } } };
      }),
    [projectId],
  );
  return [view, update] as const;
}

/** Bring one section of a project into view, also while the project isn't on screen. */
export function showProjectSection(projectId: string, section: ProjectSection) {
  useViewStore.setState(({ views }) => ({
    views: { ...views, [projectId]: { ...(views[projectId] ?? DEFAULT_VIEW), section } },
  }));
}

const scrollTops = new Map<string, number>();

/** Props for a scroll container that returns to where it was left. */
export function useSavedScroll(key: string, ready: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const top = scrollTops.get(key);
    if (!ready || !top) return;
    // The editor needs a frame to lay out its blocks.
    const frame = requestAnimationFrame(() => {
      if (ref.current) ref.current.scrollTop = top;
    });
    return () => cancelAnimationFrame(frame);
  }, [key, ready]);
  const onScroll = (e: UIEvent<HTMLDivElement>) => scrollTops.set(key, e.currentTarget.scrollTop);
  return { ref, onScroll };
}

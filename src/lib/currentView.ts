import { useEffect } from "react";
import { create } from "zustand";
import { useTabActive } from "@/components/layout/TabActive";
import { useAppTabStore } from "@/stores/appTabStore";

/** What can be open on a page, from the outside in. */
const KINDS = {
  settings_section: "Settings",
  local_dev_tab: "Local Dev",
  day: "Day",
  task_list: "Tasks",
  project: "Project",
  page: "Page",
  server: "Server",
  remote_file: "File",
  db_connection: "Database",
  table: "Table",
  sql_query: "Query",
  api_request: "Request",
  credential: "Credential",
  selected_tasks: "Selected tasks",
  task: "Task",
} as const;

export interface ShownItem {
  kind: keyof typeof KINDS;
  title: string;
  id?: string;
  /** More that helps to understand "this". Never put secrets in it. */
  details?: Record<string, unknown>;
}

interface Shown {
  tabId: string | null;
  item: ShownItem;
}

const useShownStore = create<{ shown: Shown[] }>(() => ({ shown: [] }));

/**
 * Tell the assistant what this component shows, so that the user can say
 * "this". Only counts while the page is visible. Null shows nothing.
 */
export function useShowing(item: ShownItem | null) {
  const { tabId, isActive } = useTabActive();
  const key = item && isActive ? JSON.stringify(item) : null;
  useEffect(() => {
    if (!key) return;
    const entry: Shown = { tabId, item: JSON.parse(key) };
    useShownStore.setState((s) => ({ shown: [...s.shown, entry] }));
    return () => useShownStore.setState((s) => ({ shown: s.shown.filter((e) => e !== entry) }));
  }, [key, tabId]);
}

export interface CurrentView {
  page: string;
  /** From the outside in */
  items: ShownItem[];
}

const order = Object.keys(KINDS);

function viewOf(
  { tabs, activeTabId }: Pick<ReturnType<typeof useAppTabStore.getState>, "tabs" | "activeTabId">,
  shown: Shown[],
): CurrentView | null {
  const tab = tabs.find((t) => t.id === activeTabId);
  if (!tab || tab.type === "ai") return null;
  return {
    page: tab.type,
    items: shown
      .filter((s) => s.tabId === tab.id)
      .map((s) => s.item)
      .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)),
  };
}

/** The visible page and what is open on it. Null on the AI Chat page itself. */
export const getCurrentView = () =>
  viewOf(useAppTabStore.getState(), useShownStore.getState().shown);

/** Short name of what is open, such as `Page: Notes`. Null on the AI Chat page. */
export function useCurrentViewLabel(): string | null {
  const shown = useShownStore((s) => s.shown);
  const title = useAppTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.title);
  const view = useAppTabStore((s) => viewOf(s, shown)?.items.map(labelOf).pop() ?? null);
  const onAiPage = useAppTabStore((s) => viewOf(s, shown) === null);
  return onAiPage ? null : (view ?? title ?? null);
}

const labelOf = ({ kind, title }: ShownItem) => `${KINDS[kind]}: ${title}`;

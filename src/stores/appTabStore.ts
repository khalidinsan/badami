import { create } from "zustand";
import { v4 as uuidv4 } from "uuid";

// ── Types ───────────────────────────────────────────────────────────

export type AppTabType =
  | "home"
  | "shelf"
  | "planning"
  | "projects"
  | "project"
  | "tasks"
  | "servers"
  | "server"
  | "local-dev"
  | "credentials"
  | "api"
  | "database"
  | "ai"
  | "stats"
  | "settings"
  | "about";

export interface AppTab {
  id: string;
  type: AppTabType;
  /** Display title */
  title: string;
  /** Icon name from lucide (for rendering) */
  icon: string;
  /** Route path to render (current path, updated on navigation) */
  route: string;
  /** Optional context (e.g. server id, project id) */
  contextId?: string;
  /** Whether this tab is pinned (can't be closed) */
  pinned?: boolean;
}

// ── Persistence ─────────────────────────────────────────────────────

const STORAGE_KEY = "badami_app_tabs";

interface PersistedState {
  tabs: AppTab[];
  activeTabId: string | null;
}

function saveState(tabs: AppTab[], activeTabId: string | null) {
  try {
    const data: PersistedState = { tabs, activeTabId };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // ignore storage errors
  }
}

function loadState(): PersistedState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw) as PersistedState;
    if (data.tabs && data.tabs.length > 0) return data;
    return null;
  } catch {
    return null;
  }
}

// ── State ───────────────────────────────────────────────────────────

interface AppTabState {
  tabs: AppTab[];
  activeTabId: string | null;

  /** Show the tab for this route, or add it. Existing tabs are never replaced. */
  openTab: (tab: Omit<AppTab, "id"> & { id?: string }, forceNew?: boolean) => void;
  /** Show the tab that belongs to a path, adding it if needed */
  openPath: (path: string, title?: string) => void;
  /** Close every tab of a project, for example after deleting it */
  closeProjectTabs: (projectId: string) => void;
  /** Go back to the project's overview if this page is open, for example after deleting it */
  leavePage: (projectId: string, pageId: string) => void;
  closeTab: (tabId: string) => void;
  closeOtherTabs: (tabId: string) => void;
  closeTabsToRight: (tabId: string) => void;
  closeAllTabs: () => void;
  setActiveTab: (tabId: string) => void;
  /** Update tab title */
  renameTab: (tabId: string, title: string) => void;
  /** Reorder tabs (drag & drop) */
  reorderTabs: (fromIndex: number, toIndex: number) => void;
  /** Pin/unpin a tab */
  pinTab: (tabId: string) => void;
  unpinTab: (tabId: string) => void;
}

// ── Default tab ─────────────────────────────────────────────────────

const DEFAULT_TAB: AppTab = {
  id: "tab-home",
  type: "home",
  title: "Home",
  icon: "House",
  route: "/home",
  pinned: false,
};

// ── Paths ───────────────────────────────────────────────────────────

const PAGES: Record<string, Pick<AppTab, "type" | "title" | "icon">> = {
  home: { type: "home", title: "Home", icon: "House" },
  shelf: { type: "shelf", title: "Shelf", icon: "Package" },
  planning: { type: "planning", title: "Planning", icon: "CalendarDays" },
  projects: { type: "projects", title: "Projects", icon: "FolderKanban" },
  tasks: { type: "tasks", title: "Tasks", icon: "CheckSquare" },
  servers: { type: "servers", title: "Servers", icon: "Server" },
  "local-dev": { type: "local-dev", title: "Local Dev", icon: "HardDrive" },
  credentials: { type: "credentials", title: "Credentials", icon: "KeyRound" },
  api: { type: "api", title: "API", icon: "Globe" },
  database: { type: "database", title: "Database", icon: "Database" },
  ai: { type: "ai", title: "AI Chat", icon: "Bot" },
  stats: { type: "stats", title: "Statistics", icon: "BarChart3" },
  settings: { type: "settings", title: "Settings", icon: "Settings" },
  about: { type: "about", title: "About", icon: "Info" },
};

/** The tab a path belongs to. Unknown paths go to Home. */
export function describePath(path: string, title?: string): Omit<AppTab, "id"> {
  const pathname = path.split(/[?#]/)[0];
  const [page, projectId] = pathname.split("/").filter(Boolean);
  if (page === "projects" && projectId) {
    return {
      type: "project",
      title: title ?? "Project",
      icon: "FolderKanban",
      route: pathname,
      contextId: projectId,
    };
  }
  const known = PAGES[page] ? page : "home";
  return { ...PAGES[known], route: `/${known}` };
}

// ── Load persisted or default ───────────────────────────────────────

const persisted = loadState();
const initialTabs = persisted?.tabs ?? [DEFAULT_TAB];
const initialActiveId = persisted?.activeTabId ?? DEFAULT_TAB.id;

// ── Store ───────────────────────────────────────────────────────────

export const useAppTabStore = create<AppTabState>((set, get) => ({
  tabs: initialTabs,
  activeTabId: initialActiveId,

  openTab: (tabData, forceNew = false) => {
    const id = tabData.id ?? uuidv4();
    const tab: AppTab = { ...tabData, id };

    set((s) => {
      // Skip dedupe if forceNew — always create a new tab
      if (!forceNew) {
        const existing = s.tabs.find((t) =>
          tab.type === "project"
            ? t.type === "project" && t.contextId === tab.contextId
            : t.route === tab.route && t.contextId === tab.contextId,
        );
        if (existing) {
          // Opening a project returns to where the user left it; opening one of
          // its pages goes to that page.
          const isPage = tab.type === "project" && tab.route !== `/projects/${tab.contextId}`;
          const tabs = isPage
            ? s.tabs.map((t) => (t.id === existing.id ? { ...t, route: tab.route } : t))
            : s.tabs;
          saveState(tabs, existing.id);
          return { tabs, activeTabId: existing.id };
        }
      }
      const newTabs = [...s.tabs, tab];
      saveState(newTabs, id);
      return { tabs: newTabs, activeTabId: id };
    });
  },

  openPath: (path, title) => get().openTab(describePath(path, title)),

  closeProjectTabs: (projectId) => {
    for (const tab of get().tabs) {
      if (tab.type !== "project" || tab.contextId !== projectId) continue;
      if (tab.pinned) get().unpinTab(tab.id);
      get().closeTab(tab.id);
    }
  },

  leavePage: (projectId, pageId) =>
    set((s) => {
      const route = `/projects/${projectId}/pages/${pageId}`;
      if (!s.tabs.some((t) => t.route === route)) return {};
      const tabs = s.tabs.map((t) => (t.route === route ? { ...t, route: `/projects/${projectId}` } : t));
      saveState(tabs, s.activeTabId);
      return { tabs };
    }),

  closeTab: (tabId) =>
    set((s) => {
      const tab = s.tabs.find((t) => t.id === tabId);
      if (tab?.pinned) return {};

      const idx = s.tabs.findIndex((t) => t.id === tabId);
      const next = s.tabs.filter((t) => t.id !== tabId);

      if (next.length === 0) {
        saveState([DEFAULT_TAB], DEFAULT_TAB.id);
        return { tabs: [DEFAULT_TAB], activeTabId: DEFAULT_TAB.id };
      }

      let nextActive = s.activeTabId;
      if (s.activeTabId === tabId) {
        nextActive = next[Math.min(idx, next.length - 1)]?.id ?? null;
      }
      saveState(next, nextActive);
      return { tabs: next, activeTabId: nextActive };
    }),

  closeOtherTabs: (tabId) =>
    set((s) => {
      const kept = s.tabs.filter((t) => t.id === tabId || t.pinned);
      saveState(kept, tabId);
      return { tabs: kept, activeTabId: tabId };
    }),

  closeTabsToRight: (tabId) =>
    set((s) => {
      const idx = s.tabs.findIndex((t) => t.id === tabId);
      if (idx === -1) return {};
      const kept = s.tabs.filter((t, i) => i <= idx || t.pinned);
      const activeStillExists = kept.some((t) => t.id === s.activeTabId);
      const newActive = activeStillExists ? s.activeTabId : tabId;
      saveState(kept, newActive);
      return { tabs: kept, activeTabId: newActive };
    }),

  closeAllTabs: () =>
    set((s) => {
      const pinned = s.tabs.filter((t) => t.pinned);
      const tabs = pinned.length > 0 ? pinned : [DEFAULT_TAB];
      const activeTabId = tabs.some((t) => t.id === s.activeTabId) ? s.activeTabId : tabs[0].id;
      saveState(tabs, activeTabId);
      return { tabs, activeTabId };
    }),

  setActiveTab: (tabId) =>
    set((s) => {
      saveState(s.tabs, tabId);
      return { activeTabId: tabId };
    }),

  renameTab: (tabId, title) =>
    set((s) => {
      const newTabs = s.tabs.map((t) => (t.id === tabId ? { ...t, title } : t));
      saveState(newTabs, s.activeTabId);
      return { tabs: newTabs };
    }),

  reorderTabs: (fromIndex, toIndex) =>
    set((s) => {
      const newTabs = [...s.tabs];
      const [moved] = newTabs.splice(fromIndex, 1);
      newTabs.splice(toIndex, 0, moved);
      saveState(newTabs, s.activeTabId);
      return { tabs: newTabs };
    }),

  pinTab: (tabId) =>
    set((s) => {
      const tab = s.tabs.find((t) => t.id === tabId);
      if (!tab || tab.pinned) return {};
      const withoutTab = s.tabs.filter((t) => t.id !== tabId);
      let lastPinnedIdx = -1;
      for (let i = withoutTab.length - 1; i >= 0; i--) {
        if (withoutTab[i].pinned) { lastPinnedIdx = i; break; }
      }
      const insertAt = lastPinnedIdx + 1;
      const pinnedTab = { ...tab, pinned: true };
      const newTabs = [...withoutTab.slice(0, insertAt), pinnedTab, ...withoutTab.slice(insertAt)];
      saveState(newTabs, s.activeTabId);
      return { tabs: newTabs };
    }),

  unpinTab: (tabId) =>
    set((s) => {
      const newTabs = s.tabs.map((t) =>
        t.id === tabId ? { ...t, pinned: false } : t,
      );
      saveState(newTabs, s.activeTabId);
      return { tabs: newTabs };
    }),
}));

import { create } from "zustand";
import { v4 as uuidv4 } from "uuid";
import type { ServerCredentialRow } from "@/types/db";
import type { SshConnectionStatus } from "@/hooks/useSshSession";
import { useAppTabStore } from "@/stores/appTabStore";
import { useServerStore } from "@/stores/serverStore";

export type SessionType = "terminal" | "files" | "ide";

/**
 * Where sessions are shown: the Servers page, or the id of a project, which has
 * only the sessions of its own servers. Each place remembers what it shows.
 */
export type SessionPlace = string;
export const SERVERS_PAGE: SessionPlace = "servers";

export interface SessionTab {
  id: string;
  server: ServerCredentialRow;
  type: SessionType;
  /** "idle" when the user stopped it, "disconnected" when it failed or was lost */
  status: SshConnectionStatus;
  /** When the last try to connect failed. Cleared by the next one. */
  failedAt?: number;
  /** Folder to start in, for a terminal or files */
  initialCdPath?: string;
  /** Folder it is in now, when it says so */
  folder?: string;
}

/** A session as it is remembered for the next start of the app. No secrets. */
export interface LastSession {
  serverId: string;
  type: SessionType;
  folder?: string;
}

const LAST_SESSIONS_KEY = "badami_last_sessions";

function readLastSessions(): LastSession[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(LAST_SESSIONS_KEY) ?? "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    // Damaged, or no storage: there is nothing to offer.
    return [];
  }
}

type CloseGuard = () => Promise<boolean>;
const closeGuards = new Map<string, CloseGuard>();
const reconnects = new Map<string, () => void>();
/** Sessions whose close guard is asking the user */
const closing = new Set<string>();

interface ServerSessionState {
  tabs: SessionTab[];
  /** The session each place showed last. `visible` is false while it shows the server list. */
  views: Record<SessionPlace, { id: string; visible: boolean }>;
  /** The place the sessions are displayed in, or were last */
  place: SessionPlace;
  /** App tab the sessions are displayed in, if any */
  shownInTab: string | null;
  /** Open when the app was last used, until they are opened again or dismissed */
  lastSessions: LastSession[];

  /** Show the server's session of this type, starting one if there is none. */
  openSession: (server: ServerCredentialRow, type: SessionType, place?: SessionPlace) => void;
  /** Always start a new session. */
  addTab: (server: ServerCredentialRow, type: SessionType, initialCdPath?: string, place?: SessionPlace) => void;
  /** Close a session, unless its close guard says no. False when it stays open. */
  closeTab: (id: string) => Promise<boolean>;
  /** Close them one after another. Stops at the first one that stays open. */
  closeTabs: (ids: string[]) => Promise<void>;
  /** How to connect this session again, for its tab menu. */
  setReconnect: (id: string, reconnect: (() => void) | null) => void;
  reconnect: (id: string) => void;
  /**
   * Set while closing the session would lose something, such as unsaved files
   * or a running transfer. The guard asks the user and resolves to false to
   * keep the session open.
   */
  setCloseGuard: (id: string, guard: CloseGuard | null) => void;
  /** Show a session in this place, or where the sessions are now. */
  setActiveTab: (id: string, place?: SessionPlace) => void;
  /** Go back to the server list. The sessions stay connected. */
  showList: (place?: SessionPlace) => void;
  /** Bring a session on screen, from anywhere in the app. */
  showSession: (id: string) => void;
  setStatus: (id: string, status: SshConnectionStatus) => void;
  /** Remember the folder that a session is in, to open it there again. */
  setFolder: (id: string, folder: string) => void;
  /** Open the last sessions of these servers again. */
  reopenLastSessions: (servers: ServerCredentialRow[], place: SessionPlace) => void;
  /** Stop offering the last sessions of these servers. */
  dismissLastSessions: (servers: ServerCredentialRow[]) => void;
  /** Called by the page that displays the sessions. Null when it no longer does. */
  setShown: (tabId: string | null, place: SessionPlace) => void;
}

/** Whether a server's sessions belong in this place. Uses the latest row: its project can change. */
export function isInPlace(server: ServerCredentialRow, place: SessionPlace): boolean {
  if (place === SERVERS_PAGE) return true;
  const row = useServerStore.getState().servers.find((s) => s.id === server.id) ?? server;
  return row.project_id === place;
}

type Sessions = Pick<ServerSessionState, "tabs" | "views">;

/** The session this place shows, or null while it shows the server list */
export function shownSession({ tabs, views }: Sessions, place: SessionPlace): string | null {
  const view = views[place];
  const tab = view?.visible && tabs.find((t) => t.id === view.id);
  return tab && isInPlace(tab.server, place) ? tab.id : null;
}

const show = ({ views }: Sessions, place: SessionPlace, id: string) => ({
  views: { ...views, [place]: { id, visible: true } },
});

/** Open server sessions. They live here, not in a page, so leaving a page keeps them connected. */
export const useServerSessionStore = create<ServerSessionState>((set, get) => ({
  tabs: [],
  views: {},
  place: SERVERS_PAGE,
  shownInTab: null,
  lastSessions: readLastSessions(),

  openSession: (server, type, place) => {
    const existing = get().tabs.find((t) => t.server.id === server.id && t.type === type);
    if (existing) get().setActiveTab(existing.id, place);
    else get().addTab(server, type, undefined, place);
  },

  addTab: (server, type, initialCdPath, place) => {
    const id = uuidv4();
    set((s) => ({
      tabs: [...s.tabs, { id, server, type, status: "idle", initialCdPath }],
      ...show(s, place ?? s.place, id),
    }));
  },

  closeTab: async (id) => {
    const guard = closeGuards.get(id);
    if (guard) {
      if (closing.has(id)) return false;
      closing.add(id);
      const mayClose = await guard().finally(() => closing.delete(id));
      if (!mayClose) return false;
    }
    closeGuards.delete(id);
    set((s) => {
      const tabs = s.tabs.filter((t) => t.id !== id);
      const views = { ...s.views };
      for (const [place, view] of Object.entries(views)) {
        if (view.id !== id) continue;
        const next = tabs.filter((t) => isInPlace(t.server, place)).pop();
        if (next) views[place] = { ...view, id: next.id };
        else delete views[place];
      }
      return { tabs, views };
    });
    return true;
  },
  closeTabs: async (ids) => {
    for (const id of ids) {
      if (!(await get().closeTab(id))) return;
    }
  },

  setReconnect: (id, reconnect) => {
    if (reconnect) reconnects.set(id, reconnect);
    else reconnects.delete(id);
  },
  reconnect: (id) => reconnects.get(id)?.(),

  setCloseGuard: (id, guard) => {
    if (guard) closeGuards.set(id, guard);
    else closeGuards.delete(id);
  },

  setActiveTab: (id, place) => set((s) => show(s, place ?? s.place, id)),
  showList: (place) =>
    set((s) => {
      const at = place ?? s.place;
      const view = s.views[at];
      return view ? { views: { ...s.views, [at]: { ...view, visible: false } } } : {};
    }),
  showSession: (id) => {
    const { tabs, shownInTab, place, setActiveTab } = get();
    const tab = tabs.find((t) => t.id === id);
    if (!tab) return;
    // Stay in the project that shows the sessions, when this is one of them
    if (shownInTab !== null && isInPlace(tab.server, place)) {
      setActiveTab(id);
      return;
    }
    setActiveTab(id, SERVERS_PAGE);
    useAppTabStore.getState().openPath("/servers");
  },
  setStatus: (id, status) =>
    set((s) => ({
      tabs: s.tabs.map((t) => {
        if (t.id !== id || t.status === status) return t;
        const wasTrying = t.status === "connecting" || t.status === "reconnecting";
        const failedAt = status === "disconnected" && wasTrying ? Date.now() : undefined;
        return { ...t, status, failedAt };
      }),
    })),
  setFolder: (id, folder) => {
    if (get().tabs.find((t) => t.id === id)?.folder === folder) return;
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, folder } : t)) }));
  },
  reopenLastSessions: (servers, place) => {
    const tabs = get().lastSessions.flatMap(({ serverId, type, folder }): SessionTab[] => {
      const server = servers.find((s) => s.id === serverId);
      return server ? [{ id: uuidv4(), server, type, status: "idle", initialCdPath: folder }] : [];
    });
    if (tabs.length === 0) return;
    set((s) => ({ tabs: [...s.tabs, ...tabs], ...show(s, place, tabs[0].id) }));
    get().dismissLastSessions(servers);
  },
  dismissLastSessions: (servers) =>
    set((s) => ({ lastSessions: s.lastSessions.filter((l) => !servers.some((row) => row.id === l.serverId)) })),
  setShown: (shownInTab, place) => set({ shownInTab, place }),
}));

// Remember them at each change, because a crash gives no warning.
useServerSessionStore.subscribe(({ tabs, lastSessions }, before) => {
  if (tabs === before.tabs && lastSessions === before.lastSessions) return;
  const open = tabs.map(
    ({ server, type, folder, initialCdPath }): LastSession => ({
      serverId: server.id,
      type,
      folder: folder ?? initialCdPath,
    }),
  );
  try {
    localStorage.setItem(LAST_SESSIONS_KEY, JSON.stringify(open));
  } catch (err) {
    console.error("Couldn't remember the open sessions:", err);
  }
});

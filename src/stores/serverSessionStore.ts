import { create } from "zustand";
import { v4 as uuidv4 } from "uuid";
import type { ServerCredentialRow } from "@/types/db";
import type { SshConnectionStatus } from "@/hooks/useSshSession";
import { useAppTabStore } from "@/stores/appTabStore";

export type SessionType = "terminal" | "files" | "ide";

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
  activeTabId: string | null;
  /** Whether server pages show the sessions instead of the server list */
  visible: boolean;
  /** App tab the sessions are displayed in, if any */
  shownInTab: string | null;
  /** Open when the app was last used, until they are opened again or dismissed */
  lastSessions: LastSession[];

  /** Show the server's session of this type, starting one if there is none. */
  openSession: (server: ServerCredentialRow, type: SessionType) => void;
  /** Always start a new session. */
  addTab: (server: ServerCredentialRow, type: SessionType, initialCdPath?: string) => void;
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
  setActiveTab: (id: string) => void;
  /** Bring a session on screen, from anywhere in the app. */
  showSession: (id: string) => void;
  setStatus: (id: string, status: SshConnectionStatus) => void;
  /** Remember the folder that a session is in, to open it there again. */
  setFolder: (id: string, folder: string) => void;
  /** Open the last sessions again. Servers that no longer exist are skipped. */
  reopenLastSessions: (servers: ServerCredentialRow[]) => void;
  dismissLastSessions: () => void;
  setVisible: (visible: boolean) => void;
  setShownInTab: (tabId: string | null) => void;
}

/** Open server sessions. They live here, not in a page, so leaving a page keeps them connected. */
export const useServerSessionStore = create<ServerSessionState>((set, get) => ({
  tabs: [],
  activeTabId: null,
  visible: false,
  shownInTab: null,
  lastSessions: readLastSessions(),

  openSession: (server, type) => {
    const existing = get().tabs.find((t) => t.server.id === server.id && t.type === type);
    if (existing) set({ activeTabId: existing.id, visible: true });
    else get().addTab(server, type);
  },

  addTab: (server, type, initialCdPath) => {
    const id = uuidv4();
    set((s) => ({
      tabs: [...s.tabs, { id, server, type, status: "idle", initialCdPath }],
      activeTabId: id,
      visible: true,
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
      return {
        tabs,
        activeTabId: s.activeTabId === id ? (tabs[tabs.length - 1]?.id ?? null) : s.activeTabId,
        visible: s.visible && tabs.length > 0,
      };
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

  setActiveTab: (id) => set({ activeTabId: id }),
  showSession: (id) => {
    if (!get().tabs.some((t) => t.id === id)) return;
    set({ activeTabId: id, visible: true });
    // A project can show the sessions too; stay there when it does.
    if (get().shownInTab === null) useAppTabStore.getState().openPath("/servers");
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
  reopenLastSessions: (servers) => {
    const tabs = get().lastSessions.flatMap(({ serverId, type, folder }): SessionTab[] => {
      const server = servers.find((s) => s.id === serverId);
      return server ? [{ id: uuidv4(), server, type, status: "idle", initialCdPath: folder }] : [];
    });
    if (tabs.length === 0) return;
    set((s) => ({ tabs: [...s.tabs, ...tabs], activeTabId: tabs[0].id, visible: true, lastSessions: [] }));
  },
  dismissLastSessions: () => set({ lastSessions: [] }),
  setVisible: (visible) => set({ visible }),
  setShownInTab: (shownInTab) => set({ shownInTab }),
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

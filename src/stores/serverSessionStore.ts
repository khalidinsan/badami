import { create } from "zustand";
import { v4 as uuidv4 } from "uuid";
import type { ServerCredentialRow } from "@/types/db";
import type { SshConnectionStatus } from "@/hooks/useSshSession";

export type SessionType = "terminal" | "files" | "ide";

export interface SessionTab {
  id: string;
  server: ServerCredentialRow;
  type: SessionType;
  status: SshConnectionStatus;
  /** If a terminal tab should `cd` into a path after connecting */
  initialCdPath?: string;
}

type CloseGuard = () => Promise<boolean>;
const closeGuards = new Map<string, CloseGuard>();
/** Sessions whose close guard is asking the user */
const closing = new Set<string>();

interface ServerSessionState {
  tabs: SessionTab[];
  activeTabId: string | null;
  /** Whether server pages show the sessions instead of the server list */
  visible: boolean;
  /** App tab the sessions are displayed in, if any */
  shownInTab: string | null;

  /** Show the server's session of this type, starting one if there is none. */
  openSession: (server: ServerCredentialRow, type: SessionType) => void;
  /** Always start a new session. */
  addTab: (server: ServerCredentialRow, type: SessionType, initialCdPath?: string) => void;
  /** Close a session, unless its close guard says no. */
  closeTab: (id: string) => Promise<void>;
  /**
   * Set while closing the session would lose something, such as unsaved files
   * or a running transfer. The guard asks the user and resolves to false to
   * keep the session open.
   */
  setCloseGuard: (id: string, guard: CloseGuard | null) => void;
  setActiveTab: (id: string) => void;
  setStatus: (id: string, status: SshConnectionStatus) => void;
  setVisible: (visible: boolean) => void;
  setShownInTab: (tabId: string | null) => void;
}

/** Open server sessions. They live here, not in a page, so leaving a page keeps them connected. */
export const useServerSessionStore = create<ServerSessionState>((set, get) => ({
  tabs: [],
  activeTabId: null,
  visible: false,
  shownInTab: null,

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
      if (closing.has(id)) return;
      closing.add(id);
      const mayClose = await guard().finally(() => closing.delete(id));
      if (!mayClose) return;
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
  },

  setCloseGuard: (id, guard) => {
    if (guard) closeGuards.set(id, guard);
    else closeGuards.delete(id);
  },

  setActiveTab: (id) => set({ activeTabId: id }),
  setStatus: (id, status) =>
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, status } : t)) })),
  setVisible: (visible) => set({ visible }),
  setShownInTab: (shownInTab) => set({ shownInTab }),
}));

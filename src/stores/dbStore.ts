import { CircleStop, PencilLine } from "lucide-react";
import { create } from "zustand";
import { v4 as uuidv4 } from "uuid";
import type { DbConnectionRow } from "@/types/db";
import * as dbQueries from "@/db/queries/dbClient";
import { now as nowISO } from "@/lib/dateUtils";
import { confirmAction } from "@/lib/confirm";
import { emitDataChanged } from "@/lib/dataEvents";

// ── Types ───────────────────────────────────────────────────────────

export type DbEngine = "mysql" | "mariadb" | "postgresql" | "sqlite";

/** A tab in the workspace. It belongs to one connection and only runs there. */
export interface DbTab {
  id: string;
  type: "table" | "query" | "structure" | "er" | "objects";
  title: string;
  connectionId: string;
  /** For table and structure tabs */
  tableName?: string;
  /** For query tabs: the SQL content */
  sqlContent?: string;
  /** The database or schema this tab works in. The Objects tab follows the sidebar. */
  database?: string;
}

const MAX_CLOSED_QUERIES = 20;

/** What the app does to open a connection. The backend opens an SSH tunnel and signs in as one step. */
export const CONNECT_STAGES = ["prepare", "connect", "read"] as const;
export type ConnectStage = (typeof CONNECT_STAGES)[number];

/** Opening a connection, from the click until its tables were read or it failed. */
export interface ConnectAttempt {
  stage: ConnectStage;
  startedAt: number;
  stageStartedAt: number;
  /** How long the finished stages took, in ms */
  took: Partial<Record<ConnectStage, number>>;
  /** Why it failed, as the server said it */
  error: string | null;
}

type PoolActivity = "connecting" | "stopping" | "disconnecting";

// ── State ───────────────────────────────────────────────────────────

interface DbClientState {
  connections: DbConnectionRow[];
  /** False until connections were loaded once */
  loaded: boolean;
  loadError: unknown;
  /** Just added, so its card lights up once */
  addedConnectionId: string | null;
  /** Pool ids that are connected in the backend. A pool has the id of its connection. */
  activePoolIds: Set<string>;
  /** Connections that are being opened or closed. "stopping" is an attempt the user gave up. */
  poolActivity: Record<string, PoolActivity>;
  /** Connections that are being opened, or that failed to */
  attempts: Record<string, ConnectAttempt>;
  /** Connections that dropped by themselves, with the reason */
  lostPools: Record<string, string>;
  /** The connection shown in the workspace */
  activeConnectionId: string | null;
  /** The database selected in the sidebar, per connection */
  activeDatabases: Record<string, string>;
  /** Open tabs of all connections */
  tabs: DbTab[];
  /** The visible tab, per connection */
  activeTabIds: Record<string, string>;
  /** Tabs with unsaved edits or a running query */
  dirtyTabIds: Set<string>;
  /** Closed query tabs that had SQL, oldest first */
  closedQueries: DbTab[];
  /** View mode: 'connections' (list) or 'workspace' (connected + browser) */
  viewMode: "connections" | "workspace";

  // Actions — connections
  loadConnections: () => Promise<void>;
  createConnection: (data: Parameters<typeof dbQueries.createConnection>[0]) => Promise<DbConnectionRow>;
  /** Rejects when it was not saved */
  updateConnection: (id: string, data: Parameters<typeof dbQueries.updateConnection>[1]) => Promise<void>;
  /** Rejects when it was not deleted */
  deleteConnection: (id: string) => Promise<void>;
  touchConnected: (id: string) => void;
  setActiveConnection: (id: string | null) => void;
  setActiveDatabase: (connectionId: string, database: string) => void;
  /** Show the workspace of a connection */
  openWorkspace: (connectionId: string) => void;

  // Actions — pool tracking
  setPoolActivity: (poolId: string, activity: PoolActivity | null) => void;
  setAttempt: (poolId: string, attempt: ConnectAttempt | null) => void;
  markPoolConnected: (poolId: string) => void;
  markPoolDisconnected: (poolId: string) => void;
  markPoolLost: (poolId: string, error: string) => void;

  // Actions — tabs
  openTab: (tab: Omit<DbTab, "id"> & { id?: string }) => void;
  openQueryTab: (connectionId: string, content?: { sql: string; database?: string }) => void;
  /** Ask before closing tabs that have unapplied changes or a running query. */
  confirmLoss: (tabIds: string[], title?: string) => Promise<boolean>;
  /** Close without asking. For the user's own requests use `requestCloseTabs`. */
  closeTabs: (tabIds: string[]) => void;
  /** Close tabs, asking first when work would be lost. False when the user kept them. */
  requestCloseTabs: (tabIds: string[]) => Promise<boolean>;
  reopenClosedQuery: (connectionId: string) => void;
  setActiveTab: (tabId: string) => void;
  setTabDirty: (tabId: string, dirty: boolean) => void;
  updateTabSql: (tabId: string, sql: string) => void;
  updateTabDatabase: (tabId: string, database: string) => void;

  // Actions — view
  setViewMode: (mode: "connections" | "workspace") => void;
}

function withMember(set: Set<string>, id: string, member: boolean): Set<string> {
  if (set.has(id) === member) return set;
  const next = new Set(set);
  if (member) next.add(id);
  else next.delete(id);
  return next;
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _, ...rest } = record;
  return rest;
}

let loadRequest = 0;

export const useDbStore = create<DbClientState>((set, get) => ({
  connections: [],
  loaded: false,
  loadError: null,
  addedConnectionId: null,
  activePoolIds: new Set(),
  poolActivity: {},
  attempts: {},
  lostPools: {},
  activeConnectionId: null,
  activeDatabases: {},
  tabs: [],
  activeTabIds: {},
  dirtyTabIds: new Set(),
  closedQueries: [],
  viewMode: "connections",

  // ── Connections ─────────────────────────────────────────────────

  loadConnections: async () => {
    const request = ++loadRequest;
    try {
      const connections = await dbQueries.getConnections();
      if (request === loadRequest) set({ connections, loaded: true, loadError: null });
    } catch (err) {
      console.error("Couldn't load database connections", err);
      if (request === loadRequest) set({ loadError: err });
    }
  },

  createConnection: async (data) => {
    const conn = await dbQueries.createConnection(data);
    set((s) => ({
      connections: [...s.connections.filter((c) => c.id !== conn.id), conn],
      addedConnectionId: conn.id,
    }));
    emitDataChanged("connections", conn.id);
    return conn;
  },

  updateConnection: async (id, data) => {
    const updated = await dbQueries.updateConnection(id, data);
    if (!updated) throw new Error("This connection no longer exists.");
    set((s) => ({ connections: s.connections.map((c) => (c.id === id ? updated : c)) }));
    emitDataChanged("connections", id);
  },

  deleteConnection: async (id) => {
    await dbQueries.deleteConnection(id);
    get().closeTabs(get().tabs.filter((t) => t.connectionId === id).map((t) => t.id));
    set((s) => ({
      connections: s.connections.filter((c) => c.id !== id),
      closedQueries: s.closedQueries.filter((t) => t.connectionId !== id),
      activeDatabases: without(s.activeDatabases, id),
    }));
    emitDataChanged("connections", id);
  },

  touchConnected: (id) => {
    const ts = nowISO();
    set((s) => ({
      connections: s.connections.map((c) => (c.id === id ? { ...c, last_connected_at: ts } : c)),
    }));
    dbQueries.touchConnectionConnected(id).catch(console.error);
  },

  setActiveConnection: (id) => set({ activeConnectionId: id }),

  setActiveDatabase: (connectionId, database) =>
    set((s) => ({
      activeDatabases: { ...s.activeDatabases, [connectionId]: database },
      // Tabs opened before the databases were known get this one for good, so
      // choosing another in the sidebar never moves them.
      tabs: s.tabs.some((t) => needsDatabase(t, connectionId))
        ? s.tabs.map((t) => (needsDatabase(t, connectionId) ? { ...t, database } : t))
        : s.tabs,
    })),

  openWorkspace: (connectionId) =>
    set((s) => {
      const view = { activeConnectionId: connectionId, viewMode: "workspace" as const };
      const own = s.tabs.filter((t) => t.connectionId === connectionId);
      const objects = own.find((t) => t.type === "objects") ?? {
        id: uuidv4(),
        type: "objects" as const,
        title: "Objects",
        connectionId,
      };
      return {
        ...view,
        tabs: own.includes(objects) ? s.tabs : [objects, ...s.tabs],
        activeTabIds: own.some((t) => t.id === s.activeTabIds[connectionId])
          ? s.activeTabIds
          : { ...s.activeTabIds, [connectionId]: objects.id },
      };
    }),

  // ── Pool tracking ─────────────────────────────────────────────

  setPoolActivity: (poolId, activity) =>
    set((s) => ({
      poolActivity: activity
        ? { ...s.poolActivity, [poolId]: activity }
        : without(s.poolActivity, poolId),
    })),

  setAttempt: (poolId, attempt) =>
    set((s) => ({
      attempts: attempt ? { ...s.attempts, [poolId]: attempt } : without(s.attempts, poolId),
    })),

  markPoolConnected: (poolId) =>
    set((s) => ({
      activePoolIds: withMember(s.activePoolIds, poolId, true),
      lostPools: without(s.lostPools, poolId),
    })),

  markPoolDisconnected: (poolId) =>
    set((s) => ({
      activePoolIds: withMember(s.activePoolIds, poolId, false),
      lostPools: without(s.lostPools, poolId),
    })),

  markPoolLost: (poolId, error) =>
    set((s) =>
      s.activePoolIds.has(poolId)
        ? {
            activePoolIds: withMember(s.activePoolIds, poolId, false),
            lostPools: { ...s.lostPools, [poolId]: error },
          }
        : {},
    ),

  // ── Tabs ──────────────────────────────────────────────────────

  openTab: (tab) =>
    set((s) => {
      const existing =
        tab.type !== "query" &&
        s.tabs.find(
          (t) =>
            t.connectionId === tab.connectionId &&
            t.type === tab.type &&
            t.tableName === tab.tableName &&
            (t.type === "objects" || t.database === tab.database),
        );
      if (existing) {
        return { activeTabIds: { ...s.activeTabIds, [tab.connectionId]: existing.id } };
      }
      const id = tab.id && !s.tabs.some((t) => t.id === tab.id) ? tab.id : uuidv4();
      return {
        tabs: [...s.tabs, { ...tab, id }],
        activeTabIds: { ...s.activeTabIds, [tab.connectionId]: id },
      };
    }),

  openQueryTab: (connectionId, content) => {
    const titles = new Set(
      get()
        .tabs.filter((t) => t.connectionId === connectionId && t.type === "query")
        .map((t) => t.title),
    );
    let n = 1;
    while (titles.has(`Query ${n}`)) n++;
    get().openTab({
      type: "query",
      title: `Query ${n}`,
      connectionId,
      sqlContent: content?.sql ?? "",
      database: content?.database ?? get().activeDatabases[connectionId],
    });
  },

  closeTabs: (tabIds) =>
    set((s) => {
      const closing = new Set(tabIds);
      const closed = s.tabs.filter((t) => closing.has(t.id));
      if (closed.length === 0) return {};

      const activeTabIds = { ...s.activeTabIds };
      for (const connectionId of new Set(closed.map((t) => t.connectionId))) {
        if (!closing.has(activeTabIds[connectionId])) continue;
        const own = s.tabs.filter((t) => t.connectionId === connectionId);
        const index = own.findIndex((t) => t.id === activeTabIds[connectionId]);
        const next =
          own.slice(index).find((t) => !closing.has(t.id)) ??
          own.slice(0, index).reverse().find((t) => !closing.has(t.id));
        if (next) activeTabIds[connectionId] = next.id;
        else delete activeTabIds[connectionId];
      }
      return {
        tabs: s.tabs.filter((t) => !closing.has(t.id)),
        activeTabIds,
        dirtyTabIds: new Set([...s.dirtyTabIds].filter((id) => !closing.has(id))),
        closedQueries: [
          ...s.closedQueries,
          ...closed.filter((t) => t.type === "query" && t.sqlContent?.trim()),
        ].slice(-MAX_CLOSED_QUERIES),
      };
    }),

  confirmLoss: async (tabIds, title) => {
    const { tabs, dirtyTabIds } = get();
    const dirty = tabs.filter((t) => tabIds.includes(t.id) && dirtyTabIds.has(t.id));
    if (dirty.length === 0) return true;
    const unapplied = dirty.filter((t) => t.type !== "query");
    const running = dirty.length - unapplied.length;
    const single = dirty.length === 1;
    return confirmAction({
      title: title ?? (tabIds.length === 1 ? `Close ${dirty[0].title}?` : `Close ${tabIds.length} tabs?`),
      description: [
        unapplied.length > 0 && "Changes that are not applied yet will be lost.",
        running > 0 && (running === 1 ? "A running query will be stopped." : "Running queries will be stopped."),
      ]
        .filter(Boolean)
        .join(" "),
      facts:
        single && !title
          ? undefined
          : dirty.map((t) => ({
              icon: t.type === "query" ? CircleStop : PencilLine,
              text: `${t.title}, ${t.type === "query" ? "still running" : "not applied"}`,
            })),
      icon: unapplied.length > 0 ? PencilLine : CircleStop,
      tone: "amber",
      confirmLabel: unapplied.length > 0 ? "Discard changes" : "Stop and close",
      cancelLabel: unapplied.length > 0 ? "Keep it open" : "Keep it running",
      destructive: true,
    });
  },

  requestCloseTabs: async (tabIds) => {
    if (!(await get().confirmLoss(tabIds))) return false;
    get().closeTabs(tabIds);
    return true;
  },

  reopenClosedQuery: (connectionId) => {
    const tab = get()
      .closedQueries.filter((t) => t.connectionId === connectionId)
      .pop();
    if (!tab) return;
    set((s) => ({ closedQueries: s.closedQueries.filter((t) => t !== tab) }));
    get().openTab(tab);
  },

  setActiveTab: (tabId) =>
    set((s) => {
      const tab = s.tabs.find((t) => t.id === tabId);
      return tab ? { activeTabIds: { ...s.activeTabIds, [tab.connectionId]: tabId } } : {};
    }),

  setTabDirty: (tabId, dirty) =>
    set((s) => ({ dirtyTabIds: withMember(s.dirtyTabIds, tabId, dirty) })),

  updateTabSql: (tabId, sql) =>
    set((s) => ({
      tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, sqlContent: sql } : t)),
    })),

  updateTabDatabase: (tabId, database) =>
    set((s) => ({
      tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, database } : t)),
    })),

  // ── View ──────────────────────────────────────────────────────

  setViewMode: (mode) => set({ viewMode: mode }),
}));

function needsDatabase(tab: DbTab, connectionId: string): boolean {
  return tab.connectionId === connectionId && tab.type !== "objects" && !tab.database;
}

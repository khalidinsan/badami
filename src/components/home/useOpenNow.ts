import { useEffect, useMemo } from "react";
import { CodeXml, Database, FolderOpen, SquareTerminal, type LucideIcon } from "lucide-react";
import type { TileName } from "@/components/ui/app-tile";
import type { StatusTone } from "@/components/ui/status-pill";
import { useAppTabStore } from "@/stores/appTabStore";
import { useDbStore } from "@/stores/dbStore";
import { useServerSessionStore, type SessionTab } from "@/stores/serverSessionStore";

export interface OpenThing {
  id: string;
  title: string;
  detail: string;
  icon: LucideIcon;
  tile: TileName;
  tone: StatusTone;
  /** The state in words */
  status: string;
  /** On screen right now */
  isShown: boolean;
  open: () => void;
}

const SESSION_KIND = {
  terminal: { label: "Terminal", icon: SquareTerminal },
  files: { label: "Files", icon: FolderOpen },
  ide: { label: "Code", icon: CodeXml },
} satisfies Record<SessionTab["type"], { label: string; icon: LucideIcon }>;

const SESSION_STATUS: Record<SessionTab["status"], { tone: StatusTone; status: string }> = {
  // File sessions connect for each action and have no state of their own
  idle: { tone: "idle", status: "Open" },
  connecting: { tone: "working", status: "Connecting" },
  connected: { tone: "ok", status: "Connected" },
  reconnecting: { tone: "slow", status: "Reconnecting" },
  disconnected: { tone: "failed", status: "Disconnected" },
};

const ENGINES: Record<string, string> = {
  mysql: "MySQL",
  mariadb: "MariaDB",
  postgresql: "PostgreSQL",
  sqlite: "SQLite",
};

/** Server sessions and databases that are open, with a way to go to each. */
export function useOpenNow(): OpenThing[] {
  const page = useAppTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.type);
  const sessions = useServerSessionStore((s) => s.tabs);
  const shownSession = useServerSessionStore((s) => (s.visible ? s.activeTabId : null));
  const connections = useDbStore((s) => s.connections);
  const activePoolIds = useDbStore((s) => s.activePoolIds);
  const lostPools = useDbStore((s) => s.lostPools);
  const shownDatabase = useDbStore((s) => (s.viewMode === "workspace" ? s.activeConnectionId : null));
  const namesMissing = useDbStore((s) => !s.loaded && s.activePoolIds.size > 0);

  // The assistant can open a database before its page was ever shown.
  useEffect(() => {
    if (namesMissing) void useDbStore.getState().loadConnections();
  }, [namesMissing]);

  return useMemo(() => {
    const servers = sessions.map((session): OpenThing => {
      const { label, icon } = SESSION_KIND[session.type];
      return {
        id: `server:${session.id}`,
        title: session.server.name,
        detail: `${label}, ${session.server.username}@${session.server.host}`,
        icon,
        tile: "servers",
        ...SESSION_STATUS[session.status],
        isShown: page === "servers" && session.id === shownSession,
        open: () => {
          const { setActiveTab, setVisible } = useServerSessionStore.getState();
          setActiveTab(session.id);
          setVisible(true);
          useAppTabStore.getState().openPath("/servers");
        },
      };
    });
    const databases = connections
      .filter((c) => activePoolIds.has(c.id) || c.id in lostPools)
      .map((c): OpenThing => {
        const isLost = !activePoolIds.has(c.id);
        return {
          id: `db:${c.id}`,
          title: c.name,
          detail: [ENGINES[c.engine] ?? c.engine, c.host].filter(Boolean).join(", "),
          icon: Database,
          tile: "database",
          tone: isLost ? "failed" : "ok",
          status: isLost ? "Connection lost" : "Connected",
          isShown: page === "database" && c.id === shownDatabase,
          open: () => {
            useDbStore.getState().openWorkspace(c.id);
            useAppTabStore.getState().openPath("/database");
          },
        };
      });
    return [...servers, ...databases];
  }, [page, sessions, shownSession, connections, activePoolIds, lostPools, shownDatabase]);
}

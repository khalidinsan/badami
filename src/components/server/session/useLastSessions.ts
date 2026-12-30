import { useServerSessionStore, type SessionType } from "@/stores/serverSessionStore";
import { useServerStore } from "@/stores/serverStore";

const NAMES: Record<SessionType, string> = { terminal: "terminal", files: "files", ide: "code" };

/** The sessions of the last time that can still be opened, and how. */
export function useLastSessions() {
  const lastSessions = useServerSessionStore((s) => s.lastSessions);
  const servers = useServerStore((s) => s.servers);
  const { reopenLastSessions, dismissLastSessions } = useServerSessionStore.getState();
  const names = lastSessions.flatMap(({ serverId, type }) => {
    const server = servers.find((s) => s.id === serverId);
    return server ? [`${server.name} ${NAMES[type]}`] : [];
  });
  return { names, reopen: () => reopenLastSessions(servers), dismiss: dismissLastSessions };
}

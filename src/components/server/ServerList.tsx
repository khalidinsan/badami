import { useEffect, useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SkeletonSwap } from "@/components/ui/motion";
import { EmptyState } from "@/components/ui/view-state";
import { SERVERS_PAGE, shownSession, useServerSessionStore } from "@/stores/serverSessionStore";
import { useServerStore } from "@/stores/serverStore";
import { LoadFailed } from "./LoadFailed";
import { openServerForm } from "./openServerForm";
import { ServerCards, ServerCardsLoading } from "./ServerCard";
import { OpenSessionsButton, ServerSessionOutlet } from "./ServerSessionHost";

interface ServerListProps {
  projectId?: string;
}

export function ServerList({ projectId }: ServerListProps) {
  const { servers: allServers, serversLoaded, serversError, loadServers } = useServerStore();
  const [savedId, setSavedId] = useState<string | null>(null);
  const place = projectId ?? SERVERS_PAGE;
  const sessionsVisible = useServerSessionStore((s) => shownSession(s, place) !== null);

  const servers = useMemo(
    () =>
      projectId
        ? allServers
            .filter((s) => s.project_id === projectId)
            .sort(
              (a, b) => a.sort_order - b.sort_order || b.created_at.localeCompare(a.created_at),
            )
        : allServers,
    [allServers, projectId],
  );

  useEffect(() => {
    void loadServers();
  }, [loadServers]);

  useEffect(() => {
    if (!savedId) return;
    const timer = setTimeout(() => setSavedId(null), 3000);
    return () => clearTimeout(timer);
  }, [savedId]);

  // Full-content session view
  if (sessionsVisible) return <ServerSessionOutlet place={place} />;

  const addButton = (
    <Button onClick={() => openServerForm({ projectId, onSaved: setSavedId })}>
      <Plus />
      Add server
    </Button>
  );

  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 overflow-auto px-6 pt-4 pb-24">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <h2 className="mr-auto font-display text-[17px] font-semibold">Servers</h2>
          <OpenSessionsButton place={place} />
          {servers.length > 0 && addButton}
        </div>

        <SkeletonSwap loading={!serversLoaded && !serversError} skeleton={<ServerCardsLoading />}>
          {!serversLoaded ? (
            <LoadFailed title="Couldn't load your servers" error={serversError} onRetry={() => void loadServers()} />
          ) : servers.length === 0 ? (
            <EmptyState
              art="server"
              title="No servers in this project"
              description="Open terminals and files from here."
              action={addButton}
            />
          ) : (
            <ServerCards place={place} servers={servers} highlightedId={savedId} onSaved={setSavedId} />
          )}
        </SkeletonSwap>
      </div>
    </div>
  );
}

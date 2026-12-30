import { useEffect, useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SERVER_GRID, ServerCard, ServerCardsLoading } from "./ServerCard";
import { ServerForm } from "./ServerForm";
import { OpenSessionsButton, ServerSessionOutlet } from "./ServerSessionHost";
import { useServerSessionStore } from "@/stores/serverSessionStore";
import { useServerStore } from "@/stores/serverStore";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import type { ServerCredentialRow } from "@/types/db";
import { toast } from "sonner";

interface ServerListProps {
  projectId?: string;
}

export function ServerList({ projectId }: ServerListProps) {
  const { servers: allServers, serversLoaded, serversError, loadServers, deleteServer } =
    useServerStore();
  const [formOpen, setFormOpen] = useState(false);
  const [editingServer, setEditingServer] = useState<ServerCredentialRow | null>(null);
  const { visible: sessionsVisible, openSession } = useServerSessionStore();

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

  const handleEdit = (server: ServerCredentialRow) => {
    setEditingServer(server);
    setFormOpen(true);
  };

  const handleOpenTerminal = (server: ServerCredentialRow) => {
    if (server.protocol !== "ssh") {
      toast.error("Terminal is only available for SSH servers");
      return;
    }
    openSession(server, "terminal");
  };

  const handleOpenFileManager = (server: ServerCredentialRow) => {
    openSession(server, "files");
  };

  const handleOpenIDE = (server: ServerCredentialRow) => {
    openSession(server, "ide");
  };

  const handleFormClose = (open: boolean) => {
    setFormOpen(open);
    if (!open) {
      setEditingServer(null);
    }
  };

  // Full-content session view
  if (sessionsVisible) return <ServerSessionOutlet />;

  const addServer = () => {
    setEditingServer(null);
    setFormOpen(true);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 overflow-auto px-6 pt-4 pb-24">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <h2 className="mr-auto font-display text-[17px] font-semibold">Servers</h2>
          <OpenSessionsButton />
          {servers.length > 0 && (
            <Button onClick={addServer}>
              <Plus />
              Add server
            </Button>
          )}
        </div>

        {!serversLoaded ? (
          serversError ? (
            <ErrorState
              title="Couldn't load the servers"
              error={serversError}
              onRetry={() => void loadServers()}
            />
          ) : (
            <ServerCardsLoading />
          )
        ) : servers.length === 0 ? (
          <EmptyState
            art="server"
            title="No servers in this project"
            description="Add one to open its terminal and files from here."
            action={
              <Button onClick={addServer}>
                <Plus />
                Add server
              </Button>
            }
          />
        ) : (
          <div className={SERVER_GRID}>
            {servers.map((server) => (
              <ServerCard
                key={server.id}
                server={server}
                onEdit={handleEdit}
                onDelete={deleteServer}
                onOpenTerminal={handleOpenTerminal}
                onOpenFileManager={handleOpenFileManager}
                onOpenIDE={handleOpenIDE}
              />
            ))}
          </div>
        )}
      </div>

      {/* Form */}
      <ServerForm
        open={formOpen}
        onOpenChange={handleFormClose}
        projectId={projectId}
        server={editingServer}
      />
    </div>
  );
}

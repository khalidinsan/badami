import { useEffect, useMemo, useState } from "react";
import { Plus, Server } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ServerCard } from "./ServerCard";
import { ServerForm } from "./ServerForm";
import { OpenSessionsButton, ServerSessionOutlet } from "./ServerSessionHost";
import { useServerSessionStore } from "@/stores/serverSessionStore";
import { useServerStore } from "@/stores/serverStore";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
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

  if (!serversLoaded) {
    return serversError ? (
      <ErrorState
        title="Couldn't load the servers"
        error={serversError}
        onRetry={() => void loadServers()}
      />
    ) : (
      <LoadingState label="Loading servers..." />
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 overflow-auto">
        <div className="p-6">
          {/* Header */}
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">
              Servers
            </h2>
            <div className="flex items-center gap-2">
              <OpenSessionsButton />
              <Button
                size="sm"
                className="h-8 gap-1.5 text-xs"
                onClick={() => {
                  setEditingServer(null);
                  setFormOpen(true);
                }}
              >
                <Plus className="h-3.5 w-3.5" />
                Add Server
              </Button>
            </div>
          </div>

          {/* List */}
          {servers.length === 0 ? (
            <EmptyState
              className="rounded-xl border border-dashed border-border/60"
              icon={Server}
              title="No servers yet"
              description="Add a server to connect via SSH, SFTP, or FTP."
              action={
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-1.5"
                  onClick={() => {
                    setEditingServer(null);
                    setFormOpen(true);
                  }}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Server
                </Button>
              }
            />
          ) : (
            <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))]">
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

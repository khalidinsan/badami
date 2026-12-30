import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { getConnectionById } from "@/db/queries/dbClient";
import { useDbStore } from "@/stores/dbStore";
import { useAppTabStore } from "@/stores/appTabStore";
import { useDbConnection } from "@/hooks/useDbConnection";
import { useCloseInnerTab, useTabActive, useUnsavedInTab } from "@/components/layout/TabActive";
import { ConnectionList } from "@/components/database/ConnectionList";
import { ConnectPanel } from "@/components/database/ConnectPanel";
import { ConnectionForm } from "@/components/database/ConnectionForm";
import { DbWorkspace } from "@/components/database/DbWorkspace";
import { PasswordDialog } from "@/components/database/PasswordDialog";
import { useConfirmStore } from "@/lib/confirm";
import { toastError } from "@/lib/errors";
import { useOpenIntent } from "@/lib/openIntent";
import type { DbConnectionRow } from "@/types/db";

export const Route = createFileRoute("/database/")({
  component: () => null,
});

export function DatabasePage() {
  const { tabId } = useTabActive();
  const connections = useDbStore((s) => s.connections);
  const activePoolIds = useDbStore((s) => s.activePoolIds);
  const lostPools = useDbStore((s) => s.lostPools);
  const viewMode = useDbStore((s) => s.viewMode);
  const activeConnectionId = useDbStore((s) => s.activeConnectionId);
  const setViewMode = useDbStore((s) => s.setViewMode);
  const hasUnsaved = useDbStore((s) => s.dirtyTabIds.size > 0);
  useUnsavedInTab(hasUnsaved ? "Database" : null);
  const {
    open,
    disconnect,
    remove,
    opening,
    closeOpening,
    retryOpening,
    openNow,
    askPassword,
    passwordRequest,
    submitPassword,
    cancelPassword,
  } = useDbConnection();
  const [form, setForm] = useState<{ connection: DbConnectionRow | null } | null>(null);

  // Every open connection keeps its workspace, so results, edits, and running
  // queries survive a look at the list or at another connection.
  const workspaces = connections.filter((c) => activePoolIds.has(c.id) || c.id in lostPools);
  const visibleId =
    viewMode === "workspace" ? workspaces.find((c) => c.id === activeConnectionId)?.id : undefined;

  useOpenIntent("database", (intent) => {
    if (intent.type === "create") {
      setForm({ connection: null });
      return;
    }
    getConnectionById(intent.id).then(
      (conn) => {
        if (!conn) {
          toast.error("This connection no longer exists");
          return;
        }
        if (!useDbStore.getState().activePoolIds.has(conn.id)) setViewMode("connections");
        void open(conn);
      },
      (err) => toastError("Couldn't open the connection", err),
    );
  });

  useCloseInnerTab(() => {
    // Don't close what is behind an open form or question
    if (form || passwordRequest || useConfirmStore.getState().queue.length > 0) return true;
    const { tabs, activeTabIds, dirtyTabIds, confirmLoss, requestCloseTabs } =
      useDbStore.getState();
    const tab = visibleId && tabs.find((t) => t.id === activeTabIds[visibleId]);
    if (tab && tab.type !== "objects") {
      void requestCloseTabs([tab.id]);
      return true;
    }
    // Nothing to close inside, so the whole page would go
    const page = useAppTabStore.getState().tabs.find((t) => t.id === tabId);
    if (!page || page.pinned || dirtyTabIds.size === 0) return false;
    void confirmLoss([...dirtyTabIds], "Close Database?").then((proceed) => {
      if (proceed) useAppTabStore.getState().closeTab(page.id);
    });
    return true;
  });

  return (
    <>
      {workspaces.map((conn) => (
        <div key={conn.id} className={conn.id === visibleId ? "h-full" : "hidden"}>
          <DbWorkspace
            connection={conn}
            isVisible={conn.id === visibleId}
            onBackToList={() => {
              closeOpening();
              setViewMode("connections");
            }}
            onReconnect={() => void open(conn)}
            onDisconnect={() => void disconnect(conn)}
          />
        </div>
      ))}

      {!visibleId && opening && (
        <ConnectPanel
          key={`connect-${opening.id}`}
          connection={opening}
          onBack={closeOpening}
          onRetry={retryOpening}
          onAskPassword={askPassword}
          onEdit={() => setForm({ connection: opening })}
          onOpenNow={openNow}
        />
      )}

      {!visibleId && !opening && (
        <ConnectionList
          onNewConnection={() => setForm({ connection: null })}
          onEditConnection={(connection) => setForm({ connection })}
          onOpen={(conn, sql) => void open(conn, sql)}
          onDisconnect={(conn) => void disconnect(conn)}
          onDelete={(conn) => void remove(conn)}
        />
      )}

      {form && <ConnectionForm connection={form.connection} onClose={() => setForm(null)} />}

      {passwordRequest && (
        <PasswordDialog
          key={`password-${passwordRequest.connection.id}`}
          request={passwordRequest}
          onSubmit={(password, save) => void submitPassword(password, save)}
          onCancel={cancelPassword}
        />
      )}
    </>
  );
}

import { useState } from "react";
import { ConnectionList } from "@/components/database/ConnectionList";
import { ConnectionForm } from "@/components/database/ConnectionForm";
import { PasswordDialog } from "@/components/database/PasswordDialog";
import { useDbConnection } from "@/hooks/useDbConnection";
import { useAppTabStore } from "@/stores/appTabStore";
import type { DbConnectionRow } from "@/types/db";

interface ProjectDatabasePanelProps {
  projectId: string;
}

export function ProjectDatabasePanel({ projectId }: ProjectDatabasePanelProps) {
  const { open, disconnect, remove, passwordRequest, submitPassword, cancelPassword } =
    useDbConnection(() => useAppTabStore.getState().openPath("/database"));
  const [form, setForm] = useState<{ connection: DbConnectionRow | null } | null>(null);

  return (
    <div className="flex h-full flex-col">
      <ConnectionList
        projectId={projectId}
        onNewConnection={() => setForm({ connection: null })}
        onEditConnection={(connection) => setForm({ connection })}
        onOpen={(conn) => void open(conn)}
        onDisconnect={(conn) => void disconnect(conn)}
        onDelete={(conn) => void remove(conn)}
      />

      {form && (
        <ConnectionForm
          connection={form.connection}
          defaultProjectId={projectId}
          onClose={() => setForm(null)}
        />
      )}

      {passwordRequest && (
        <PasswordDialog
          key={passwordRequest.connection.id}
          request={passwordRequest}
          onSubmit={(password, save) => void submitPassword(password, save)}
          onCancel={cancelPassword}
        />
      )}
    </div>
  );
}

import { Plus, Key } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import { CredentialCard } from "./CredentialCard";
import { CredentialShell, useCredentialViews } from "./CredentialShell";
import { confirmDeleteCredential } from "./deleteCredential";
import { useCredentials } from "@/hooks/useCredentials";

interface CredentialListProps {
  projectId: string;
}

/** The credentials of one project. */
export function CredentialList({ projectId }: CredentialListProps) {
  const { credentials, loaded, error, reload } = useCredentials(projectId);
  const views = useCredentialViews();

  return (
    <CredentialShell views={views} defaultProjectId={projectId}>
      <div className="flex h-full flex-col">
        <div className="flex items-center justify-between border-b border-border/40 px-6 py-3">
          <p className="text-xs text-muted-foreground">
            {loaded && `${credentials.length} credential${credentials.length !== 1 ? "s" : ""}`}
          </p>
          <Button size="sm" className="h-7 gap-1.5 text-xs" onClick={views.add}>
            <Plus className="h-3 w-3" />
            Add
          </Button>
        </div>

        <div className="flex-1 overflow-auto">
          {!loaded ? (
            error !== null ? (
              <ErrorState title="Couldn't load credentials" error={error} onRetry={reload} />
            ) : (
              <LoadingState label="Loading credentials..." />
            )
          ) : credentials.length === 0 ? (
            <EmptyState
              icon={Key}
              title="No credentials yet"
              description="Add credentials to store passwords, API keys, and more"
              action={
                <Button size="sm" variant="outline" className="gap-1.5" onClick={views.add}>
                  <Plus className="h-3.5 w-3.5" />
                  Add credential
                </Button>
              }
            />
          ) : (
            <div className="grid gap-3 p-6 sm:grid-cols-2 lg:grid-cols-3">
              {credentials.map((cred) => (
                <CredentialCard
                  key={cred.id}
                  credential={cred}
                  onEdit={views.edit}
                  onDelete={confirmDeleteCredential}
                  onOpen={(c) => views.view(c.id)}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </CredentialShell>
  );
}

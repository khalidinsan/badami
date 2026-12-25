import { useEffect, useState, type ReactNode } from "react";
import { useCredentialStore } from "@/stores/credentialStore";
import type { CredentialRow } from "@/types/db";
import { CredentialDetail } from "./CredentialDetail";
import { CredentialForm } from "./CredentialForm";
import { VaultGate } from "./VaultGate";

/** What a credentials screen shows besides its list: a detail view and the form. */
export function useCredentialViews() {
  const [viewingId, setViewingId] = useState<string | null>(null);
  // The number gives every opened form its own state
  const [form, setForm] = useState<{ number: number; credential: CredentialRow | null } | null>(
    null,
  );
  const openForm = (credential: CredentialRow | null) =>
    setForm((current) => ({ number: (current?.number ?? 0) + 1, credential }));

  return {
    viewingId,
    view: setViewingId,
    form,
    add: () => openForm(null),
    edit: (credential: CredentialRow) => openForm(credential),
    closeForm: () => setForm(null),
  };
}

interface CredentialShellProps {
  views: ReturnType<typeof useCredentialViews>;
  defaultProjectId?: string;
  /** The list, shown while no credential is open */
  children: ReactNode;
}

export function CredentialShell({ views, defaultProjectId, children }: CredentialShellProps) {
  const reload = useCredentialStore((s) => s.loadAllCredentials);
  useEffect(() => {
    reload();
  }, [reload]);

  const viewing = useCredentialStore((s) => s.credentials.find((c) => c.id === views.viewingId));
  return (
    <>
      <VaultGate>
        {viewing ? (
          <CredentialDetail
            key={viewing.id}
            credential={viewing}
            onBack={() => views.view(null)}
            onEdit={views.edit}
          />
        ) : (
          children
        )}
      </VaultGate>
      {/* Outside the gate, so locking the vault doesn't lose what was typed */}
      {views.form && (
        <CredentialForm
          key={views.form.number}
          credential={views.form.credential}
          defaultProjectId={defaultProjectId}
          onClose={views.closeForm}
        />
      )}
    </>
  );
}

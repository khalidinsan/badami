import { useEffect, useState, type ReactNode } from "react";
import { MousePointerClick } from "lucide-react";
import { EmptyState } from "@/components/ui/view-state";
import { cn } from "@/lib/utils";
import { useCredentialStore } from "@/stores/credentialStore";
import type { CredentialRow } from "@/types/db";
import { CredentialDetail } from "./CredentialDetail";
import { CredentialForm } from "./CredentialForm";
import { MoveDialog } from "./MoveDialog";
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

  const [moving, setMoving] = useState<CredentialRow[] | null>(null);

  return {
    moving,
    move: setMoving,
    viewingId,
    view: setViewingId,
    form,
    add: () => openForm(null),
    edit: (credential: CredentialRow) => openForm(credential),
    closeForm: () => setForm(null),
  };
}

export type CredentialViews = ReturnType<typeof useCredentialViews>;

interface CredentialShellProps {
  views: CredentialViews;
  defaultProjectId?: string;
  projectName?: (credential: CredentialRow) => string | undefined;
  /** Shown instead of the list and the details: nothing saved yet, or a failed load */
  instead?: ReactNode;
  /** Dialogs that lose their secrets when the vault locks */
  extra?: ReactNode;
  /** The list. Narrow pages show it only while no credential is open. */
  children: ReactNode;
}

export function CredentialShell({
  views,
  defaultProjectId,
  projectName,
  instead,
  extra,
  children,
}: CredentialShellProps) {
  const reload = useCredentialStore((s) => s.loadAllCredentials);
  useEffect(() => {
    reload();
  }, [reload]);

  const viewing = useCredentialStore((s) => [...s.credentials, ...s.trash].find((c) => c.id === views.viewingId));
  return (
    <>
      <VaultGate>
        {instead ?? (
          <div className="@container/vault h-full">
            <div className="flex h-full gap-4 px-6 pb-6">
              <section
                aria-label="Items"
                className={cn(
                  "surface-card @container/list min-w-0 flex-1 flex-col overflow-hidden @3xl/vault:flex @3xl/vault:max-w-[500px] @3xl/vault:flex-[0_0_44%]",
                  viewing ? "hidden" : "flex",
                )}
              >
                {children}
              </section>
              <section
                aria-label="Details"
                className={cn(
                  "surface-card min-w-0 flex-1 flex-col overflow-hidden @3xl/vault:flex",
                  viewing ? "flex" : "hidden",
                )}
              >
                {viewing ? (
                  <CredentialDetail
                    key={viewing.id}
                    credential={viewing}
                    projectName={projectName?.(viewing)}
                    onBack={() => views.view(null)}
                    onEdit={views.edit}
                    onMove={views.move}
                  />
                ) : (
                  <EmptyState
                    icon={MousePointerClick}
                    title="Nothing selected"
                    description="Pick an item to see its details. Secrets stay hidden until you reveal them."
                    className="flex-1"
                  />
                )}
              </section>
            </div>
          </div>
        )}
        {extra}
        {views.moving && <MoveDialog credentials={views.moving} onClose={() => views.move(null)} />}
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

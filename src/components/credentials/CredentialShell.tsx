import { useEffect, useState, type ReactNode } from "react";
import { Dices, FileUp, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/view-state";
import { cn } from "@/lib/utils";
import { useCredentialStore } from "@/stores/credentialStore";
import type { CredentialRow } from "@/types/db";
import { CredentialDetail } from "./CredentialDetail";
import { CredentialForm } from "./CredentialForm";
import { HistoryDialog } from "./HistoryDialog";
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
  const [historyOf, setHistoryOf] = useState<CredentialRow | null>(null);
  /** The item that was just saved. The number tells two times apart. */
  const [marked, setMarked] = useState<{ id: string; number: number } | null>(null);

  return {
    moving,
    historyOf,
    history: setHistoryOf,
    marked,
    mark: (id: string) => setMarked((current) => ({ id, number: (current?.number ?? 0) + 1 })),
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
  /** More to do while no item is open */
  onGenerate?: () => void;
  onImport?: () => void;
  /** Suggest a master password */
  nudge?: boolean;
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
  onGenerate,
  onImport,
  nudge,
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
      <VaultGate nudge={nudge}>
        {instead ?? (
          <div className="@container/vault h-full">
            <div className="flex h-full gap-4 px-6 pb-6">
              <section
                aria-label="Items"
                data-back=""
                className={cn(
                  "surface-card @container/list @max-3xl/vault:motion-step min-w-0 flex-1 flex-col overflow-hidden @3xl/vault:flex @3xl/vault:max-w-[500px] @3xl/vault:flex-[0_0_44%]",
                  viewing ? "hidden" : "flex",
                )}
              >
                {children}
              </section>
              <section
                aria-label="Details"
                className={cn(
                  "surface-card @max-3xl/vault:motion-step min-w-0 flex-1 flex-col overflow-hidden @3xl/vault:flex",
                  viewing ? "flex" : "hidden",
                )}
              >
                {viewing ? (
                  <CredentialDetail
                    key={viewing.id}
                    credential={viewing}
                    projectName={projectName?.(viewing)}
                    views={views}
                  />
                ) : (
                  <EmptyState
                    art="vault"
                    title="Pick an item"
                    description="Or do one of these."
                    action={
                      <div className="flex flex-wrap justify-center gap-2">
                        <Button size="sm" onClick={views.add}>
                          <Plus />
                          Add item
                        </Button>
                        {onGenerate && (
                          <Button size="sm" variant="secondary" onClick={onGenerate}>
                            <Dices />
                            Generate
                          </Button>
                        )}
                        {onImport && (
                          <Button size="sm" variant="secondary" onClick={onImport}>
                            <FileUp />
                            Import
                          </Button>
                        )}
                      </div>
                    }
                    className="flex-1 [&_img]:size-32"
                  />
                )}
              </section>
            </div>
          </div>
        )}
        {extra}
        {views.historyOf && <HistoryDialog credential={views.historyOf} onClose={() => views.history(null)} />}
        {views.moving && <MoveDialog credentials={views.moving} onClose={() => views.move(null)} />}
      </VaultGate>
      {/* Outside the gate, so locking the vault doesn't lose what was typed */}
      {views.form && (
        <CredentialForm
          key={views.form.number}
          credential={views.form.credential}
          defaultProjectId={defaultProjectId}
          onClose={views.closeForm}
          onSaved={(id) => {
            views.mark(id);
            // A new one opens
            if (!views.form!.credential) views.view(id);
          }}
        />
      )}
    </>
  );
}

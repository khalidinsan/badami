import { useEffect, useRef, useState } from "react";
import { Pencil, Plus, Settings2, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useVariableDraft } from "@/hooks/useVariableDraft";
import { confirmAction } from "@/lib/confirm";
import { toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useApiStore } from "@/stores/apiStore";
import type { ApiEnvironmentRow } from "@/types/db";
import { EnvironmentDot } from "./EnvironmentSelector";
import { VariableTable } from "./VariableTable";

interface EnvironmentEditorProps {
  open: boolean;
  onClose: () => void;
  collectionId: string;
}

const NO_ENVIRONMENTS: ApiEnvironmentRow[] = [];
const SUGGESTED_NAMES = ["Development", "Staging", "Production", "Local"];

export function EnvironmentEditor({ open, onClose, collectionId }: EnvironmentEditorProps) {
  const environments = useApiStore((s) => s.environments[collectionId] ?? NO_ENVIRONMENTS);
  const { createEnvironment, renameEnvironment, deleteEnvironment } = useApiStore.getState();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const cancelRename = useRef(false);

  // Start with the environment in use.
  useEffect(() => {
    if (!open) return;
    const list = useApiStore.getState().environments[collectionId] ?? NO_ENVIRONMENTS;
    setSelectedId((list.find((e) => e.is_active === 1) ?? list[0])?.id ?? null);
    setRenaming(null);
  }, [open, collectionId]);

  const selected = environments.find((e) => e.id === selectedId) ?? null;
  const draft = useVariableDraft(selected && { kind: "environment", id: selected.id }, open);
  const confirmLeave = () => draft.confirmLeave(selected?.name ?? "the variables");

  const handleSelect = async (id: string) => {
    if (id !== selectedId && (await confirmLeave())) setSelectedId(id);
  };

  const handleCreate = async () => {
    if (busy || !(await confirmLeave())) return;
    setBusy(true);
    try {
      const taken = environments.map((e) => e.name);
      const name = SUGGESTED_NAMES.find((n) => !taken.includes(n)) ?? "New Environment";
      const id = await createEnvironment(collectionId, name);
      setSelectedId(id);
      setRenaming({ id, name });
    } catch (err) {
      toastError("Couldn't create the environment", err);
    } finally {
      setBusy(false);
    }
  };

  const handleRename = async (environment: ApiEnvironmentRow) => {
    const name = renaming?.name.trim();
    setRenaming(null);
    if (cancelRename.current || !name || name === environment.name) return;
    try {
      await renameEnvironment(environment, name);
    } catch (err) {
      toastError("Couldn't rename the environment", err);
    }
  };

  const handleDelete = async (environment: ApiEnvironmentRow) => {
    const confirmed = await confirmAction({
      title: `Delete "${environment.name}"?`,
      description:
        "All variables in this environment are lost. Requests that use them stop working until you add the variables elsewhere.",
      confirmLabel: "Delete environment",
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await deleteEnvironment(environment);
      if (environment.id === selectedId) {
        setSelectedId(environments.find((e) => e.id !== environment.id)?.id ?? null);
      }
    } catch (err) {
      toastError("Couldn't delete the environment", err);
    }
  };

  const startRename = (environment: ApiEnvironmentRow) => {
    cancelRename.current = false;
    setRenaming({ id: environment.id, name: environment.name });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={async (next) => {
        if (!next && (await confirmLeave())) onClose();
      }}
    >
      <DialogContent
        className="gap-0 p-0 sm:max-w-3xl"
        aria-describedby={undefined}
        onEscapeKeyDown={(e) => {
          // Escape only ends the renaming.
          if (renaming) e.preventDefault();
        }}
      >
        <DialogHeader className="border-b border-border/50 px-4 py-3">
          <DialogTitle className="flex items-center gap-2 text-sm">
            <Settings2 className="h-4 w-4" />
            Environment Variables
          </DialogTitle>
        </DialogHeader>

        <div className="flex min-h-[400px]">
          <div className="w-48 shrink-0 border-r border-border/50 p-2">
            <div className="mb-2 flex items-center justify-between px-1">
              <span className="text-[11px] font-medium text-muted-foreground">Environments</span>
              <Button
                variant="ghost"
                size="icon"
                className="h-5 w-5"
                title="New environment"
                aria-label="New environment"
                disabled={busy}
                onClick={handleCreate}
              >
                <Plus className="h-3.5 w-3.5" />
              </Button>
            </div>
            <div className="space-y-0.5">
              {environments.map((e) =>
                renaming?.id === e.id ? (
                  <input
                    key={e.id}
                    autoFocus
                    onFocus={(ev) => ev.target.select()}
                    value={renaming.name}
                    aria-label="Environment name"
                    onChange={(ev) => setRenaming({ id: e.id, name: ev.target.value })}
                    onBlur={() => void handleRename(e)}
                    onKeyDown={(ev) => {
                      if (ev.key !== "Enter" && ev.key !== "Escape") return;
                      cancelRename.current = ev.key === "Escape";
                      ev.currentTarget.blur();
                    }}
                    className="h-7 w-full rounded-md bg-muted/60 px-2 text-xs outline-none"
                  />
                ) : (
                  <div key={e.id} className="group flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void handleSelect(e.id)}
                      onDoubleClick={() => startRename(e)}
                      aria-current={selectedId === e.id}
                      className={cn(
                        "flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs transition-colors",
                        selectedId === e.id ? "bg-accent font-medium" : "hover:bg-accent/50",
                      )}
                    >
                      <EnvironmentDot name={e.name} />
                      <span className="truncate">{e.name}</span>
                    </button>
                    <div className="flex shrink-0 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-5 w-5 text-muted-foreground"
                        title="Rename"
                        aria-label={`Rename ${e.name}`}
                        onClick={() => startRename(e)}
                      >
                        <Pencil className="h-2.5 w-2.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-5 w-5 text-destructive"
                        title="Delete"
                        aria-label={`Delete ${e.name}`}
                        onClick={() => void handleDelete(e)}
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </Button>
                    </div>
                  </div>
                ),
              )}
              {environments.length === 0 && (
                <p className="px-2 py-4 text-center text-[11px] text-muted-foreground">
                  No environments
                </p>
              )}
            </div>
          </div>

          <div className="flex min-w-0 flex-1 flex-col">
            {selected ? (
              <VariableTable
                title={`Variables of ${selected.name}`}
                draft={draft}
                onClose={onClose}
              />
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3">
                <p className="text-xs text-muted-foreground">
                  An environment is a set of variables, such as Development or Production.
                </p>
                <Button size="sm" variant="outline" disabled={busy} onClick={handleCreate}>
                  Create environment
                </Button>
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

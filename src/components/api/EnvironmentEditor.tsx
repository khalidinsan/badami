import { useEffect, useRef, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/view-state";
import { useVariableDraft } from "@/hooks/useVariableDraft";
import { confirmAction } from "@/lib/confirm";
import { toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useApiStore } from "@/stores/apiStore";
import type { ApiEnvironmentRow } from "@/types/db";
import { EnvironmentDot, NO_ENVIRONMENTS } from "./EnvironmentMenu";
import { VariableTable } from "./VariableTable";

interface EnvironmentEditorProps {
  open: boolean;
  onClose: () => void;
  collectionId: string;
}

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
      const name = SUGGESTED_NAMES.find((n) => !taken.includes(n)) ?? "New environment";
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
        className="gap-0 overflow-hidden p-0 sm:max-w-3xl"
        aria-describedby={undefined}
        onEscapeKeyDown={(e) => {
          // Escape only ends the renaming.
          if (renaming) e.preventDefault();
        }}
      >
        <DialogHeader className="px-5 pt-5 pb-4">
          <DialogTitle>Environments</DialogTitle>
        </DialogHeader>

        <div className="flex min-h-[min(400px,60dvh)]">
          <div className="w-52 shrink-0 px-3 pb-3">
            <div className="mb-2 flex items-center justify-between px-1">
              <Button
                variant="secondary"
                size="sm"
                className="w-full"
                loading={busy}
                onClick={handleCreate}
              >
                <Plus />
                {busy ? "Creating" : "New environment"}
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
                    className="h-8 w-full rounded-xl bg-well px-3 text-[13px] outline-none focus:ring-2 focus:ring-ring"
                  />
                ) : (
                  <div
                    key={e.id}
                    className={cn(
                      "group flex items-center rounded-xl pr-1 transition-colors",
                      selectedId === e.id ? "bg-blue-soft" : "hover:bg-well",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => void handleSelect(e.id)}
                      onDoubleClick={() => startRename(e)}
                      aria-current={selectedId === e.id}
                      className={cn(
                        "flex h-8 min-w-0 flex-1 items-center gap-2 rounded-xl px-3 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        selectedId === e.id && "font-semibold text-blue-ink",
                      )}
                    >
                      <EnvironmentDot name={e.name} />
                      <span className="truncate">{e.name}</span>
                    </button>
                    <div className="flex shrink-0 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        className="text-muted-foreground"
                        title="Rename"
                        aria-label={`Rename ${e.name}`}
                        onClick={() => startRename(e)}
                      >
                        <Pencil className="size-3" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        className="text-muted-foreground hover:bg-danger-soft hover:text-danger-ink"
                        title="Delete"
                        aria-label={`Delete ${e.name}`}
                        onClick={() => void handleDelete(e)}
                      >
                        <Trash2 className="size-3" />
                      </Button>
                    </div>
                  </div>
                ),
              )}
              {environments.length === 0 && (
                <p className="px-2 py-3 text-center text-xs text-muted-foreground">
                  No environments yet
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
              <EmptyState
                art="api"
                title="One request, many places"
                description="An environment is a set of variables, such as Development or Production. Switch it, and every request uses the other values."
                className="flex-1"
                action={
                  <Button loading={busy} onClick={handleCreate}>
                    <Plus />
                    {busy ? "Creating" : "Create environment"}
                  </Button>
                }
              />
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

import { useEffect, useState } from "react";
import { AnimatePresence } from "framer-motion";
import { Globe, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { InlineNameForm } from "@/components/database/InlineNameForm";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { MenuDef } from "@/components/ui/menu";
import { ListRow } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { EmptyState } from "@/components/ui/view-state";
import { useVariableDraft } from "@/hooks/useVariableDraft";
import { confirmAction } from "@/lib/confirm";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useApiStore } from "@/stores/apiStore";
import type { ApiEnvironmentRow } from "@/types/db";
import { EnvironmentDot, NO_ENVIRONMENTS } from "./EnvironmentMenu";
import { VariableDialog } from "./VariableDialog";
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
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ title: string; reason: string } | null>(null);
  const collection = useApiStore((s) => s.collections.find((c) => c.id === collectionId)?.name ?? "this collection");

  // Start with the environment in use.
  useEffect(() => {
    if (!open) return;
    const list = useApiStore.getState().environments[collectionId] ?? NO_ENVIRONMENTS;
    setSelectedId((list.find((e) => e.is_active === 1) ?? list[0])?.id ?? null);
    setRenamingId(null);
    setFailure(null);
  }, [open, collectionId]);

  const selected = environments.find((e) => e.id === selectedId) ?? null;
  const draft = useVariableDraft(selected && { kind: "environment", id: selected.id }, open);
  const confirmLeave = () => draft.confirmLeave(selected?.name ?? "the variables");

  const handleSelect = async (id: string) => {
    if (id !== selectedId && (await confirmLeave())) setSelectedId(id);
  };

  const attempt = async (title: string, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      await action();
    } catch (err) {
      console.error(title, err);
      setFailure({ title, reason: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async () => {
    if (busy || !(await confirmLeave())) return;
    await attempt("Couldn't create the environment", async () => {
      const taken = environments.map((e) => e.name);
      const name = SUGGESTED_NAMES.find((n) => !taken.includes(n)) ?? "New environment";
      const id = await createEnvironment(collectionId, name);
      setSelectedId(id);
      setRenamingId(id);
    });
  };

  const handleRename = (environment: ApiEnvironmentRow, name: string) =>
    attempt("Couldn't rename the environment", async () => {
      await renameEnvironment(environment, name);
      setRenamingId(null);
    });

  const handleDelete = async (environment: ApiEnvironmentRow) => {
    const deleted = await confirmAction({
      title: `Delete “${environment.name}”?`,
      description: "Its variables go too. Requests that use them stop working until you add them elsewhere.",
      confirmLabel: "Delete environment",
      destructive: true,
      run: () => deleteEnvironment(environment),
      runningLabel: "Deleting",
      failedTitle: "Couldn't delete the environment",
    });
    if (!deleted) return;
    toast.success(`“${environment.name}” deleted`);
    setSelectedId((current) =>
      current === environment.id ? (environments.find((e) => e.id !== environment.id)?.id ?? null) : current,
    );
  };

  const menu = (environment: ApiEnvironmentRow) => (): MenuDef => ({
    groups: [
      { items: [{ label: "Rename", icon: Pencil, takesFocus: true, onSelect: () => setRenamingId(environment.id) }] },
    ],
    danger: [{ label: "Delete", icon: Trash2, onSelect: () => void handleDelete(environment) }],
  });

  return (
    <VariableDialog
      open={open}
      onClose={onClose}
      draft={draft}
      name={selected?.name ?? "the variables"}
      icon={Globe}
      title="Environments"
      description={`For ${collection}. Switch one, and every request uses its values.`}
      onEscape={() => {
        setRenamingId(null);
        return renamingId !== null;
      }}
    >
      {(link) =>
        selected ? (
          <div className="grid min-h-full grid-cols-[184px_minmax(0,1fr)] gap-5 max-[620px]:grid-cols-1">
            <div className="border-border pr-3 min-[621px]:border-r">
              <NoticeSlot className="pb-2">
                {failure && <Notice title={failure.title}>{failure.reason}</Notice>}
              </NoticeSlot>
              <AnimatePresence initial={false}>
                {environments.map((e) => (
                  <ListRow key={e.id} className="pb-0.5">
                    {renamingId === e.id ? (
                      <InlineNameForm
                        label="Environment name"
                        submitLabel="Rename"
                        initial={e.name}
                        busy={busy}
                        onSubmit={(name) => void handleRename(e, name)}
                        onCancel={() => setRenamingId(null)}
                      />
                    ) : (
                      <ContextMenu>
                        <ContextMenuTrigger asChild>
                          <div
                            className={cn(
                              "flex items-center rounded-xl pr-1 transition-colors",
                              selectedId === e.id ? "bg-blue-soft" : "hover:bg-well",
                            )}
                          >
                            <button
                              type="button"
                              onClick={() => void handleSelect(e.id)}
                              onDoubleClick={() => setRenamingId(e.id)}
                              aria-current={selectedId === e.id}
                              className={cn(
                                "flex h-[34px] min-w-0 flex-1 items-center gap-2.5 rounded-xl px-3 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                selectedId === e.id && "font-semibold text-blue-ink",
                              )}
                            >
                              <EnvironmentDot name={e.name} />
                              <span className="truncate">{e.name}</span>
                            </button>
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <button
                                  type="button"
                                  aria-label={`More actions for ${e.name}`}
                                  className="press grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-track hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-track"
                                >
                                  <MoreHorizontal className="size-4" />
                                </button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" menu={menu(e)} />
                            </DropdownMenu>
                          </div>
                        </ContextMenuTrigger>
                        <ContextMenuContent menu={menu(e)} />
                      </ContextMenu>
                    )}
                  </ListRow>
                ))}
              </AnimatePresence>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="mt-1 text-blue-ink hover:text-blue-ink"
                onClick={() => void handleCreate()}
              >
                <Plus />
                New environment
              </Button>
            </div>
            <div key={selected.id} className="motion-page min-w-0">
              <VariableTable title={`Variables of ${selected.name}`} draft={draft} onLink={link} />
            </div>
          </div>
        ) : (
          <>
            <NoticeSlot>{failure && <Notice title={failure.title}>{failure.reason}</Notice>}</NoticeSlot>
            <EmptyState
              art="api"
              title="One request, many places"
              description="Development, Production: each keeps its own values. Switch it, and every request follows."
              action={
                <Button loading={busy} onClick={() => void handleCreate()}>
                  <Plus />
                  {busy ? "Creating" : "Create environment"}
                </Button>
              }
            />
          </>
        )
      }
    </VariableDialog>
  );
}

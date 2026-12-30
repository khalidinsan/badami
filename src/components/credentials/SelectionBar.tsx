import { Download, FolderInput, Star, Trash2, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCredentialStore } from "@/stores/credentialStore";
import type { CredentialRow } from "@/types/db";
import type { CredentialViews } from "./CredentialShell";
import { confirmPurge } from "./itemActions";
import type { ItemSelection } from "./useItemSelection";

/** What can be done with the chosen items. */
export function SelectionBar({
  selection,
  views,
  inTrash,
  onExport,
}: {
  selection: ItemSelection;
  views: CredentialViews;
  inTrash: boolean;
  onExport: (items: CredentialRow[]) => void;
}) {
  const { items, clear } = selection;
  if (items.length === 0) return null;
  const ids = items.map((c) => c.id);
  const allFavorite = items.every((c) => c.favorite === 1);
  const { setFavorite, trashCredentials, restoreCredentials } = useCredentialStore.getState();
  const action = (label: string, icon: React.ReactNode, run: () => void) => (
    <Button type="button" variant="ghost" size="icon-sm" aria-label={label} title={label} onClick={run}>
      {icon}
    </Button>
  );
  return (
    <div
      role="toolbar"
      aria-label="Chosen items"
      className="flex items-center gap-0.5 rounded-full bg-blue-soft py-0.5 pr-0.5 pl-3.5"
    >
      <p aria-live="polite" className="min-w-0 flex-1 truncate text-[13px] font-semibold text-blue-ink">
        {items.length} chosen
      </p>
      {inTrash ? (
        <>
          {action("Restore", <Undo2 />, () => {
            void restoreCredentials(ids);
            clear();
          })}
          {action("Delete for good", <Trash2 />, () => {
            void confirmPurge(items).then((done) => done && clear());
          })}
        </>
      ) : (
        <>
          {action(
            allFavorite ? "Take out of the favorites" : "Add to the favorites",
            <Star className={allFavorite ? "fill-current" : undefined} />,
            () => void setFavorite(ids, !allFavorite),
          )}
          {action("Move to a project", <FolderInput />, () => views.move(items))}
          {action("Export", <Download />, () => onExport(items))}
          {action("Move to the trash", <Trash2 />, () => {
            void trashCredentials(ids);
            clear();
          })}
        </>
      )}
      {action("Choose nothing", <X />, clear)}
    </div>
  );
}

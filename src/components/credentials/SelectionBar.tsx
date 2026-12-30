import { Download, FolderInput, Star, Trash2, Undo2, X, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RollingNumber } from "@/components/ui/motion";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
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
  /** A narrow list only has room for the icons */
  const action = (
    word: string,
    label: string,
    Icon: LucideIcon,
    run: () => void,
    { danger = false, pressed }: { danger?: boolean; pressed?: boolean } = {},
  ) => (
    <Tip label={label}>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        aria-label={label}
        aria-pressed={pressed}
        onClick={run}
        className={cn("h-7 text-blue-ink hover:bg-card/70 hover:text-blue-ink", danger && "text-danger-ink hover:text-danger-ink")}
      >
        <Icon className={cn("size-3.5", pressed && "fill-current")} />
        <span className="hidden @[380px]/list:inline">{word}</span>
      </Button>
    </Tip>
  );
  return (
    <div
      role="toolbar"
      aria-label="Selected items"
      className="flex h-9 animate-[view-state-in_160ms_ease-out] items-center rounded-full bg-blue-soft pr-1 pl-3.5"
    >
      <p aria-live="polite" className="flex min-w-0 flex-1 gap-1 truncate text-xs font-semibold text-blue-ink">
        <RollingNumber value={items.length} /> {inTrash ? "in the trash" : "selected"}
      </p>
      {inTrash ? (
        <>
          {action("Restore", "Restore", Undo2, () => {
            void restoreCredentials(ids);
            clear();
          })}
          {action(
            "Delete for good",
            "Delete for good",
            Trash2,
            () => void confirmPurge(items).then((done) => done && clear()),
            { danger: true },
          )}
        </>
      ) : (
        <>
          {action("Favorite", "Favorite", Star, () => void setFavorite(ids, !allFavorite), { pressed: allFavorite })}
          {action("Move", "Move to a project", FolderInput, () => views.move(items))}
          {action("Export", "Export", Download, () => onExport(items))}
          {action(
            "Trash",
            "Move to the trash",
            Trash2,
            () => {
              void trashCredentials(ids);
              clear();
            },
            { danger: true },
          )}
        </>
      )}
      {action("", "Clear selection", X, clear)}
    </div>
  );
}

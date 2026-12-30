import { useCallback, useEffect, useState } from "react";
import { Folder, Pencil, Star, StarOff, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import * as serverQueries from "@/db/queries/servers";
import { toastError } from "@/lib/errors";
import { baseName } from "@/lib/remoteFiles";
import { cn } from "@/lib/utils";
import type { FileBookmarkRow } from "@/types/db";

interface FavoritesButtonProps {
  serverId: string;
  path: string;
  disabled: boolean;
  onOpen: (path: string) => void;
}

/** Folders the user comes back to, kept with the server. */
export function FavoritesButton({ serverId, path, disabled, onOpen }: FavoritesButtonProps) {
  const [open, setOpen] = useState(false);
  const [favorites, setFavorites] = useState<FileBookmarkRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setFavorites(await serverQueries.getBookmarksByServer(serverId));
    } catch (err) {
      setError(err);
    }
  }, [serverId]);
  // Again when it opens: another session on this server may have changed them.
  useEffect(() => void load(), [load, open]);

  const change = async (what: string, action: () => Promise<unknown>) => {
    if (saving) return;
    setSaving(true);
    try {
      await action();
      await load();
    } catch (err) {
      toastError(`Couldn't ${what} the favorite`, err);
    } finally {
      setSaving(false);
    }
  };

  const current = favorites?.find((f) => f.remote_path === path);
  const toggle = () =>
    current
      ? change("remove", () => serverQueries.deleteBookmark(current.id))
      : change("add", () =>
          serverQueries.createBookmark({
            server_id: serverId,
            name: path === "/" ? "Top folder" : baseName(path),
            remote_path: path,
          }),
        );
  const rename = () => {
    if (!renaming) return;
    const name = renaming.name.trim();
    const { id } = renaming;
    setRenaming(null);
    if (name && name !== favorites?.find((f) => f.id === id)?.name) {
      void change("rename", () => serverQueries.updateBookmark(id, { name }));
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setRenaming(null);
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="Favorites" title="Favorites">
          <Star className={cn(current && "fill-almond text-almond")} />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-80 max-w-[calc(100vw-2rem)] p-1.5"
        onEscapeKeyDown={(e) => {
          // First out of the name, then out of the list
          if (!renaming) return;
          e.preventDefault();
          setRenaming(null);
        }}
      >
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start rounded-lg"
          disabled={saving || !favorites}
          onClick={() => void toggle()}
        >
          {current ? <StarOff /> : <Star />}
          <span className="truncate">
            {current ? "Remove this folder from favorites" : "Add this folder to favorites"}
          </span>
        </Button>
        <div className="-mx-1.5 my-1.5 h-px bg-border" />
        {error ? (
          <ErrorState compact title="Couldn't load the favorites" error={error} onRetry={() => void load()} />
        ) : !favorites ? (
          <LoadingState compact label="Loading favorites" />
        ) : favorites.length === 0 ? (
          <EmptyState compact icon={Star} title="No favorites yet" description="Add the folders you open often." />
        ) : (
          <ul className="max-h-72 overflow-y-auto">
            {favorites.map((favorite) =>
              renaming?.id === favorite.id ? (
                <li key={favorite.id} className="p-1">
                  <Input
                    autoFocus
                    value={renaming.name}
                    aria-label="Name of the favorite"
                    className="h-8"
                    onFocus={(e) => e.target.select()}
                    onChange={(e) => setRenaming({ id: favorite.id, name: e.target.value })}
                    onBlur={rename}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") rename();
                    }}
                  />
                </li>
              ) : (
                <li key={favorite.id} className="group flex items-center rounded-lg pr-1 hover:bg-track">
                  <button
                    disabled={disabled}
                    className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                    onClick={() => {
                      setOpen(false);
                      onOpen(favorite.remote_path);
                    }}
                  >
                    <Folder className="size-4 shrink-0 fill-primary text-primary" />
                    <span className="min-w-0">
                      <span className="block truncate text-[13px] font-medium">{favorite.name}</span>
                      <span className="block truncate font-mono text-[11px] text-muted-foreground" title={favorite.remote_path}>
                        {favorite.remote_path}
                      </span>
                    </span>
                  </button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Rename ${favorite.name}`}
                    title="Rename"
                    onClick={() => setRenaming({ id: favorite.id, name: favorite.name })}
                  >
                    <Pencil />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={saving}
                    aria-label={`Remove ${favorite.name}`}
                    title="Remove"
                    onClick={() => void change("remove", () => serverQueries.deleteBookmark(favorite.id))}
                  >
                    <X />
                  </Button>
                </li>
              ),
            )}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}

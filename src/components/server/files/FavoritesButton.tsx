import { useCallback, useEffect, useState } from "react";
import { AnimatePresence } from "framer-motion";
import { Folder, Pencil, Star, StarOff, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ListRow } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Plate } from "@/components/ui/plate";
import { Popover, PopoverContent, PopoverRow, PopoverRows, PopoverSeparator, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { Tip } from "@/components/ui/tooltip";
import * as serverQueries from "@/db/queries/servers";
import { toastError } from "@/lib/errors";
import { baseName } from "@/lib/remoteFiles";
import { explainRefusal } from "@/lib/serverErrors";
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
  /** What didn't work, in the popover itself */
  const [failure, setFailure] = useState<{ title: string; text: string } | null>(null);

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
    if (saving) return false;
    setSaving(true);
    setFailure(null);
    try {
      await action();
      await load();
      return true;
    } catch (err) {
      setFailure({ title: `Couldn't ${what} the favorite`, text: explainRefusal(err).text });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const remove = async (favorite: FileBookmarkRow) => {
    if (!(await change("remove", () => serverQueries.deleteBookmark(favorite.id)))) return;
    const bringBack = async () => {
      try {
        await serverQueries.createBookmark({
          server_id: serverId,
          name: favorite.name,
          remote_path: favorite.remote_path,
        });
        await load();
      } catch (err) {
        toastError(`Couldn't bring back ${favorite.name}`, err, () => void bringBack());
      }
    };
    toast.success(`Removed ${favorite.name}`, {
      icon: <Star />,
      action: { label: "Undo", onClick: () => void bringBack() },
    });
  };

  const current = favorites?.find((f) => f.remote_path === path);
  const toggle = () =>
    current
      ? remove(current)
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
        setFailure(null);
      }}
    >
      <Tip label="Favorites">
        <PopoverTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label="Favorites">
            <Star
              key={current ? "on" : "off"}
              className={cn(current && "motion-mark fill-almond text-almond")}
            />
          </Button>
        </PopoverTrigger>
      </Tip>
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
        <PopoverRows>
          <PopoverRow
            icon={current ? StarOff : Star}
            disabled={saving || !favorites}
            onClick={() => void toggle()}
          >
            {current ? "Remove this folder from favorites" : "Add this folder to favorites"}
          </PopoverRow>
          <PopoverSeparator />
          <NoticeSlot className="pb-1.5">
            {error !== null ? (
              <Notice
                title="Couldn't load the favorites"
                action={
                  <Button size="xs" variant="ghost" className="text-blue-ink" onClick={() => void load()}>
                    Try again
                  </Button>
                }
              >
                {explainRefusal(error).text}
              </Notice>
            ) : (
              failure && <Notice title={failure.title}>{failure.text}</Notice>
            )}
          </NoticeSlot>
          {!favorites && error === null && (
            <p role="status" className="flex items-center gap-2.5 px-2.5 py-2 text-[13px] text-ink-2">
              <Spinner className="text-blue-ink" />
              Loading favorites
            </p>
          )}
          {favorites?.length === 0 && (
            <div className="flex flex-col items-center gap-1 px-3 py-5 text-center">
              <Plate icon={Star} tone="almond" className="mb-2 size-9" />
              <p className="text-[13px] font-semibold">No favorites yet</p>
              <p className="text-xs text-muted-foreground">Add the folders you open often.</p>
            </div>
          )}
          <div className="max-h-72 overflow-y-auto">
            <AnimatePresence initial={false}>
              {favorites?.map((favorite) => (
                <ListRow key={favorite.id}>
                  {renaming?.id === favorite.id ? (
                    <div className="flex h-[46px] items-center gap-2.5 px-2.5">
                      <Folder className="size-4 shrink-0 fill-primary text-primary" />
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
                    </div>
                  ) : (
                    <div data-row="" className="relative z-[1] flex min-h-[46px] items-center rounded-[10px] pr-1.5">
                      <button
                        disabled={disabled}
                        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-[10px] px-2.5 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-100 disabled:opacity-50"
                        onClick={() => {
                          setOpen(false);
                          onOpen(favorite.remote_path);
                        }}
                      >
                        <Folder className="size-4 shrink-0 fill-primary text-primary" />
                        <span className="min-w-0">
                          <span className="block truncate text-[13px] leading-[18px] font-medium">{favorite.name}</span>
                          <span className="block truncate font-mono text-[11px] text-muted-foreground">
                            {favorite.remote_path}
                          </span>
                        </span>
                      </button>
                      <Tip label="Rename">
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`Rename ${favorite.name}`}
                          onClick={() => setRenaming({ id: favorite.id, name: favorite.name })}
                        >
                          <Pencil />
                        </Button>
                      </Tip>
                      <Tip label="Remove">
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          disabled={saving}
                          aria-label={`Remove ${favorite.name}`}
                          onClick={() => void remove(favorite)}
                        >
                          <X />
                        </Button>
                      </Tip>
                    </div>
                  )}
                </ListRow>
              ))}
            </AnimatePresence>
          </div>
        </PopoverRows>
      </PopoverContent>
    </Popover>
  );
}

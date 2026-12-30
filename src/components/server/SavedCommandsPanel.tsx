import { useCallback, useEffect, useState } from "react";
import { AnimatePresence } from "framer-motion";
import { Bookmark, Check, Globe, Pencil, Plus, Search, Trash2, WifiOff } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CloseButton } from "@/components/ui/dialog";
import { SearchField } from "@/components/ui/field";
import { popupSurface } from "@/components/ui/menu";
import { ListRow, useFlash } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Plate } from "@/components/ui/plate";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { Tip } from "@/components/ui/tooltip";
import * as savedCommandQueries from "@/db/queries/savedCommands";
import { useDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import { explainRefusal } from "@/lib/serverErrors";
import { cn } from "@/lib/utils";
import type { SavedCommandRow } from "@/types/db";
import { SavedCommandDialog } from "./SavedCommandDialog";

interface SavedCommandsPanelProps {
  serverId: string;
  serverName: string;
  projectId?: string | null;
  connected: boolean;
  /** Run it, or only type it */
  onRunCommand: (command: string, run: boolean) => void;
  onClose: () => void;
}

const savedTags = (tags: unknown): string[] => {
  try {
    const parsed: unknown = typeof tags === "string" ? JSON.parse(tags) : tags;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

/** Over the terminal, and dark like it in both themes. */
export function SavedCommandsPanel({
  serverId,
  serverName,
  projectId,
  connected,
  onRunCommand,
  onClose,
}: SavedCommandsPanelProps) {
  const [commands, setCommands] = useState<SavedCommandRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [search, setSearch] = useState("");
  const [runImmediately, setRunImmediately] = useState(true);
  /** What the dialog is for: a command, or a new one */
  const [editing, setEditing] = useState<SavedCommandRow | "new" | null>(null);
  const [ran, setRan] = useState<string | null>(null);
  const [answering, flash] = useFlash();
  const [savedId, setSavedId] = useState<string | null>(null);

  const loadCommands = useCallback(async () => {
    setError(null);
    try {
      setCommands(await savedCommandQueries.getSavedCommands(serverId, projectId));
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [serverId, projectId]);

  useEffect(() => {
    void loadCommands();
  }, [loadCommands]);
  useDataChanged(["servers"], () => void loadCommands());

  const words = search.trim().toLowerCase();
  const filtered = commands.filter((c) =>
    `${c.name}\n${c.command}\n${c.description ?? ""}`.toLowerCase().includes(words),
  );

  const restore = async (command: SavedCommandRow) => {
    try {
      const { id } = await savedCommandQueries.createSavedCommand({ ...command, tags: savedTags(command.tags) });
      await savedCommandQueries.updateSavedCommand(id, { sort_order: command.sort_order });
      setSavedId(id);
      await loadCommands();
    } catch (err) {
      toastError(`Couldn't bring back ${command.name}`, err, () => void restore(command));
    }
  };

  const remove = async (command: SavedCommandRow) => {
    try {
      await savedCommandQueries.deleteSavedCommand(command.id);
      setCommands((prev) => prev.filter((c) => c.id !== command.id));
      toast.success(`Deleted ${command.name}`, { action: { label: "Undo", onClick: () => void restore(command) } });
    } catch (err) {
      toastError(`Couldn't delete ${command.name}`, err, () => void remove(command));
    }
  };

  const refusal = error !== null ? explainRefusal(error) : null;
  const empty = (icon: typeof Bookmark, title: string, text: string, tone?: "blue") => (
    <div className="flex flex-col items-center gap-1 px-3 py-5 text-center">
      <Plate icon={icon} tone={tone ?? "neutral"} size="md" className="mb-2" />
      <p className="text-[13px] font-semibold">{title}</p>
      <p className="text-xs text-muted-foreground">{text}</p>
    </div>
  );

  return (
    <section
      aria-label="Saved commands"
      className={cn(popupSurface(true), "flex max-h-full flex-col overflow-hidden shadow-[inset_0_0_0_1px_#ffffff26,0_18px_48px_#00000066]")}
    >
      <div className="flex items-center gap-1 pt-3 pr-3 pl-4">
        <h2 className="flex-1 font-display text-[15px] font-semibold">Saved commands</h2>
        <Tip label="Add command">
          <Button variant="ghost" size="icon-sm" onClick={() => setEditing("new")} aria-label="Add command">
            <Plus />
          </Button>
        </Tip>
        <CloseButton label="Close saved commands" onClick={onClose} />
      </div>

      <div className="space-y-2.5 px-3 pt-2.5 pb-2.5">
        <SearchField value={search} onChange={setSearch} label="Search commands" className="[&_input]:border-transparent [&_input]:bg-[#111c3a]" />
        <Segmented
          label="What a click does"
          value={runImmediately ? "run" : "insert"}
          onChange={(mode) => setRunImmediately(mode === "run")}
          options={[
            { value: "run", label: "Run at once" },
            { value: "insert", label: "Only type it" },
          ]}
          className="flex w-full bg-[#111c3a] shadow-none [&>button]:flex-1 [&>button]:justify-center"
        />
        <NoticeSlot>
          {refusal ? (
            <Notice
              title="Couldn't load the commands"
              raw={refusal.raw}
              action={
                <Button size="xs" variant="ghost" className="text-blue-ink" onClick={() => void loadCommands()}>
                  Try again
                </Button>
              }
            >
              {refusal.text}
            </Notice>
          ) : (
            !connected && (
              <Notice tone="warning" icon={WifiOff} title="Not connected">
                Reconnect to use these.
              </Notice>
            )
          )}
        </NoticeSlot>
      </div>

      <div className="min-h-0 overflow-y-auto px-3 pb-3">
        {loading ? (
          <div role="status" className="view-state-delayed space-y-1.5">
            <span className="sr-only">Loading saved commands</span>
            <Skeleton className="h-14 rounded-xl" />
            <Skeleton className="h-14 rounded-xl opacity-60" />
          </div>
        ) : !refusal && commands.length === 0 ? (
          <>
            {empty(Bookmark, "No saved commands yet", "Save the ones you type often.", "blue")}
            <Button variant="secondary" size="sm" className="mx-auto mb-3 flex" onClick={() => setEditing("new")}>
              <Plus />
              Add command
            </Button>
          </>
        ) : (
          commands.length > 0 && filtered.length === 0 && empty(Search, "No commands match", "Try another word.")
        )}
        <AnimatePresence initial={false}>
          {filtered.map((cmd) => (
            <ListRow key={cmd.id}>
              <div
                className={cn(
                  "group mb-1.5 flex items-center rounded-xl bg-[#111c3a] transition-colors duration-150 focus-within:bg-blue-soft hover:bg-blue-soft",
                  cmd.id === savedId && "motion-glow",
                )}
              >
                <button
                  className="press-row min-w-0 flex-1 rounded-xl py-2 pl-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                  disabled={!connected}
                  onClick={() => {
                    onRunCommand(cmd.command, runImmediately);
                    setRan(cmd.id);
                    flash();
                  }}
                >
                  <span className="flex h-[18px] items-center gap-1.5">
                    <span className="truncate text-[13px] font-medium">{cmd.name}</span>
                    {answering && ran === cmd.id ? (
                      <span role="status" className="motion-mark shrink-0 text-success-ink">
                        <Check className="size-3.5" />
                        <span className="sr-only">{runImmediately ? "Sent" : "Typed"}</span>
                      </span>
                    ) : (
                      !cmd.server_id && (
                        <Globe aria-label="On all servers" className="size-3 shrink-0 text-muted-foreground" />
                      )
                    )}
                  </span>
                  <span className="mt-0.5 block truncate font-mono text-[11px] text-ink-2">{cmd.command}</span>
                  {cmd.description && (
                    <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">{cmd.description}</span>
                  )}
                </button>
                <div className="flex shrink-0 p-1.5 opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100">
                  <Tip label="Edit">
                    <Button variant="ghost" size="icon-xs" aria-label={`Edit ${cmd.name}`} onClick={() => setEditing(cmd)}>
                      <Pencil />
                    </Button>
                  </Tip>
                  <Tip label="Delete">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      className="hover:bg-danger-soft hover:text-danger-ink"
                      aria-label={`Delete ${cmd.name}`}
                      onClick={() => void remove(cmd)}
                    >
                      <Trash2 />
                    </Button>
                  </Tip>
                </div>
              </div>
            </ListRow>
          ))}
        </AnimatePresence>
      </div>

      {editing && (
        <SavedCommandDialog
          command={editing === "new" ? null : editing}
          serverId={serverId}
          serverName={serverName}
          projectId={projectId}
          onSaved={(id) => {
            setSavedId(id);
            void loadCommands();
          }}
          onClose={() => setEditing(null)}
        />
      )}
    </section>
  );
}

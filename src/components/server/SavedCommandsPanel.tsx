import { useState, useEffect, useCallback, useId } from "react";
import {
  Plus,
  Search,
  X,
  Pencil,
  Trash2,
  Terminal,
  Globe,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import { toastError } from "@/lib/errors";
import { useDataChanged } from "@/lib/dataEvents";
import * as savedCommandQueries from "@/db/queries/savedCommands";
import type { SavedCommandRow } from "@/types/db";
import { toast } from "sonner";

interface SavedCommandsPanelProps {
  serverId: string;
  projectId?: string | null;
  connected: boolean;
  /** Run it, or only type it */
  onRunCommand: (command: string, run: boolean) => void;
  onClose: () => void;
}

export function SavedCommandsPanel({
  serverId,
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
  const [formOpen, setFormOpen] = useState(false);
  const [editingCommand, setEditingCommand] = useState<SavedCommandRow | null>(null);

  // Form state
  const id = useId();
  const [saving, setSaving] = useState(false);
  const [formName, setFormName] = useState("");
  const [formCommand, setFormCommand] = useState("");
  const [formDescription, setFormDescription] = useState("");
  const [formIsGlobal, setFormIsGlobal] = useState(false);

  const loadCommands = useCallback(async () => {
    setError(null);
    try {
      const cmds = await savedCommandQueries.getSavedCommands(serverId, projectId);
      setCommands(cmds);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [serverId, projectId]);

  useEffect(() => {
    loadCommands();
  }, [loadCommands]);
  useDataChanged(["servers"], () => void loadCommands());

  const filtered = search
    ? commands.filter(
        (c) =>
          c.name.toLowerCase().includes(search.toLowerCase()) ||
          c.command.toLowerCase().includes(search.toLowerCase()) ||
          (c.description ?? "").toLowerCase().includes(search.toLowerCase()),
      )
    : commands;

  const openForm = (cmd?: SavedCommandRow) => {
    if (cmd) {
      setEditingCommand(cmd);
      setFormName(cmd.name);
      setFormCommand(cmd.command);
      setFormDescription(cmd.description ?? "");
      setFormIsGlobal(!cmd.server_id);
    } else {
      setEditingCommand(null);
      setFormName("");
      setFormCommand("");
      setFormDescription("");
      setFormIsGlobal(false);
    }
    setFormOpen(true);
  };

  const handleSave = async () => {
    if (!formName.trim() || !formCommand.trim()) {
      toast.error("Enter a name and a command");
      return;
    }

    setSaving(true);
    try {
      if (editingCommand) {
        await savedCommandQueries.updateSavedCommand(editingCommand.id, {
          name: formName.trim(),
          command: formCommand.trim(),
          description: formDescription.trim() || null,
        });
        toast.success("Command updated");
      } else {
        await savedCommandQueries.createSavedCommand({
          server_id: formIsGlobal ? null : serverId,
          project_id: formIsGlobal ? null : (projectId ?? null),
          name: formName.trim(),
          command: formCommand.trim(),
          description: formDescription.trim() || null,
        });
        toast.success("Command saved");
      }
      setFormOpen(false);
      loadCommands();
    } catch (err) {
      toastError("Couldn't save the command", err);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await savedCommandQueries.deleteSavedCommand(id);
      setCommands((prev) => prev.filter((c) => c.id !== id));
      toast.success("Command deleted");
    } catch (err) {
      toastError("Couldn't delete the command", err);
    }
  };

  return (
    <div className="elev-raised flex h-full flex-col rounded-2xl bg-card text-foreground">
      {/* Header */}
      <div className="flex items-center gap-1 pt-3 pr-3 pl-4">
        <h2 className="flex-1 font-display text-[15px] font-semibold">Saved commands</h2>
        <Button variant="ghost" size="icon-sm" onClick={() => openForm()} aria-label="Add command" title="Add command">
          <Plus />
        </Button>
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close saved commands" title="Close">
          <X />
        </Button>
      </div>

      <div className="space-y-2.5 px-3 pt-2 pb-2.5">
        <div className="relative">
          <Search className="absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search commands"
            placeholder="Search commands"
            className="h-8 rounded-full border-transparent bg-well pl-8 text-[13px] md:text-[13px]"
          />
        </div>
        <Segmented
          label="What a click does"
          value={runImmediately ? "run" : "insert"}
          onChange={(mode) => setRunImmediately(mode === "run")}
          options={[
            { value: "run", label: "Run at once" },
            { value: "insert", label: "Only type it" },
          ]}
        />
        {!connected && (
          <p role="status" className="text-xs text-warning-ink">
            Not connected. Reconnect to use these commands.
          </p>
        )}
      </div>

      {/* Commands list */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="space-y-1.5 px-3 pb-20">
          {error ? (
            <ErrorState compact title="Couldn't load the saved commands" error={error} onRetry={loadCommands} />
          ) : loading ? (
            <div role="status" className="view-state-delayed space-y-1.5">
              <span className="sr-only">Loading saved commands</span>
              <Skeleton className="h-14 rounded-xl" />
              <Skeleton className="h-14 rounded-xl" />
            </div>
          ) : filtered.length === 0 ? (
            <EmptyState
              compact
              icon={Terminal}
              title={search ? "No commands match" : "No saved commands yet"}
              description={search ? undefined : "Save the ones you type often."}
              action={
                !search && (
                  <Button variant="secondary" size="sm" onClick={() => openForm()}>
                    <Plus />
                    Add command
                  </Button>
                )
              }
            />
          ) : (
            filtered.map((cmd) => (
              <div
                key={cmd.id}
                className="group flex items-start rounded-xl bg-well transition-colors duration-150 focus-within:bg-blue-soft hover:bg-blue-soft"
              >
                <button
                  className="min-w-0 flex-1 rounded-xl py-2 pl-3 text-left outline-none transition-transform duration-150 focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98] disabled:opacity-50"
                  disabled={!connected}
                  onClick={() => onRunCommand(cmd.command, runImmediately)}
                >
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-[13px] font-medium">{cmd.name}</span>
                    {!cmd.server_id && (
                      <Globe aria-label="On all servers" className="size-3 shrink-0 text-muted-foreground" />
                    )}
                  </span>
                  <span className="mt-0.5 block truncate font-mono text-[11px] text-ink-2">{cmd.command}</span>
                  {cmd.description && (
                    <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                      {cmd.description}
                    </span>
                  )}
                </button>
                <div className="flex shrink-0 p-1.5 opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Edit ${cmd.name}`}
                    onClick={() => openForm(cmd)}
                  >
                    <Pencil />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="hover:bg-danger-soft hover:text-danger-ink"
                    aria-label={`Delete ${cmd.name}`}
                    onClick={() => void handleDelete(cmd.id)}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Add/Edit command dialog */}
      <Dialog open={formOpen} onOpenChange={(open) => !saving && setFormOpen(open)}>
        <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{editingCommand ? "Edit command" : "Add command"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-name`} className="text-[13px]">Name</Label>
              <Input
                id={`${id}-name`}
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="Restart Nginx"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-command`} className="text-[13px]">Command</Label>
              <Textarea
                id={`${id}-command`}
                value={formCommand}
                onChange={(e) => setFormCommand(e.target.value)}
                placeholder="sudo systemctl restart nginx"
                className="min-h-20 font-mono text-[13px] md:text-[13px]"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-description`} className="text-[13px]">Description (optional)</Label>
              <Input
                id={`${id}-description`}
                value={formDescription}
                onChange={(e) => setFormDescription(e.target.value)}
                placeholder="Restart the web server"
              />
            </div>
            {!editingCommand && (
              <Label className="text-[13px] font-normal">
                <Checkbox checked={formIsGlobal} onCheckedChange={(on) => setFormIsGlobal(on === true)} />
                Use it on all servers
              </Label>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={saving} onClick={() => setFormOpen(false)}>
              Cancel
            </Button>
            <Button loading={saving} onClick={handleSave}>
              {saving ? "Saving" : editingCommand ? "Save changes" : "Save command"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

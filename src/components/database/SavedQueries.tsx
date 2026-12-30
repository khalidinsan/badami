import { useState, useEffect, useCallback, useRef } from "react";
import {
  X,
  Bookmark,
  FolderOpen,
  Plus,
  Trash2,
  Pencil,
  FolderPlus,
  FolderInput,
  MoreHorizontal,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
import { PanelHeader, PanelSearch, PanelSkeleton } from "@/components/database/SidePanel";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import * as dbQueries from "@/db/queries/dbClient";
import type { DbSavedQueryRow, DbSavedQueryFolderRow } from "@/types/db";
import { confirmAction } from "@/lib/confirm";
import { useDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import { toast } from "sonner";

interface SavedQueriesProps {
  connectionId: string;
  currentSql: string;
  /** Whether the form to save the current SQL is open */
  saving: boolean;
  onSavingChange: (saving: boolean) => void;
  onSelect: (sql: string) => void;
  onClose: () => void;
}

export function SavedQueries({
  connectionId,
  currentSql,
  saving,
  onSavingChange,
  onSelect,
  onClose,
}: SavedQueriesProps) {
  /** Null until loaded */
  const [data, setData] = useState<{
    queries: DbSavedQueryRow[];
    folders: DbSavedQueryFolderRow[];
  } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [search, setSearch] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [addingFolder, setAddingFolder] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef(0);

  const load = useCallback(async () => {
    const current = ++request.current;
    try {
      const [queries, folders] = await Promise.all([
        dbQueries.getSavedQueries(connectionId),
        dbQueries.getSavedQueryFolders(),
      ]);
      if (request.current !== current) return;
      setData({ queries, folders });
      setError(null);
    } catch (err) {
      if (request.current === current) setError(err);
    }
  }, [connectionId]);

  useEffect(() => {
    void load();
  }, [load]);
  // The assistant changes saved queries too
  useDataChanged(["connections"], () => void load());

  /** Run one change at a time and show the outcome. True when it worked. */
  const change = async (failure: string, action: () => Promise<unknown>): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    try {
      await action();
      await load();
      return true;
    } catch (err) {
      toastError(failure, err);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async () => {
    if (!name.trim() || !currentSql.trim()) return;
    const saved = await change("Couldn't save the query", () =>
      dbQueries.createSavedQuery({
        connection_id: connectionId,
        name: name.trim(),
        description: description.trim() || null,
        sql_content: currentSql,
      }),
    );
    if (!saved) return;
    setName("");
    setDescription("");
    onSavingChange(false);
    toast.success("Query saved");
  };

  const handleRename = async (id: string, newName: string) => {
    const renamed = await change("Couldn't rename the query", () =>
      dbQueries.updateSavedQuery(id, { name: newName }),
    );
    if (renamed) setEditingId(null);
  };

  const handleDelete = async (query: DbSavedQueryRow) => {
    const confirmed = await confirmAction({
      title: `Delete saved query "${query.name}"?`,
      description: "This can't be undone.",
      confirmLabel: "Delete query",
      destructive: true,
    });
    if (!confirmed) return;
    await change("Couldn't delete the query", () => dbQueries.deleteSavedQuery(query.id));
  };

  const handleDeleteFolder = async (folder: DbSavedQueryFolderRow) => {
    const confirmed = await confirmAction({
      title: `Delete folder "${folder.name}"?`,
      description: "Queries in it are kept and move out of the folder.",
      confirmLabel: "Delete folder",
      destructive: true,
    });
    if (!confirmed) return;
    await change("Couldn't delete the folder", () => dbQueries.deleteSavedQueryFolder(folder.id));
  };

  const folders = data?.folders ?? [];
  const term = search.toLowerCase();
  const filtered = (data?.queries ?? []).filter(
    (q) => q.name.toLowerCase().includes(term) || q.sql_content.toLowerCase().includes(term),
  );
  const ungrouped = filtered.filter((q) => !folders.some((f) => f.id === q.folder_id));

  const renderQuery = (query: DbSavedQueryRow) => (
    <QueryItem
      key={query.id}
      query={query}
      folders={folders}
      isEditing={editingId === query.id}
      busy={busy}
      onSelect={() => onSelect(query.sql_content)}
      onStartEdit={() => setEditingId(query.id)}
      onCancelEdit={() => setEditingId(null)}
      onRename={(newName) => void handleRename(query.id, newName)}
      onMove={(folderId) =>
        void change("Couldn't move the query", () =>
          dbQueries.updateSavedQuery(query.id, { folder_id: folderId }),
        )
      }
      onDelete={() => void handleDelete(query)}
    />
  );

  return (
    <div className="flex h-full flex-col">
      <PanelHeader title="Saved queries" onClose={onClose} closeLabel="Close saved queries">
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => setAddingFolder(true)}
          aria-label="New folder"
          title="New folder"
        >
          <FolderPlus />
        </Button>
      </PanelHeader>
      <PanelSearch value={search} onChange={setSearch} label="Search saved queries" />

      {addingFolder && (
        <div className="px-3 pb-2">
          <NameForm
            label="Folder name"
            submitLabel="Create"
            busy={busy}
            onSubmit={async (folderName) => {
              const created = await change("Couldn't create the folder", () =>
                dbQueries.createSavedQueryFolder(folderName),
              );
              if (created) setAddingFolder(false);
            }}
            onCancel={() => setAddingFolder(false)}
          />
        </div>
      )}

      {/* Save the current SQL */}
      {saving ? (
        <form
          className="mx-3 mb-2 space-y-2 rounded-xl bg-well p-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            void handleSave();
          }}
          onKeyDown={(e) => e.key === "Escape" && onSavingChange(false)}
        >
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Query name"
            aria-label="Query name"
            className="h-8 text-[13px] md:text-[13px]"
            autoFocus
          />
          <Input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Description (optional)"
            aria-label="Description"
            className="h-8 text-[13px] md:text-[13px]"
          />
          {!currentSql.trim() && (
            <p className="text-xs text-muted-foreground">Write some SQL first, then save it.</p>
          )}
          <div className="flex gap-1">
            <Button
              type="submit"
              size="sm"
              className="flex-1"
              loading={busy}
              disabled={!name.trim() || !currentSql.trim()}
            >
              {busy ? "Saving" : "Save query"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onSavingChange(false)}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        currentSql.trim() && (
          <div className="px-3 pb-2">
            <Button
              variant="secondary"
              size="sm"
              className="w-full"
              onClick={() => onSavingChange(true)}
            >
              <Plus />
              Save current query
            </Button>
          </div>
        )
      )}

      {/* Items */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-24">
        {data === null ? (
          error ? (
            <ErrorState
              compact
              title="Couldn't load saved queries"
              error={error}
              onRetry={() => {
                setError(null);
                void load();
              }}
            />
          ) : (
            <PanelSkeleton label="Loading saved queries" />
          )
        ) : (
          <>
            {filtered.length === 0 && (
              <EmptyState
                compact
                icon={Bookmark}
                title={search ? "No matching queries" : "No saved queries yet"}
                description={search ? undefined : "Save a query you want to run again."}
              />
            )}
            {folders.map((folder) => {
              const items = filtered.filter((q) => q.folder_id === folder.id);
              // An empty folder stays visible, or a new one would seem to vanish
              if (search && items.length === 0) return null;
              return (
                <div key={folder.id}>
                  <div className="group flex h-8 items-center gap-1.5 px-2.5 text-[11px] font-semibold text-muted-foreground">
                    <FolderOpen className="size-3.5 shrink-0" />
                    <span className="flex-1 truncate">{folder.name}</span>
                    {items.length === 0 && <span className="font-normal">Empty</span>}
                    <button
                      className="rounded-full p-1 opacity-0 transition-opacity hover:bg-track hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                      onClick={() => void handleDeleteFolder(folder)}
                      aria-label={`Delete folder ${folder.name}`}
                      title="Delete folder"
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </div>
                  {items.map(renderQuery)}
                </div>
              );
            })}
            {ungrouped.map(renderQuery)}
          </>
        )}
      </div>
    </div>
  );
}

function NameForm({
  label,
  submitLabel,
  initial = "",
  busy,
  onSubmit,
  onCancel,
}: {
  label: string;
  submitLabel: string;
  initial?: string;
  busy: boolean;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial);
  return (
    <form
      className="flex items-center gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim() && !busy) onSubmit(name.trim());
      }}
      onKeyDown={(e) => e.key === "Escape" && onCancel()}
    >
      <Input
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder={label}
        aria-label={label}
        className="h-8 min-w-0 flex-1 text-[13px] md:text-[13px]"
        autoFocus
      />
      <Button type="submit" size="sm" disabled={busy || !name.trim()}>
        {submitLabel}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={onCancel}
        aria-label="Cancel"
      >
        <X />
      </Button>
    </form>
  );
}

function QueryItem({
  query,
  folders,
  isEditing,
  busy,
  onSelect,
  onStartEdit,
  onCancelEdit,
  onRename,
  onMove,
  onDelete,
}: {
  query: DbSavedQueryRow;
  folders: DbSavedQueryFolderRow[];
  isEditing: boolean;
  busy: boolean;
  onSelect: () => void;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onRename: (name: string) => void;
  onMove: (folderId: string | null) => void;
  onDelete: () => void;
}) {
  const targets = folders.filter((f) => f.id !== query.folder_id);
  const inFolder = folders.some((f) => f.id === query.folder_id);

  return (
    <div className="group flex items-start gap-2.5 rounded-xl px-2.5 py-2 transition-colors hover:bg-well">
      <Bookmark className="mt-0.5 size-3.5 shrink-0 fill-almond text-almond" />
      {isEditing ? (
        <div className="min-w-0 flex-1">
          <NameForm
            label="Query name"
            submitLabel="Rename"
            initial={query.name}
            busy={busy}
            onSubmit={onRename}
            onCancel={onCancelEdit}
          />
        </div>
      ) : (
        <>
          <button className="block min-w-0 flex-1 text-left" onClick={onSelect}>
            <span className="text-[13px] font-medium">{query.name}</span>
            {query.connection_id === null && (
              <Badge variant="secondary" className="ml-1.5 px-1.5 py-0 text-[11px]">
                From a deleted connection
              </Badge>
            )}
            {query.description && (
              <p className="text-xs text-ink-2">{query.description}</p>
            )}
            <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
              {query.sql_content}
            </p>
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                className="shrink-0 rounded-full p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-track hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
                aria-label={`More actions for ${query.name}`}
              >
                <MoreHorizontal className="size-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={onStartEdit}>
                <Pencil />
                Rename
              </DropdownMenuItem>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger disabled={targets.length === 0 && !inFolder}>
                  <FolderInput />
                  Move to folder
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  {targets.map((folder) => (
                    <DropdownMenuItem key={folder.id} onClick={() => onMove(folder.id)}>
                      {folder.name}
                    </DropdownMenuItem>
                  ))}
                  {inFolder && (
                    <DropdownMenuItem onClick={() => onMove(null)}>No folder</DropdownMenuItem>
                  )}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={onDelete}>
                <Trash2 />
                Delete...
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
    </div>
  );
}

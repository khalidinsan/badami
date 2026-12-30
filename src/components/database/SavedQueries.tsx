import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence } from "framer-motion";
import {
  Bookmark,
  ChevronRight,
  Folder,
  FolderInput,
  FolderMinus,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { InlineNameForm } from "@/components/database/InlineNameForm";
import { PanelHeader, PanelSearch, PanelSkeleton } from "@/components/database/SidePanel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Keys } from "@/components/ui/keys";
import type { MenuDef } from "@/components/ui/menu";
import { Collapse, ListRow, showFirstError } from "@/components/ui/motion";
import { Notice } from "@/components/ui/notice";
import { Tip } from "@/components/ui/tooltip";
import { EmptyState } from "@/components/ui/view-state";
import * as dbQueries from "@/db/queries/dbClient";
import { confirmAction } from "@/lib/confirm";
import { useDataChanged } from "@/lib/dataEvents";
import { errorText, toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import type { DbSavedQueryFolderRow, DbSavedQueryRow } from "@/types/db";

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
  /** Folded folders. A search shows what is in them. */
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  /** Just saved or moved, so its row lights up */
  const [fresh, setFresh] = useState<string | null>(null);
  /** Save was pressed too early */
  const [checked, setChecked] = useState(false);
  const form = useRef<HTMLFormElement>(null);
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
    if (busy) return;
    if (!name.trim() || !currentSql.trim()) {
      setChecked(true);
      requestAnimationFrame(() => showFirstError(form.current));
      return;
    }
    let id: string | null = null;
    const saved = await change("Couldn't save the query", async () => {
      const query = await dbQueries.createSavedQuery({
        connection_id: connectionId,
        name: name.trim(),
        description: description.trim() || null,
        sql_content: currentSql,
      });
      id = query.id;
    });
    if (!saved) return;
    setName("");
    setDescription("");
    setChecked(false);
    setSearch("");
    setFresh(id);
    onSavingChange(false);
  };

  const handleRename = async (query: DbSavedQueryRow, newName: string) => {
    const renamed = await change("Couldn't rename the query", () =>
      dbQueries.updateSavedQuery(query.id, { name: newName }),
    );
    if (!renamed) return;
    setEditingId(null);
    toast.success(`Renamed to “${newName}”`);
  };

  const handleRenameFolder = async (folder: DbSavedQueryFolderRow, newName: string) => {
    const renamed = await change("Couldn't rename the folder", () =>
      dbQueries.renameSavedQueryFolder(folder.id, newName),
    );
    if (!renamed) return;
    setEditingId(null);
    toast.success(`Folder renamed to “${newName}”`);
  };

  const handleMove = async (query: DbSavedQueryRow, folder: DbSavedQueryFolderRow | null) => {
    if (query.folder_id === (folder?.id ?? null)) return;
    const moved = await change("Couldn't move the query", () =>
      dbQueries.updateSavedQuery(query.id, { folder_id: folder?.id ?? null }),
    );
    if (!moved) return;
    setFresh(query.id);
    toast.success(folder ? `“${query.name}” is in ${folder.name}` : `“${query.name}” has no folder now`);
  };

  const handleDelete = async (query: DbSavedQueryRow) => {
    const deleted = await confirmAction({
      title: `Delete “${query.name}”?`,
      description: "The saved query is gone for good.",
      confirmLabel: "Delete query",
      destructive: true,
      run: async () => {
        await dbQueries.deleteSavedQuery(query.id);
        await load();
      },
      runningLabel: "Deleting",
      failedTitle: "Couldn't delete the query",
    });
    if (deleted) toast.success(`“${query.name}” deleted`);
  };

  const handleDeleteFolder = async (folder: DbSavedQueryFolderRow) => {
    const count = (data?.queries ?? []).filter((q) => q.folder_id === folder.id).length;
    const deleted = await confirmAction({
      title: `Delete folder “${folder.name}”?`,
      description:
        count === 0
          ? "It is empty."
          : count === 1
            ? "Its query stays, without a folder."
            : `Its ${count} queries stay, without a folder.`,
      icon: FolderMinus,
      confirmLabel: "Delete folder",
      destructive: true,
      run: async () => {
        await dbQueries.deleteSavedQueryFolder(folder.id);
        await load();
      },
      runningLabel: "Deleting",
      failedTitle: "Couldn't delete the folder",
    });
    if (deleted) toast.success(`Folder “${folder.name}” deleted`);
  };

  const folders = data?.folders ?? [];
  const term = search.trim().toLowerCase();
  const filtered = (data?.queries ?? []).filter(
    (q) => q.name.toLowerCase().includes(term) || q.sql_content.toLowerCase().includes(term),
  );
  const ungrouped = filtered.filter((q) => !folders.some((f) => f.id === q.folder_id));

  const queryMenu = (query: DbSavedQueryRow) => (): MenuDef => ({
    groups: [
      {
        items: [
          { label: "Rename", icon: Pencil, takesFocus: true, onSelect: () => setEditingId(query.id) },
          folders.length === 0
            ? { label: "Move to folder", icon: FolderInput, reason: "Make a folder first" }
            : {
                label: "Move to folder",
                icon: FolderInput,
                groups: [
                  {
                    items: folders.map((folder) => ({
                      label: folder.name,
                      icon: Folder,
                      checked: folder.id === query.folder_id,
                      onSelect: () => void handleMove(query, folder),
                    })),
                  },
                  {
                    items: [
                      {
                        label: "No folder",
                        icon: FolderMinus,
                        checked: !folders.some((f) => f.id === query.folder_id),
                        onSelect: () => void handleMove(query, null),
                      },
                    ],
                  },
                ],
              },
        ],
      },
    ],
    danger: [{ label: "Delete", icon: Trash2, onSelect: () => void handleDelete(query) }],
  });
  const folderMenu = (folder: DbSavedQueryFolderRow) => (): MenuDef => ({
    groups: [
      { items: [{ label: "Rename folder", icon: Pencil, takesFocus: true, onSelect: () => setEditingId(folder.id) }] },
    ],
    danger: [{ label: "Delete folder", icon: Trash2, onSelect: () => void handleDeleteFolder(folder) }],
  });

  const renderQueries = (queries: DbSavedQueryRow[]) => (
    <AnimatePresence initial={false}>
      {queries.map((query) => (
        <ListRow key={query.id}>
          <QueryItem
            query={query}
            isEditing={editingId === query.id}
            isFresh={fresh === query.id}
            busy={busy}
            menu={queryMenu(query)}
            onSelect={() => onSelect(query.sql_content)}
            onCancelEdit={() => setEditingId(null)}
            onRename={(newName) => void handleRename(query, newName)}
          />
        </ListRow>
      ))}
    </AnimatePresence>
  );

  return (
    <div className="flex h-full flex-col">
      <PanelHeader title="Saved queries" onClose={onClose} closeLabel="Close saved queries">
        <Tip label="New folder" side="bottom">
          <Button variant="ghost" size="icon-sm" onClick={() => setAddingFolder(true)} aria-label="New folder">
            <FolderPlus />
          </Button>
        </Tip>
      </PanelHeader>
      <PanelSearch value={search} onChange={setSearch} label="Search saved queries" />

      <Collapse open={addingFolder}>
        <div className="px-3 pb-2">
          <InlineNameForm
            label="Folder name"
            submitLabel="Create folder"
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
      </Collapse>

      {/* Save the current SQL */}
      <Collapse open={saving}>
        <form
          ref={form}
          className="mx-3 mb-2 space-y-3 rounded-2xl bg-well p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void handleSave();
          }}
          onKeyDown={(e) => e.key === "Escape" && onSavingChange(false)}
        >
          {checked && !currentSql.trim() && (
            <Notice tone="warning" title="Write some SQL first, then save it" />
          )}
          <Field label="Name" error={checked && !name.trim() && "Give the query a name"}>
            {(control) => (
              <Input
                {...control}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="text-[13px]"
                autoFocus
              />
            )}
          </Field>
          <Field label="Description" optional>
            {(control) => (
              <Input
                {...control}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What it is for"
                className="text-[13px]"
              />
            )}
          </Field>
          <div className="flex justify-end gap-1">
            <Button type="button" variant="ghost" size="sm" onClick={() => onSavingChange(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" loading={busy}>
              {busy ? "Saving" : "Save query"}
            </Button>
          </div>
        </form>
      </Collapse>
      {!saving && currentSql.trim() && (
        <div className="px-3 pb-2">
          <Button variant="secondary" size="sm" className="w-full" onClick={() => onSavingChange(true)}>
            <Plus />
            Save current query
            <Keys keys="⌘S" className="[&>kbd]:bg-white/60 dark:[&>kbd]:bg-white/10" />
          </Button>
        </div>
      )}

      {/* Items */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-24">
        {data === null ? (
          error ? (
            <Notice
              title="Couldn't load saved queries"
              className="mx-1 flex-wrap"
              action={
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setError(null);
                    void load();
                  }}
                >
                  Try again
                </Button>
              }
            >
              {errorText(error)}
            </Notice>
          ) : (
            <PanelSkeleton label="Loading saved queries" />
          )
        ) : (
          <>
            {filtered.length === 0 && (term || folders.length === 0) && (
              <EmptyState
                compact
                icon={term ? Search : Bookmark}
                title={term ? "No matching queries" : "No saved queries yet"}
                description={term ? undefined : "Save a query you want to run again."}
              />
            )}
            {folders.map((folder) => {
              const items = filtered.filter((q) => q.folder_id === folder.id);
              // An empty folder stays visible, or a new one would seem to vanish
              if (term && items.length === 0) return null;
              const open = !!term || !folded.has(folder.id);
              return (
                <div key={folder.id} className="pb-1">
                  {editingId === folder.id ? (
                    <InlineNameForm
                      label="Folder name"
                      submitLabel="Rename folder"
                      initial={folder.name}
                      busy={busy}
                      onSubmit={(newName) => void handleRenameFolder(folder, newName)}
                      onCancel={() => setEditingId(null)}
                      className="px-1 py-1"
                    />
                  ) : (
                    <ContextMenu>
                      <ContextMenuTrigger asChild>
                        <div className="flex h-9 items-center rounded-xl pr-1 transition-colors hover:bg-well">
                          <button
                            type="button"
                            aria-expanded={open}
                            className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-xl pl-1.5 text-left text-[13px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            onClick={() =>
                              setFolded((all) => {
                                const next = new Set(all);
                                if (!next.delete(folder.id)) next.add(folder.id);
                                return next;
                              })
                            }
                          >
                            <ChevronRight
                              className={cn(
                                "size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 ease-out-quint",
                                open && "rotate-90",
                              )}
                            />
                            {open ? (
                              <FolderOpen className="size-4 shrink-0 text-ink-2" />
                            ) : (
                              <Folder className="size-4 shrink-0 text-ink-2" />
                            )}
                            <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                            <span className="pr-1 text-xs font-normal text-muted-foreground tabular-nums">
                              {items.length || "Empty"}
                            </span>
                          </button>
                          <Dots label={`More actions for folder ${folder.name}`} menu={folderMenu(folder)} />
                        </div>
                      </ContextMenuTrigger>
                      <ContextMenuContent menu={folderMenu(folder)} />
                    </ContextMenu>
                  )}
                  <Collapse open={open}>{renderQueries(items)}</Collapse>
                </div>
              );
            })}
            {renderQueries(ungrouped)}
          </>
        )}
      </div>
    </div>
  );
}

function Dots({ label, menu }: { label: string; menu: () => MenuDef }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="press grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-track hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-track data-[state=open]:text-foreground"
          aria-label={label}
        >
          <MoreHorizontal className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" menu={menu} />
    </DropdownMenu>
  );
}

function QueryItem({
  query,
  isEditing,
  isFresh,
  busy,
  menu,
  onSelect,
  onCancelEdit,
  onRename,
}: {
  query: DbSavedQueryRow;
  isEditing: boolean;
  isFresh: boolean;
  busy: boolean;
  menu: () => MenuDef;
  onSelect: () => void;
  onCancelEdit: () => void;
  onRename: (name: string) => void;
}) {
  if (isEditing) {
    return (
      <div className="flex items-center gap-2 rounded-xl bg-well px-2 py-1.5">
        <Bookmark className="size-3.5 shrink-0 fill-almond text-almond" />
        <InlineNameForm
          label="Query name"
          submitLabel="Rename"
          initial={query.name}
          busy={busy}
          onSubmit={onRename}
          onCancel={onCancelEdit}
        />
      </div>
    );
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          className={cn(
            "flex items-start gap-2.5 rounded-xl py-2 pr-1 pl-2.5 transition-colors hover:bg-well",
            isFresh && "motion-glow",
          )}
        >
          <Bookmark className="mt-0.5 size-3.5 shrink-0 fill-almond text-almond" />
          <button
            type="button"
            className="block min-w-0 flex-1 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={onSelect}
          >
            <span className="text-[13px] font-medium [overflow-wrap:anywhere]">{query.name}</span>
            {query.connection_id === null && (
              <Badge variant="secondary" className="ml-1.5 px-1.5 py-0 text-[11px]">
                From a deleted connection
              </Badge>
            )}
            {query.description && <span className="block text-xs text-ink-2">{query.description}</span>}
            <span className="mt-0.5 block truncate font-mono text-[11px] text-muted-foreground">
              {query.sql_content}
            </span>
          </button>
          <Dots label={`More actions for ${query.name}`} menu={menu} />
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent menu={menu} />
    </ContextMenu>
  );
}

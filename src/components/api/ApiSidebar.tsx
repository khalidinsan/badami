import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { FolderOpen, Plus, Search, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import { useApiStore } from "@/stores/apiStore";
import { useProjectStore } from "@/stores/projectStore";
import type { ApiCollectionRow, ApiFolderRow, ApiRequestRow } from "@/types/db";
import { AssignProjectDialog } from "./AssignProjectDialog";
import { CollectionItem } from "./CollectionItem";
import { CollectionVariablesEditor } from "./CollectionVariablesEditor";
import { ImportCollectionDialog } from "./ImportCollectionDialog";
import { NameDialog, type NameRequest } from "./NameDialog";
import { useApiTreeActions } from "./useApiTreeActions";

const NO_FOLDERS: ApiFolderRow[] = [];
const NO_REQUESTS: ApiRequestRow[] = [];

interface TreeEntry {
  collection: ApiCollectionRow;
  folders: ApiFolderRow[];
  requests: ApiRequestRow[];
}

/** The parts of a collection that match, or null. A matching parent shows all of its contents. */
function filterEntry(entry: TreeEntry, query: string): TreeEntry | null {
  const matches = (text: string) => text.toLowerCase().includes(query);
  if (matches(entry.collection.name)) return entry;
  const matchingFolders = new Set(entry.folders.filter((f) => matches(f.name)).map((f) => f.id));
  const requests = entry.requests.filter(
    (r) => matches(r.name) || matches(r.url) || (r.folder_id && matchingFolders.has(r.folder_id)),
  );
  const shownFolders = new Set([...matchingFolders, ...requests.map((r) => r.folder_id)]);
  const folders = entry.folders.filter((f) => shownFolders.has(f.id));
  return requests.length > 0 || folders.length > 0 ? { ...entry, folders, requests } : null;
}

interface ApiSidebarProps {
  /** Only show this project's collections, and link new ones to it */
  projectId?: string;
}

export function ApiSidebar({ projectId }: ApiSidebarProps) {
  const status = useApiStore((s) => s.status);
  const error = useApiStore((s) => s.error);
  const allCollections = useApiStore((s) => s.collections);
  const folders = useApiStore((s) => s.folders);
  const requests = useApiStore((s) => s.requests);
  const load = useApiStore((s) => s.load);
  const createCollection = useApiStore((s) => s.createCollection);

  const [search, setSearch] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [variablesOf, setVariablesOf] = useState<string | null>(null);
  const [assigning, setAssigning] = useState<string | null>(null);
  /** The latest question. It stays while its dialog closes. */
  const [nameRequest, setNameRequest] = useState<{ key: number; request: NameRequest } | null>(
    null,
  );
  const [nameOpen, setNameOpen] = useState(false);

  // The item to bring into view can be hidden by the search.
  const revealId = useApiStore((s) => s.revealId);
  useEffect(() => {
    if (revealId) setSearch("");
  }, [revealId]);

  const askName = useCallback((request: NameRequest) => {
    setNameRequest((previous) => ({ key: (previous?.key ?? 0) + 1, request }));
    setNameOpen(true);
  }, []);
  const actions = useApiTreeActions({
    askName,
    editVariables: setVariablesOf,
    assignToProject: setAssigning,
  });

  const handleNewCollection = () =>
    askName({
      title: "New Collection",
      confirmLabel: "Create",
      onSubmit: async (name) => {
        const id = await createCollection({ name, project_id: projectId ?? null });
        useApiStore.getState().reveal(id);
      },
    });

  const query = search.trim().toLowerCase();
  const collections = useMemo(
    () =>
      projectId ? allCollections.filter((c) => c.project_id === projectId) : allCollections,
    [allCollections, projectId],
  );
  const entries = useMemo(() => {
    const all = collections.map((collection) => ({
      collection,
      folders: folders[collection.id] ?? NO_FOLDERS,
      requests: requests[collection.id] ?? NO_REQUESTS,
    }));
    return query ? all.flatMap((entry) => filterEntry(entry, query) ?? []) : all;
  }, [collections, folders, requests, query]);

  const renderEntry = (entry: TreeEntry) => (
    <CollectionItem
      key={entry.collection.id}
      {...entry}
      searching={query !== ""}
      assignable={!projectId}
      actions={actions}
    />
  );

  let tree: ReactNode;
  if (status === "error") {
    tree = (
      <ErrorState
        compact
        title="Couldn't load collections"
        error={error}
        onRetry={() => void load()}
      />
    );
  } else if (status !== "ready") {
    tree = <LoadingState compact label="Loading collections..." />;
  } else if (collections.length === 0) {
    tree = (
      <EmptyState
        compact
        icon={FolderOpen}
        title="No collections yet"
        action={
          <div className="flex flex-col items-center">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1 text-xs text-[#007AFF]"
              onClick={handleNewCollection}
            >
              <Plus className="h-3 w-3" />
              Create Collection
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1 text-xs text-muted-foreground"
              onClick={() => setImportOpen(true)}
            >
              <Upload className="h-3 w-3" />
              Import from Postman
            </Button>
          </div>
        }
      />
    );
  } else if (entries.length === 0) {
    tree = (
      <EmptyState
        compact
        title={`Nothing matches "${search.trim()}"`}
        action={
          <Button
            variant="outline"
            size="sm"
            className="h-7 text-xs"
            onClick={() => setSearch("")}
          >
            Clear search
          </Button>
        }
      />
    );
  } else {
    tree = (
      <div className="min-w-max space-y-0.5 px-2 pb-2">
        {projectId ? (
          entries.map(renderEntry)
        ) : (
          <GroupedEntries entries={entries} renderEntry={renderEntry} />
        )}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="relative px-3 py-2">
        <Search className="absolute left-5 top-3.5 h-3 w-3 text-muted-foreground/50" />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search requests..."
          aria-label="Search collections and requests"
          className="w-full rounded-md bg-muted/40 py-1 pl-6 pr-6 text-xs outline-none placeholder:text-muted-foreground/40 focus:bg-muted/60"
        />
        {search && (
          <button
            type="button"
            onClick={() => setSearch("")}
            aria-label="Clear search"
            className="absolute right-5 top-3.5"
          >
            <X className="h-3 w-3 text-muted-foreground/50" />
          </button>
        )}
      </div>

      <div className="flex items-center justify-between px-3 pb-1">
        <span className="text-xs font-medium text-muted-foreground">Collections</span>
        <div className="flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon"
            className="h-5 w-5"
            title="Import Postman collection"
            aria-label="Import Postman collection"
            onClick={() => setImportOpen(true)}
          >
            <Upload className="h-3 w-3" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-5 w-5"
            title="New collection"
            aria-label="New collection"
            onClick={handleNewCollection}
          >
            <Plus className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      <div className="sidebar-scroll min-h-0 flex-1">{tree}</div>

      <ImportCollectionDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        projectId={projectId}
      />
      <AssignProjectDialog collectionId={assigning} onClose={() => setAssigning(null)} />
      {variablesOf && (
        <CollectionVariablesEditor
          open
          onClose={() => setVariablesOf(null)}
          collectionId={variablesOf}
        />
      )}
      {nameRequest && (
        <NameDialog
          key={nameRequest.key}
          {...nameRequest.request}
          open={nameOpen}
          onClose={() => setNameOpen(false)}
        />
      )}
    </div>
  );
}

function SectionLabel({ label }: { label: string }) {
  return (
    <div className="mb-1 mt-3 flex items-center gap-1.5 px-1 first:mt-1">
      <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/60">
        {label}
      </span>
      <div className="h-px flex-1 bg-border/40" />
    </div>
  );
}

/** Collections by project, then those of no project. */
function GroupedEntries({
  entries,
  renderEntry,
}: {
  entries: TreeEntry[];
  renderEntry: (entry: TreeEntry) => ReactNode;
}) {
  const projects = useProjectStore((s) => s.projects);
  const groups = new Map<string, TreeEntry[]>();
  const global: TreeEntry[] = [];
  for (const entry of entries) {
    const projectId = entry.collection.project_id;
    if (!projectId) global.push(entry);
    else groups.set(projectId, [...(groups.get(projectId) ?? []), entry]);
  }

  return (
    <>
      {[...groups].map(([projectId, group]) => {
        const project = projects.find((p) => p.id === projectId);
        return (
          <div key={projectId}>
            <SectionLabel
              label={project ? `${project.icon ?? ""} ${project.name}`.trim() : "Project"}
            />
            {group.map(renderEntry)}
          </div>
        );
      })}
      {global.length > 0 && (
        <div>
          <SectionLabel label="Global" />
          {global.map(renderEntry)}
        </div>
      )}
    </>
  );
}

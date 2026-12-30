import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Download, Plus, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import { ProjectPlate } from "@/components/projects/ProjectCard";
import { cn } from "@/lib/utils";
import { useApiStore } from "@/stores/apiStore";
import { useProjectStore } from "@/stores/projectStore";
import type { ApiCollectionRow, ApiFolderRow, ApiRequestRow, ProjectRow } from "@/types/db";
import { AssignProjectDialog } from "./AssignProjectDialog";
import { CollectionItem } from "./CollectionItem";
import { CollectionVariablesEditor } from "./CollectionVariablesEditor";
import { useNameDialog } from "./NameDialog";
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
  /** Only show this project's collections */
  projectId?: string;
  onNewCollection: () => void;
  onImport: () => void;
}

export function ApiSidebar({ projectId, onNewCollection, onImport }: ApiSidebarProps) {
  const status = useApiStore((s) => s.status);
  const error = useApiStore((s) => s.error);
  const allCollections = useApiStore((s) => s.collections);
  const folders = useApiStore((s) => s.folders);
  const requests = useApiStore((s) => s.requests);
  const load = useApiStore((s) => s.load);

  const [search, setSearch] = useState("");
  const [variablesOf, setVariablesOf] = useState<string | null>(null);
  const [assigning, setAssigning] = useState<string | null>(null);
  const [askName, nameDialog] = useNameDialog();

  // The item to bring into view can be hidden by the search.
  const revealId = useApiStore((s) => s.revealId);
  useEffect(() => {
    if (revealId) setSearch("");
  }, [revealId]);

  const actions = useApiTreeActions({
    askName,
    editVariables: setVariablesOf,
    assignToProject: setAssigning,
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
    tree = (
      <div role="status" className="view-state-delayed space-y-3 px-4 py-2">
        <span className="sr-only">Loading collections</span>
        {["w-2/5", "w-4/5", "w-3/5", "w-3/4", "w-2/5", "w-2/3"].map((width, i) => (
          <Skeleton key={i} className={cn("h-4", width)} />
        ))}
      </div>
    );
  } else if (collections.length === 0) {
    tree = (
      <EmptyState
        compact
        title="No collections yet"
        description="A collection keeps requests that belong together."
      />
    );
  } else if (entries.length === 0) {
    tree = (
      <EmptyState
        compact
        title={`Nothing matches "${search.trim()}"`}
        action={
          <Button variant="secondary" size="sm" onClick={() => setSearch("")}>
            Clear search
          </Button>
        }
      />
    );
  } else {
    tree = (
      <div className="px-3 pb-3">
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
      <div className="relative p-3 pb-2">
        <Search className="absolute top-1/2 left-6.5 mt-0.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Find a request"
          aria-label="Search collections and requests"
          className="elev-card h-9 w-full rounded-full bg-card pr-9 pl-10 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
        />
        {search && (
          <button
            type="button"
            onClick={() => setSearch("")}
            aria-label="Clear search"
            className="absolute top-1/2 right-5 mt-0.5 grid size-6 -translate-y-1/2 place-items-center rounded-full text-muted-foreground hover:bg-track hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>

      <div className="sidebar-scroll min-h-0 flex-1">{tree}</div>

      <div className="flex shrink-0 flex-wrap items-center gap-1 px-3 py-2">
        <Button
          variant="ghost"
          size="sm"
          title="Import Postman collection"
          aria-label="Import Postman collection"
          onClick={onImport}
        >
          <Download />
          Import
        </Button>
        <Button variant="ghost" size="sm" onClick={onNewCollection}>
          <Plus />
          New collection
        </Button>
      </div>

      <AssignProjectDialog collectionId={assigning} onClose={() => setAssigning(null)} />
      {variablesOf && (
        <CollectionVariablesEditor
          open
          onClose={() => setVariablesOf(null)}
          collectionId={variablesOf}
        />
      )}
      {nameDialog}
    </div>
  );
}

function SectionLabel({ label, project }: { label: string; project?: ProjectRow }) {
  return (
    <p className="mt-3 mb-1 flex items-center gap-1.5 px-2 text-[11px] font-semibold text-muted-foreground">
      {project && (
        <ProjectPlate icon={project.icon} color={project.color} className="size-4.5 rounded-[6px]" />
      )}
      <span className="truncate">{label}</span>
    </p>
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
            <SectionLabel label={project?.name ?? "Project"} project={project} />
            {group.map(renderEntry)}
          </div>
        );
      })}
      {global.length > 0 && (
        <div>
          <SectionLabel label="No project" />
          {global.map(renderEntry)}
        </div>
      )}
    </>
  );
}

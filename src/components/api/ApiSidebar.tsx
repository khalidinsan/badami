import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Download, Layers, Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SearchField } from "@/components/ui/field";
import { Collapse } from "@/components/ui/motion";
import { Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { EmptyState } from "@/components/ui/view-state";
import { ProjectPlate } from "@/components/projects/ProjectCard";
import { errorText } from "@/lib/errors";
import { useApiStore } from "@/stores/apiStore";
import { useProjectStore } from "@/stores/projectStore";
import type { ApiCollectionRow, ApiFolderRow, ApiRequestRow, ProjectRow } from "@/types/db";
import { CollectionItem } from "./CollectionItem";
import { CollectionVariablesEditor } from "./CollectionVariablesEditor";
import { useNameDialog } from "./NameDialog";
import { RenamingContext } from "./TreeRow";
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
  const [exporting, setExporting] = useState(false);
  const [renamingId, rename] = useState<string | null>(null);
  const renaming = useMemo(() => ({ id: renamingId, rename }), [renamingId]);
  const [askName, nameDialog] = useNameDialog();

  // The item to bring into view can be hidden by the search.
  const revealId = useApiStore((s) => s.revealId);
  useEffect(() => {
    if (revealId) setSearch("");
  }, [revealId]);

  const actions = useApiTreeActions({
    askName,
    editVariables: setVariablesOf,
    setExporting,
  });

  // For "Assign to project" in the menu of a collection
  useEffect(() => {
    if (!projectId) void useProjectStore.getState().loadProjects();
  }, [projectId]);

  const query = search.trim().toLowerCase();
  const collections = useMemo(
    () => (projectId ? allCollections.filter((c) => c.project_id === projectId) : allCollections),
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
      <Notice
        title="Couldn't load collections"
        className="mx-3 flex-wrap"
        action={
          <Button size="sm" variant="outline" onClick={() => void load()}>
            Try again
          </Button>
        }
      >
        {errorText(error)}
      </Notice>
    );
  } else if (status !== "ready") {
    tree = (
      <div role="status" className="view-state-delayed space-y-4 px-4 py-2">
        <span className="sr-only">Loading collections</span>
        {[42, 78, 58, 70, 46].map((width) => (
          <Skeleton key={width} className="h-2.5 rounded-full" style={{ width: `${width}%` }} />
        ))}
      </div>
    );
  } else if (collections.length === 0) {
    tree = (
      <EmptyState
        compact
        icon={Layers}
        title="No collections yet"
        description="A collection keeps requests that belong together."
      />
    );
  } else if (entries.length === 0) {
    tree = (
      <EmptyState
        compact
        icon={Search}
        title={`Nothing matches “${search.trim()}”`}
        action={
          <Button variant="secondary" size="sm" onClick={() => setSearch("")}>
            Clear search
          </Button>
        }
      />
    );
  } else {
    tree = (
      <RenamingContext value={renaming}>
        <div className="px-3 pb-3">
          {projectId ? entries.map(renderEntry) : <GroupedEntries entries={entries} renderEntry={renderEntry} />}
        </div>
      </RenamingContext>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <SearchField
        value={search}
        onChange={setSearch}
        label="Search collections and requests"
        placeholder="Find a request"
        className="mx-3 mt-3 mb-2 shrink-0 [&_input]:border-transparent [&_input]:bg-well [&_input]:text-[13px]"
      />

      <div className="sidebar-scroll min-h-0 flex-1">{tree}</div>

      <Collapse open={exporting} className="shrink-0">
        <p role="status" className="flex items-center gap-2 px-4 pt-2 text-xs text-ink-2">
          <Spinner className="size-3.5 text-blue-ink" />
          Exporting the collection
        </p>
      </Collapse>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 px-3 py-2">
        <Button variant="ghost" size="sm" aria-label="Import Postman collection" onClick={onImport}>
          <Download />
          Import
        </Button>
        <Button variant="ghost" size="sm" className="text-blue-ink hover:text-blue-ink" onClick={onNewCollection}>
          <Plus />
          New collection
        </Button>
      </div>

      {variablesOf && (
        <CollectionVariablesEditor open onClose={() => setVariablesOf(null)} collectionId={variablesOf} />
      )}
      {nameDialog}
    </div>
  );
}

function SectionLabel({ label, project }: { label: string; project?: ProjectRow }) {
  return (
    <p className="mt-3 mb-1 flex items-center gap-1.5 px-2 text-[11px] font-semibold text-muted-foreground">
      {project && <ProjectPlate icon={project.icon} color={project.color} className="size-4.5 rounded-[6px]" />}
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

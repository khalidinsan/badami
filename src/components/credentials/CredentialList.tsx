import { useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import { useTabKeydown } from "@/components/layout/TabActive";
import { useCredentials } from "@/hooks/useCredentials";
import type { CredentialRow } from "@/types/db";
import { CredentialRows, CredentialRowsLoading } from "./CredentialRows";
import { CredentialShell, useCredentialViews } from "./CredentialShell";
import { ExportDialog } from "./ExportDialog";
import { sortItems } from "./itemFilter";
import { SelectionBar } from "./SelectionBar";
import { handleItemKey, useItemSelection } from "./useItemSelection";

interface CredentialListProps {
  projectId: string;
}

/** The credentials of one project. */
export function CredentialList({ projectId }: CredentialListProps) {
  const { credentials: unsorted, loaded, error, reload } = useCredentials(projectId);
  const credentials = useMemo(() => sortItems(unsorted, "name"), [unsorted]);
  const views = useCredentialViews();
  const selection = useItemSelection(credentials);
  const [exporting, setExporting] = useState<CredentialRow[] | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useTabKeydown((e) => {
    if (!e.defaultPrevented && handleItemKey(e, listRef, credentials, views, selection)) e.preventDefault();
    else if (e.key === "Escape") selection.clear();
  });

  const instead = !loaded ? (
    error !== null && (
      <ErrorState title="Couldn't load the items" error={error} onRetry={reload} className="h-full" />
    )
  ) : (
    credentials.length === 0 && (
      <EmptyState
        art="vault"
        title="Nothing in this project yet"
        description="Keep the passwords, API keys, and variables of this project here. Secrets are encrypted."
        action={
          <Button onClick={views.add}>
            <Plus />
            Add item
          </Button>
        }
        className="h-full"
      />
    )
  );

  return (
    <div className="h-full">
      <CredentialShell views={views} defaultProjectId={projectId} instead={instead || undefined}>
        <div className="flex items-center justify-between gap-2 px-4 pt-3 pb-2">
          <p className="text-[13px] text-muted-foreground">
            {loaded && `${credentials.length} ${credentials.length === 1 ? "item" : "items"}`}
          </p>
          <Button size="sm" variant="secondary" onClick={views.add}>
            <Plus />
            Add item
          </Button>
        </div>
        {selection.items.length > 0 && (
          <div className="px-3 pb-2">
            <SelectionBar selection={selection} views={views} inTrash={false} onExport={setExporting} />
          </div>
        )}
        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto px-3 pb-24">
          {loaded ? (
            <CredentialRows credentials={credentials} views={views} selection={selection} animate={credentials.length < 100} />
          ) : (
            <CredentialRowsLoading />
          )}
        </div>
        {exporting && (
          <ExportDialog ids={exporting.map((c) => c.id)} onClose={() => setExporting(null)} />
        )}
      </CredentialShell>
    </div>
  );
}

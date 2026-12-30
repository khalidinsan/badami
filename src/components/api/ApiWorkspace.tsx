import { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { ArrowLeft, Download, History, Layers, PanelLeft, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Tip } from "@/components/ui/tooltip";
import { EmptyState } from "@/components/ui/view-state";
import { useApiCollections } from "@/hooks/useApiCollections";
import { findRequest, useApiStore } from "@/stores/apiStore";
import { useProjectStore } from "@/stores/projectStore";
import { cn } from "@/lib/utils";
import { ApiSidebar } from "./ApiSidebar";
import { CollectionVariablesEditor } from "./CollectionVariablesEditor";
import { EnvironmentEditor } from "./EnvironmentEditor";
import { EnvironmentMenu } from "./EnvironmentMenu";
import { HistoryPanel } from "./HistoryPanel";
import { ImportCollectionDialog } from "./ImportCollectionDialog";
import { useNameDialog } from "./NameDialog";
import { RequestBuilder } from "./RequestBuilder";

const MIN_WIDTH = 224;
const START_WIDTH = 252;
const MAX_WIDTH = 480;
/** Below this there is only room for the list or for what is open from it */
const TWO_PANES_FROM = 680;

export type VariableScope = "environment" | "collection";

interface ApiWorkspaceProps {
  /** Only show this project's collections and history, below the project's own header */
  projectId?: string;
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
}

/** Collections in a sidebar, and the selected request or the history beside it. */
export function ApiWorkspace({
  projectId,
  sidebarOpen = true,
  onToggleSidebar,
}: ApiWorkspaceProps) {
  useApiCollections();
  const showHistory = useApiStore((s) => s.showHistory);
  const setShowHistory = useApiStore((s) => s.setShowHistory);
  const selected = useApiStore((s) => {
    const request = findRequest(s.requests, s.selectedRequestId);
    if (!request || !projectId) return request;
    // The selection is shared with the other screens.
    const collection = s.collections.find((c) => c.id === request.collection_id);
    return collection?.project_id === projectId ? request : undefined;
  });
  const collection = useApiStore((s) =>
    s.collections.find((c) => c.id === selected?.collection_id),
  );
  const projectName = useProjectStore(
    (s) => s.projects.find((p) => p.id === collection?.project_id)?.name,
  );
  const ready = useApiStore((s) => s.status === "ready");
  const isEmpty = useApiStore(
    (s) => !s.collections.some((c) => !projectId || c.project_id === projectId),
  );

  const [askName, nameDialog] = useNameDialog();
  const [importOpen, setImportOpen] = useState(false);
  const handleNewCollection = () =>
    askName({
      title: "New collection",
      description: "Keeps requests that belong together.",
      icon: Layers,
      placeholder: "Kopi Shop API",
      confirmLabel: "Create collection",
      onSubmit: async (name) => {
        const { createCollection, reveal } = useApiStore.getState();
        reveal(await createCollection({ name, project_id: projectId ?? null }));
      },
    });

  /** The variables being edited. They belong to the request they were opened from. */
  const [editing, setEditing] = useState<{ requestId: string; scope: VariableScope } | null>(null);
  const selectedId = selected?.id;
  const editVariables = useCallback(
    (scope: VariableScope) => {
      if (selectedId) setEditing({ requestId: selectedId, scope });
    },
    [selectedId],
  );
  const editedScope = editing?.requestId === selectedId ? editing?.scope : undefined;

  const page = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      // Hidden tabs have no width
      const { width } = entry.contentRect;
      if (width > 0) setNarrow(width < TWO_PANES_FROM);
    });
    if (page.current) observer.observe(page.current);
    return () => observer.disconnect();
  }, []);
  const somethingOpen = showHistory || !!selected;
  const showList = narrow ? !somethingOpen && !(ready && isEmpty) : sidebarOpen;
  const goBack = () => {
    if (showHistory) setShowHistory(false);
    else useApiStore.setState({ selectedRequestId: null });
  };

  const [width, setWidth] = useState(START_WIDTH);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const endDrag = () => {
    drag.current = null;
  };

  const actions = (
    <>
      {onToggleSidebar && !narrow && (
        <Tip label={sidebarOpen ? "Hide sidebar" : "Show sidebar"} side="bottom">
          <Button
            variant="ghost"
            size="icon"
            onClick={onToggleSidebar}
            aria-label={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
          >
            <PanelLeft />
          </Button>
        </Tip>
      )}
      <Button
        variant={showHistory ? "secondary" : "ghost"}
        aria-pressed={showHistory}
        onClick={() => setShowHistory(!showHistory)}
      >
        <History />
        History
      </Button>
      {selected && !showHistory && (
        <EnvironmentMenu collectionId={selected.collection_id} onEditVariables={editVariables} />
      )}
    </>
  );
  const title = (!showHistory && collection?.name) || "API";
  let subtitle = "Send requests and see what comes back";
  if (showHistory) subtitle = "What you sent, newest first";
  else if (selected && !showList) subtitle = selected.name;
  else if (collection) subtitle = projectName ? `Collection in ${projectName}` : "Collection";

  const back = narrow && somethingOpen && (
    <Tip label={showHistory ? "Close history" : "Back to all requests"} side="bottom">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={showHistory ? "Close history" : "Back to all requests"}
        onClick={goBack}
      >
        <ArrowLeft />
      </Button>
    </Tip>
  );

  return (
    <div ref={page} className="flex h-full flex-col">
      {projectId ? (
        <div className="flex shrink-0 items-center gap-2 px-6 py-2.5">
          {back}
          <h2 className="min-w-0 flex-1 truncate font-display text-[17px] font-semibold">
            {title}
          </h2>
          {actions}
        </div>
      ) : (
        <div className="flex shrink-0 items-center">
          {back && <div className="-mr-4 pl-5">{back}</div>}
          <PageHeader title={title} subtitle={subtitle} actions={actions} className="min-w-0 flex-1" />
        </div>
      )}

      <div className="flex min-h-0 flex-1 gap-4 px-6 pt-1 pb-6">
        <motion.div
          inert={!showList}
          initial={false}
          animate={showList ? { opacity: 1, x: 0 } : { opacity: 0, x: -12 }}
          transition={{ type: "spring", stiffness: 420, damping: 34 }}
          className={showList ? "relative max-w-full shrink-0" : "hidden"}
          style={{ width: narrow ? "100%" : width }}
        >
          <div className="surface-card h-full overflow-hidden">
            <ApiSidebar
              projectId={projectId}
              onNewCollection={handleNewCollection}
              onImport={() => setImportOpen(true)}
            />
          </div>
          <div
            className={cn(
              "absolute inset-y-5 -right-3 w-2 cursor-col-resize rounded-full transition-colors hover:bg-primary/25 active:bg-primary/40",
              narrow && "hidden",
            )}
            onPointerDown={(e) => {
              drag.current = { x: e.clientX, width };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (!drag.current) return;
              const next = drag.current.width + e.clientX - drag.current.x;
              setWidth(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, next)));
            }}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          />
        </motion.div>

        <div
          key={showHistory ? "history" : selected ? "request" : "none"}
          className={cn("motion-page min-w-0 flex-1", narrow && showList && "hidden")}
        >
          {showHistory ? (
            <HistoryPanel projectId={projectId} onClose={() => setShowHistory(false)} />
          ) : selected ? (
            <RequestBuilder key={selected.id} row={selected} onEditVariables={editVariables} />
          ) : (
            <div className="surface-card h-full overflow-auto">
              {ready &&
                (isEmpty ? (
                  <EmptyState
                    art="api"
                    title="Send your first request"
                    description="Requests live in collections. Make one, or bring yours from Postman."
                    className="min-h-full"
                    action={
                      <div className="flex flex-wrap justify-center gap-2.5 pt-2">
                        <Button onClick={handleNewCollection}>
                          <Plus />
                          New collection
                        </Button>
                        <Button variant="outline" onClick={() => setImportOpen(true)}>
                          <Download />
                          Import from Postman
                        </Button>
                      </div>
                    }
                  />
                ) : (
                  <EmptyState
                    art="api"
                    title="Pick a request"
                    description="Choose one in the list, or add a new one from the menu of a collection."
                    className="min-h-full"
                    action={
                      <div className="flex flex-wrap justify-center gap-2.5 pt-2">
                        <Button onClick={handleNewCollection}>
                          <Plus />
                          New collection
                        </Button>
                        <Button variant="secondary" onClick={() => setImportOpen(true)}>
                          <Download />
                          Import
                        </Button>
                      </div>
                    }
                  />
                ))}
            </div>
          )}
        </div>
      </div>

      {selected && !showHistory && (
        <>
          <EnvironmentEditor
            open={editedScope === "environment"}
            onClose={() => setEditing(null)}
            collectionId={selected.collection_id}
          />
          <CollectionVariablesEditor
            open={editedScope === "collection"}
            onClose={() => setEditing(null)}
            collectionId={selected.collection_id}
          />
        </>
      )}
      <ImportCollectionDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        projectId={projectId}
      />
      {nameDialog}
    </div>
  );
}

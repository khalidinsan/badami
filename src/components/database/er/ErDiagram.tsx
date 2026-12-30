import { useCallback, useEffect, useRef, useState } from "react";
import { useReducedMotion } from "framer-motion";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { LayoutGrid, Minus, Plus, Table2 } from "lucide-react";
import ReactFlow, {
  applyEdgeChanges,
  applyNodeChanges,
  Background,
  BackgroundVariant,
  MiniMap,
  Panel,
  ReactFlowProvider,
  useReactFlow,
  useViewport,
  type EdgeChange,
  type Node,
  type NodeChange,
} from "reactflow";
import "reactflow/dist/style.css";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { EmptyState, LoadingState } from "@/components/ui/view-state";
import { useErDiagram } from "@/hooks/useErDiagram";
import { autoLayout } from "@/lib/erLayoutEngine";
import { toastError } from "@/lib/errors";
import { erDiagramToSvg } from "@/lib/erSvg";
import { cn } from "@/lib/utils";
import { ErToolbar } from "./ErToolbar";
import { TableNode } from "./TableNode";

interface ErDiagramProps {
  poolId: string;
  connectionId: string;
  database?: string;
}

/** Tables glide to their new place, unless there are too many to move smoothly */
const GLIDE_MS = 420;
const MAX_GLIDING = 60;

const nodeTypes = { tableNode: TableNode };

const CARD = "surface-card flex h-full flex-col overflow-hidden";

function ErDiagramInner({ poolId, connectionId, database }: ErDiagramProps) {
  const {
    nodes,
    edges,
    setNodes,
    setEdges,
    loaded,
    loading,
    error,
    reload,
    saveLayout,
    layoutFailed,
    retrySaveLayout,
  } = useErDiagram(poolId, connectionId, database);
  const { fitView, getNodes } = useReactFlow();
  const [exporting, setExporting] = useState(false);
  const still = useReducedMotion();
  const [gliding, setGliding] = useState(false);
  const glideTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(glideTimer.current), []);
  const moveTo = (next: Node[]) => {
    if (!still && next.length <= MAX_GLIDING) {
      setGliding(true);
      clearTimeout(glideTimer.current);
      glideTimer.current = setTimeout(() => setGliding(false), GLIDE_MS);
    }
    setNodes(next);
    saveLayout(next);
  };

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => setNodes((current) => applyNodeChanges(changes, current)),
    [setNodes],
  );
  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => setEdges((current) => applyEdgeChanges(changes, current)),
    [setEdges],
  );

  const handleAutoLayout = () => {
    const previous = new Map(nodes.map((n) => [n.id, n.position]));
    moveTo(autoLayout(nodes, edges));
    toast("Tables rearranged", {
      icon: <LayoutGrid />,
      action: {
        label: "Undo",
        onClick: () => {
          moveTo(getNodes().map((n) => ({ ...n, position: previous.get(n.id) ?? n.position })));
        },
      },
    });
  };

  const handleExport = async () => {
    try {
      const path = await save({
        title: "Export diagram",
        defaultPath: `${(database ?? "database").replace(/[\\/:]/g, "_")}_diagram.svg`,
        filters: [{ name: "SVG", extensions: ["svg"] }],
      });
      if (!path) return;
      setExporting(true);
      await writeTextFile(path, erDiagramToSvg(nodes, edges));
      toast.success("Diagram exported", { description: path.split(/[\\/]/).pop() });
    } catch (err) {
      toastError("Couldn't export the diagram", err, () => void handleExport());
    } finally {
      setExporting(false);
    }
  };

  if (!loaded) {
    return error ? (
      <div className={CARD}>
        <Notice
          title="Couldn't load the diagram"
          className="m-4"
          action={
            <Button size="sm" variant="outline" onClick={() => void reload()}>
              Try again
            </Button>
          }
        >
          {error}
        </Notice>
      </div>
    ) : (
      <LoadingState label="Reading tables and their links" className={CARD} />
    );
  }

  return (
    <div className={CARD}>
      <ErToolbar
        onAutoLayout={handleAutoLayout}
        onFitView={() => fitView({ padding: 0.2, duration: 200 })}
        onRefresh={() => void reload()}
        refreshing={loading}
        onExport={() => void handleExport()}
        exporting={exporting}
        tableCount={nodes.length}
      />
      <NoticeSlot className="mx-4 mb-2">
        {error && !loading && (
          <Notice
            tone="warning"
            title="Couldn't refresh. This diagram may be old."
            action={
              <Button size="sm" variant="outline" onClick={() => void reload()}>
                Try again
              </Button>
            }
          >
            {error}
          </Notice>
        )}
      </NoticeSlot>
      <NoticeSlot className="mx-4 mb-2">
        {layoutFailed && (
          <Notice
            title="Couldn't save where you moved the tables"
            action={
              <Button size="sm" variant="outline" onClick={() => void retrySaveLayout()}>
                Try again
              </Button>
            }
          />
        )}
      </NoticeSlot>
      {nodes.length === 0 ? (
        <EmptyState
          icon={Table2}
          title={database ? `No tables in ${database}` : "No tables here"}
          description="Create one in Tables, or import a file."
          className="flex-1"
        />
      ) : (
        <div
          className={cn(
            "@container min-h-0 flex-1 bg-well",
            // The links don't glide with them, so they fade until the tables are there
            gliding &&
              "[&_.react-flow__edges]:opacity-0 [&_.react-flow__node]:transition-transform [&_.react-flow__node]:duration-[420ms] [&_.react-flow__node]:ease-out-quint",
            "[&_.react-flow__edges]:transition-opacity [&_.react-flow__edges]:duration-150",
          )}
        >
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeDragStop={() => saveLayout(getNodes())}
            nodeTypes={nodeTypes}
            // This only shows the schema: tables can't be removed or linked here
            deleteKeyCode={null}
            nodesConnectable={false}
            fitView
            fitViewOptions={{ padding: 0.2 }}
            minZoom={0.1}
            maxZoom={2}
            proOptions={{ hideAttribution: true }}
          >
            <Panel position="bottom-left" className="flex items-end gap-2">
              <ZoomPill />
            </Panel>
            <Background
              variant={BackgroundVariant.Dots}
              gap={16}
              size={1}
              color="var(--color-input)"
            />
            <MiniMap
              position="bottom-left"
              className="elev-card !ml-[152px] hidden @3xl:block overflow-hidden rounded-xl !bg-card"
              nodeColor="var(--color-ice)"
              maskColor="var(--color-border)"
            />
          </ReactFlow>
        </div>
      )}
    </div>
  );
}

const ZOOM_BUTTON =
  "press grid size-7 place-items-center rounded-full text-ink-2 outline-none hover:bg-track hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5";

function ZoomPill() {
  const { zoomIn, zoomOut, zoomTo } = useReactFlow();
  const { zoom } = useViewport();
  return (
    <div className="elev-card flex h-9 items-center rounded-full bg-card px-1">
      <button type="button" className={ZOOM_BUTTON} aria-label="Zoom out" onClick={() => zoomOut({ duration: 200 })}>
        <Minus />
      </button>
      <button
        type="button"
        aria-label={`Zoom ${Math.round(zoom * 100)}%. Back to 100%`}
        className="h-7 w-12 rounded-full text-xs font-semibold tabular-nums outline-none hover:bg-track focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => zoomTo(1, { duration: 200 })}
      >
        {Math.round(zoom * 100)}%
      </button>
      <button type="button" className={ZOOM_BUTTON} aria-label="Zoom in" onClick={() => zoomIn({ duration: 200 })}>
        <Plus />
      </button>
    </div>
  );
}

export function ErDiagram(props: ErDiagramProps) {
  return (
    <ReactFlowProvider>
      <ErDiagramInner {...props} />
    </ReactFlowProvider>
  );
}

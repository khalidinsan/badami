import { useCallback, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { Table2 } from "lucide-react";
import ReactFlow, {
  applyEdgeChanges,
  applyNodeChanges,
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlowProvider,
  useReactFlow,
  type EdgeChange,
  type NodeChange,
} from "reactflow";
import "reactflow/dist/style.css";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import { useErDiagram } from "@/hooks/useErDiagram";
import { autoLayout } from "@/lib/erLayoutEngine";
import { toastError } from "@/lib/errors";
import { erDiagramToSvg } from "@/lib/erSvg";
import { ErToolbar } from "./ErToolbar";
import { TableNode } from "./TableNode";

interface ErDiagramProps {
  poolId: string;
  connectionId: string;
  database?: string;
}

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
    const next = autoLayout(nodes, edges);
    setNodes(next);
    saveLayout(next);
    toast("Tables rearranged", {
      action: {
        label: "Undo",
        onClick: () => {
          const restored = getNodes().map((n) => ({
            ...n,
            position: previous.get(n.id) ?? n.position,
          }));
          setNodes(restored);
          saveLayout(restored);
        },
      },
    });
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const path = await save({
        title: "Export diagram",
        defaultPath: `${(database ?? "database").replace(/[\\/:]/g, "_")}_diagram.svg`,
        filters: [{ name: "SVG", extensions: ["svg"] }],
      });
      if (!path) return;
      await writeTextFile(path, erDiagramToSvg(nodes, edges));
      toast.success("Diagram exported", { description: path });
    } catch (err) {
      toastError("Couldn't export the diagram", err);
    } finally {
      setExporting(false);
    }
  };

  if (!loaded) {
    return error ? (
      <ErrorState
        title="Couldn't load the diagram"
        error={error}
        onRetry={() => void reload()}
        className={CARD}
      />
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
        exporting={exporting || nodes.length === 0}
        tableCount={nodes.length}
      />
      {error && (
        <Notice
          title="Couldn't refresh. This diagram may be out of date."
          detail={error}
          onRetry={() => void reload()}
        />
      )}
      {layoutFailed && (
        <Notice
          title="Couldn't save where you moved the tables."
          onRetry={() => void retrySaveLayout()}
        />
      )}
      {nodes.length === 0 ? (
        <EmptyState icon={Table2} title="There are no tables here" className="flex-1" />
      ) : (
        <div className="@container min-h-0 flex-1 bg-well">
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
            <Controls className="elev-card overflow-hidden rounded-xl [&>button]:!border-border [&>button]:!bg-card [&>button]:!fill-foreground [&>button]:hover:!bg-track" />
            <Background
              variant={BackgroundVariant.Dots}
              gap={16}
              size={1}
              color="var(--color-input)"
            />
            <MiniMap
              position="bottom-left"
              className="elev-card !ml-14 hidden @3xl:block overflow-hidden rounded-xl !bg-card"
              nodeColor="var(--color-ice)"
              maskColor="var(--color-border)"
            />
          </ReactFlow>
        </div>
      )}
    </div>
  );
}

function Notice({
  title,
  detail,
  onRetry,
}: {
  title: string;
  detail?: string;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="mx-4 mb-2 flex items-center gap-3 rounded-xl bg-danger-soft px-3 py-2 text-xs"
    >
      <p className="min-w-0 flex-1 break-words text-ink-2">
        <span className="font-semibold text-danger-ink">{title}</span> {detail}
      </p>
      <Button size="sm" variant="outline" onClick={onRetry}>
        Try again
      </Button>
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

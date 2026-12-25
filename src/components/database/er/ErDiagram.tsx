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
        className="h-full"
      />
    ) : (
      <LoadingState label="Loading diagram..." className="h-full" />
    );
  }

  return (
    <div className="flex h-full flex-col">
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
        <div className="flex-1">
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
            <Controls className="!border-white/10 !bg-background/80 !shadow-lg [&>button]:!border-white/10 [&>button]:!bg-background [&>button]:!text-foreground [&>button]:hover:!bg-white/10" />
            <Background
              variant={BackgroundVariant.Dots}
              gap={16}
              size={1}
              color="rgba(255,255,255,0.05)"
            />
            <MiniMap
              className="!border-white/10 !bg-background/80"
              nodeColor="rgba(0, 122, 255, 0.3)"
              maskColor="rgba(0, 0, 0, 0.5)"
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
      className="flex items-center gap-3 border-b border-border bg-destructive/10 px-3 py-2 text-xs"
    >
      <p className="min-w-0 flex-1 break-words text-muted-foreground">
        <span className="font-medium text-destructive">{title}</span> {detail}
      </p>
      <Button size="sm" variant="outline" className="h-6 text-xs" onClick={onRetry}>
        Retry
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

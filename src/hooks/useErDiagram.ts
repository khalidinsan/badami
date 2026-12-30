import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Edge, Node, XYPosition } from "reactflow";
import { getErLayout, saveErLayout } from "@/db/queries/dbClient";
import { useAutosave } from "@/lib/autosave";
import { autoLayout } from "@/lib/erLayoutEngine";
import { errorText } from "@/lib/errors";

interface ErColumnInfo {
  name: string;
  data_type: string;
  is_primary_key: boolean;
  is_nullable: boolean;
}

interface ErTableInfo {
  name: string;
  columns: ErColumnInfo[];
  foreign_keys: { column: string; ref_table: string; ref_column: string }[];
}

export interface ErNodeData {
  label: string;
  columns: ErColumnInfo[];
}

type Positions = Record<string, XYPosition>;

async function loadPositions(connectionId: string, database: string): Promise<Positions> {
  try {
    const saved = await getErLayout(connectionId, database);
    return saved?.layout_data ? JSON.parse(saved.layout_data) : {};
  } catch (err) {
    // The diagram is still useful with an automatic layout
    console.error("Couldn't load the diagram layout", err);
    return {};
  }
}

/** Saved positions stay as they are. New tables go below them. */
function placeNodes(nodes: Node<ErNodeData>[], edges: Edge[], saved: Positions) {
  const placed = nodes.filter((n) => saved[n.id]).map((n) => ({ ...n, position: saved[n.id] }));
  if (placed.length === 0) return autoLayout(nodes, edges);
  const added = nodes.filter((n) => !saved[n.id]);
  if (added.length === 0) return placed;

  const ids = new Set(added.map((n) => n.id));
  const laidOut = autoLayout(
    added,
    edges.filter((e) => ids.has(e.source) && ids.has(e.target)),
  );
  const left = Math.min(...placed.map((n) => n.position.x));
  const bottom = Math.max(
    ...placed.map((n) => n.position.y + 80 + (n.data as ErNodeData).columns.length * 25),
  );
  return [
    ...placed,
    ...laidOut.map((n) => ({
      ...n,
      position: { x: left + n.position.x, y: bottom + n.position.y },
    })),
  ];
}

export function useErDiagram(poolId: string, connectionId: string, database?: string) {
  const [nodes, setNodes] = useState<Node<ErNodeData>[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  const layoutName = database ?? "default";
  const layout = useAutosave<Positions>(
    `er-layout:${connectionId}:${layoutName}`,
    (positions) => saveErLayout(connectionId, layoutName, JSON.stringify(positions)),
    600,
  );
  const { flush, schedule } = layout;

  const reload = useCallback(async () => {
    const id = ++request.current;
    setLoading(true);
    setError(null);
    try {
      await flush();
      const [tables, saved] = await Promise.all([
        invoke<ErTableInfo[]>("dbc_get_er_schema", { poolId, database: database ?? null }),
        loadPositions(connectionId, layoutName),
      ]);
      if (id !== request.current) return;

      const names = new Set(tables.map((t) => t.name));
      const newEdges = tables.flatMap((t) =>
        t.foreign_keys
          .filter((fk) => names.has(fk.ref_table))
          .map(
            (fk): Edge => ({
              id: `${t.name}.${fk.column}->${fk.ref_table}.${fk.ref_column}`,
              source: t.name,
              target: fk.ref_table,
              sourceHandle: fk.column,
              targetHandle: fk.ref_column,
              type: "smoothstep",
              label: `${fk.column} → ${fk.ref_column}`,
              style: { stroke: "var(--color-primary)", strokeWidth: 1.5 },
              labelStyle: { fontSize: 11, fill: "var(--color-muted-foreground)" },
              labelBgStyle: { fill: "var(--color-card)" },
            }),
          ),
      );
      const newNodes = tables.map(
        (t): Node<ErNodeData> => ({
          id: t.name,
          type: "tableNode",
          data: { label: t.name, columns: t.columns },
          position: { x: 0, y: 0 },
        }),
      );
      setNodes(placeNodes(newNodes, newEdges, saved));
      setEdges(newEdges);
      setLoaded(true);
    } catch (err) {
      if (id === request.current) setError(errorText(err));
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [poolId, connectionId, database, layoutName, flush]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const saveLayout = useCallback(
    (current: Node[]) => schedule(Object.fromEntries(current.map((n) => [n.id, n.position]))),
    [schedule],
  );

  return {
    nodes,
    edges,
    setNodes,
    setEdges,
    loaded,
    loading,
    error,
    reload,
    saveLayout,
    layoutFailed: layout.status === "error",
    retrySaveLayout: layout.retry,
  };
}

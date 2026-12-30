import { getSmoothStepPath, Position, type Edge, type Node } from "reactflow";
import type { ErNodeData } from "@/hooks/useErDiagram";

const HEADER = 29;
const FOOTER = 20;
const ROW = 25;
const MARGIN = 40;

const escapeXml = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/**
 * Draws the diagram as plain SVG. The diagram on screen is made of HTML
 * elements, which image viewers don't show inside an SVG file. The file has its
 * own background, so it always uses the light colours of the design.
 */
export function erDiagramToSvg(nodes: Node<ErNodeData>[], edges: Edge[]): string {
  const boxes = new Map(
    nodes.map((node) => {
      const { columns, label } = node.data;
      const width = node.width ?? 220;
      const height = node.height ?? HEADER + columns.length * ROW + FOOTER;
      const row = (height - HEADER - FOOTER) / Math.max(1, columns.length);
      return [node.id, { ...node.position, width, height, row, columns, label }];
    }),
  );
  const all = [...boxes.values()];
  const left = Math.min(...all.map((b) => b.x)) - MARGIN;
  const top = Math.min(...all.map((b) => b.y)) - MARGIN;
  const width = Math.max(...all.map((b) => b.x + b.width)) + MARGIN - left;
  const height = Math.max(...all.map((b) => b.y + b.height)) + MARGIN - top;

  const columnY = (box: (typeof all)[number], column?: string | null) =>
    box.y + HEADER + (Math.max(0, box.columns.findIndex((c) => c.name === column)) + 0.5) * box.row;

  const lines = edges.flatMap((edge) => {
    const source = boxes.get(edge.source);
    const target = boxes.get(edge.target);
    if (!source || !target) return [];
    const [path] = getSmoothStepPath({
      sourceX: source.x + source.width,
      sourceY: columnY(source, edge.sourceHandle),
      sourcePosition: Position.Right,
      targetX: target.x,
      targetY: columnY(target, edge.targetHandle),
      targetPosition: Position.Left,
    });
    return `<path d="${path}" fill="none" stroke="#1f5bff" stroke-width="1.5" marker-end="url(#arrow)"/>`;
  });

  const tables = all.map((box) => {
    const rows = box.columns.map((column) => {
      const y = columnY(box, column.name) + 4;
      const key = column.is_primary_key;
      return (
        `<text x="${box.x + 12}" y="${y}" font-size="11"${key ? ' font-weight="600"' : ""}>${key ? "● " : ""}${escapeXml(column.name)}</text>` +
        `<text x="${box.x + box.width - 12}" y="${y}" font-size="11" fill="#55658a" text-anchor="end">${escapeXml(column.data_type)}${column.is_nullable ? "" : " *"}</text>`
      );
    });
    return (
      `<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="12" fill="#ffffff" stroke="#c9d5ee"/>` +
      `<path d="M${box.x} ${box.y + HEADER}h${box.width}" stroke="#c9d5ee"/>` +
      `<text x="${box.x + 12}" y="${box.y + 19}" font-size="12" font-weight="600" fill="#1648d6">${escapeXml(box.label)}</text>` +
      rows.join("") +
      `<text x="${box.x + 12}" y="${box.y + box.height - 7}" font-size="11" fill="#55658a">${box.columns.length} ${box.columns.length === 1 ? "column" : "columns"}</text>`
    );
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${left} ${top} ${width} ${height}" font-family="-apple-system, 'Segoe UI', Helvetica, Arial, sans-serif" fill="#0c1a36">`,
    '<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L10 5L0 10z" fill="#1f5bff"/></marker></defs>',
    `<rect x="${left}" y="${top}" width="${width}" height="${height}" fill="#f3f7fe"/>`,
    ...lines,
    ...tables,
    "</svg>",
  ].join("\n");
}

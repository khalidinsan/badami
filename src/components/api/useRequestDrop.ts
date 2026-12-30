import { useState, type DragEvent } from "react";
import type { ApiRequestRow } from "@/types/db";

const REQUEST_TYPE = "application/x-api-request-id";

/** The collection of the request that is dragged. The browser keeps the data secret until the drop. */
let draggedFrom: string | null = null;

export function startRequestDrag(e: DragEvent, request: ApiRequestRow) {
  e.dataTransfer.setData(REQUEST_TYPE, request.id);
  draggedFrom = request.collection_id;
  e.dataTransfer.effectAllowed = "move";
}

/** Accept requests that are dragged within their collection. */
export function useRequestDrop(collectionId: string, onDrop: (requestId: string) => void) {
  const [isOver, setIsOver] = useState(false);
  return {
    isOver,
    dropProps: {
      onDragOver: (e: DragEvent) => {
        if (!e.dataTransfer.types.includes(REQUEST_TYPE)) return;
        // Without this the pointer says that it can't go here
        if (draggedFrom !== collectionId) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setIsOver(true);
      },
      onDragLeave: () => setIsOver(false),
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        setIsOver(false);
        const requestId = e.dataTransfer.getData(REQUEST_TYPE);
        if (requestId && draggedFrom === collectionId) onDrop(requestId);
      },
    },
  };
}

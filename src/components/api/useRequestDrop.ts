import { useState, type DragEvent } from "react";
import { toast } from "sonner";
import type { ApiRequestRow } from "@/types/db";

const REQUEST_TYPE = "application/x-api-request-id";
const COLLECTION_TYPE = "application/x-api-collection-id";

export function startRequestDrag(e: DragEvent, request: ApiRequestRow) {
  e.dataTransfer.setData(REQUEST_TYPE, request.id);
  e.dataTransfer.setData(COLLECTION_TYPE, request.collection_id);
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
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setIsOver(true);
      },
      onDragLeave: () => setIsOver(false),
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        setIsOver(false);
        const requestId = e.dataTransfer.getData(REQUEST_TYPE);
        if (!requestId) return;
        if (e.dataTransfer.getData(COLLECTION_TYPE) !== collectionId) {
          toast.info("Requests can only be moved within their collection");
          return;
        }
        onDrop(requestId);
      },
    },
  };
}

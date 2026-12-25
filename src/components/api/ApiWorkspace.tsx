import { useRef, useState, type ReactNode } from "react";
import { History, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/view-state";
import { useApiCollections } from "@/hooks/useApiCollections";
import { findRequest, useApiStore } from "@/stores/apiStore";
import { ApiSidebar } from "./ApiSidebar";
import { HistoryPanel } from "./HistoryPanel";
import { RequestBuilder } from "./RequestBuilder";

const MIN_WIDTH = 224;
const MAX_WIDTH = 480;

interface ApiWorkspaceProps {
  /** Only show this project's collections and history */
  projectId?: string;
  sidebarOpen?: boolean;
  /** Sits above the request, next to the sidebar */
  header: ReactNode;
}

/** Collections in a sidebar, and the selected request or the history beside it. */
export function ApiWorkspace({ projectId, sidebarOpen = true, header }: ApiWorkspaceProps) {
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

  const [width, setWidth] = useState(MIN_WIDTH);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const endDrag = () => {
    drag.current = null;
  };

  return (
    <div className="flex h-full">
      <div
        inert={!sidebarOpen}
        className="glass-page-sidebar relative shrink-0 overflow-hidden transition-[width] duration-200"
        style={{ width: sidebarOpen ? width : 0 }}
      >
        <ApiSidebar projectId={projectId} />
        <div
          className="absolute right-0 top-0 h-full w-1 cursor-col-resize hover:bg-[#007AFF]/30 active:bg-[#007AFF]/50"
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
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        {header}
        <div className="min-h-0 flex-1 overflow-hidden">
          {showHistory ? (
            <HistoryPanel projectId={projectId} onClose={() => setShowHistory(false)} />
          ) : selected ? (
            <RequestBuilder key={selected.id} row={selected} />
          ) : (
            <EmptyState
              icon={Send}
              title="Select a request or create a new one"
              description="The menu of a collection has New Request."
              className="h-full"
            />
          )}
        </div>
      </div>
    </div>
  );
}

export function HistoryButton() {
  const showHistory = useApiStore((s) => s.showHistory);
  const setShowHistory = useApiStore((s) => s.setShowHistory);
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-7 gap-1.5 text-xs"
      aria-pressed={showHistory}
      onClick={() => setShowHistory(!showHistory)}
    >
      <History className="h-3.5 w-3.5" />
      History
    </Button>
  );
}

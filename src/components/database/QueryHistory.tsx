import { useState, useEffect, useCallback, useRef } from "react";
import { Trash2, Clock, CheckCircle2, CircleAlert, Ban } from "lucide-react";
import { Button } from "@/components/ui/button";
import * as dbQueries from "@/db/queries/dbClient";
import type { DbQueryHistoryRow } from "@/types/db";
import { Badge } from "@/components/ui/badge";
import { PanelHeader, PanelSearch, PanelSkeleton } from "@/components/database/SidePanel";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import { formatTook } from "@/components/database/elapsed";
import { confirmAction } from "@/lib/confirm";
import { useDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";

interface QueryHistoryProps {
  connectionId: string;
  onSelect: (sql: string) => void;
  onClose: () => void;
}

export function QueryHistory({ connectionId, onSelect, onClose }: QueryHistoryProps) {
  /** Null until loaded */
  const [items, setItems] = useState<DbQueryHistoryRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [search, setSearch] = useState("");
  const [clearing, setClearing] = useState(false);
  const request = useRef(0);

  const load = useCallback(async () => {
    const current = ++request.current;
    setError(null);
    try {
      const rows = await dbQueries.getQueryHistory(connectionId, 200);
      if (request.current === current) setItems(rows);
    } catch (err) {
      if (request.current === current) setError(err);
    }
  }, [connectionId]);

  useEffect(() => {
    void load();
  }, [load]);
  // The assistant can clear the history too
  useDataChanged(["connections"], () => void load());

  const handleClear = async () => {
    const confirmed = await confirmAction({
      title: "Clear the query history?",
      description:
        "This deletes the history of this connection. Saved queries stay. This can't be undone.",
      confirmLabel: "Clear history",
      destructive: true,
    });
    if (!confirmed) return;
    setClearing(true);
    try {
      await dbQueries.clearQueryHistory(connectionId);
      request.current++;
      setItems([]);
    } catch (err) {
      toastError("Couldn't clear the history", err);
    } finally {
      setClearing(false);
    }
  };

  const filtered = (items ?? []).filter((item) =>
    item.sql_content.toLowerCase().includes(search.toLowerCase()),
  );

  return (
    <div className="flex h-full flex-col">
      <PanelHeader title="Query history" onClose={onClose} closeLabel="Close history">
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => void handleClear()}
          disabled={clearing || !items?.length}
          aria-label="Clear history"
          title="Clear history"
        >
          <Trash2 />
        </Button>
      </PanelHeader>
      <PanelSearch value={search} onChange={setSearch} label="Search history" />

      {/* Items */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-24">
        {items === null ? (
          error ? (
            <ErrorState
              compact
              title="Couldn't load the history"
              error={error}
              onRetry={() => void load()}
            />
          ) : (
            <PanelSkeleton label="Loading the history" />
          )
        ) : (
          filtered.length === 0 && (
            <EmptyState
              compact
              icon={Clock}
              title={search ? "No matching queries" : "No queries yet"}
              description={search ? undefined : "Queries you run on this connection appear here."}
            />
          )
        )}
        {filtered.map((item) => (
          <button
            key={item.id}
            className="flex w-full flex-col gap-1 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-well"
            title={item.sql_content}
            onClick={() => onSelect(item.sql_content)}
          >
            <div className="flex items-center gap-1.5">
              {item.status === "success" ? (
                <CheckCircle2 role="img" aria-label="Finished" className="size-3.5 shrink-0 text-success" />
              ) : item.status === "cancelled" ? (
                <Ban role="img" aria-label="Stopped" className="size-3.5 shrink-0 text-muted-foreground" />
              ) : (
                <CircleAlert role="img" aria-label="Failed" className="size-3.5 shrink-0 text-danger" />
              )}
              <span className="truncate font-mono text-xs">{item.sql_content}</span>
            </div>
            <div className="flex items-center gap-2 pl-5 text-[11px] text-muted-foreground">
              <span>{formatTime(item.executed_at)}</span>
              {item.duration_ms !== null && <span>{formatTook(item.duration_ms)}</span>}
              {item.rows_affected !== null && (
                <span>
                  {item.rows_affected.toLocaleString()} {item.rows_affected === 1 ? "row" : "rows"}
                </span>
              )}
              {item.database_name && (
                <Badge variant="secondary" className="max-w-24 shrink truncate px-1.5 py-0 text-[11px]">
                  {item.database_name}
                </Badge>
              )}
            </div>
            {item.error_message && (
              <span className="truncate pl-5 text-[11px] text-danger-ink">{item.error_message}</span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const diff = now.getTime() - d.getTime();
  if (diff < 60000) return "Just now";
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  return d.toLocaleDateString();
}

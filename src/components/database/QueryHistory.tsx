import { useState, useEffect, useCallback, useRef } from "react";
import { Ban, CircleCheck, CircleX, Clock, Search, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import * as dbQueries from "@/db/queries/dbClient";
import type { DbQueryHistoryRow } from "@/types/db";
import { Notice } from "@/components/ui/notice";
import { Tip } from "@/components/ui/tooltip";
import { useDbStore } from "@/stores/dbStore";
import { PanelHeader, PanelSearch, PanelSkeleton } from "@/components/database/SidePanel";
import { EmptyState } from "@/components/ui/view-state";
import { formatTook } from "@/components/database/elapsed";
import { confirmAction } from "@/lib/confirm";
import { useDataChanged } from "@/lib/dataEvents";
import { errorText } from "@/lib/errors";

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

  const handleClear = () => {
    const connection = useDbStore.getState().connections.find((c) => c.id === connectionId);
    void confirmAction({
      title: "Clear the query history?",
      description: `Only for ${connection?.name ?? "this connection"}. Saved queries stay. This can't be undone.`,
      confirmLabel: "Clear history",
      cancelLabel: "Keep it",
      destructive: true,
      run: async () => {
        await dbQueries.clearQueryHistory(connectionId);
        request.current++;
        setItems([]);
      },
      runningLabel: "Clearing",
      failedTitle: "Couldn't clear the history",
    });
  };

  const filtered = (items ?? []).filter((item) =>
    item.sql_content.toLowerCase().includes(search.toLowerCase()),
  );

  return (
    <div className="flex h-full flex-col">
      <PanelHeader title="Query history" onClose={onClose} closeLabel="Close history">
        <Tip label="Clear history" side="bottom">
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={handleClear}
            disabled={!items?.length}
            aria-label="Clear history"
          >
            <Trash2 />
          </Button>
        </Tip>
      </PanelHeader>
      <PanelSearch value={search} onChange={setSearch} label="Search history" />

      {/* Items */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-24">
        {items === null ? (
          error ? (
            <Notice
              title="Couldn't load the history"
              className="mx-1 flex-wrap"
              action={
                <Button size="sm" variant="outline" onClick={() => void load()}>
                  Try again
                </Button>
              }
            >
              {errorText(error)}
            </Notice>
          ) : (
            <PanelSkeleton label="Loading the history" />
          )
        ) : (
          filtered.length === 0 && (
            <EmptyState
              compact
              icon={search ? Search : Clock}
              title={search ? "No matching queries" : "No queries yet"}
              description={search ? undefined : "Queries you run on this connection appear here."}
            />
          )
        )}
        {filtered.map((item) => (
          <button
            key={item.id}
            className="flex w-full flex-col gap-1 rounded-xl px-2.5 py-2 text-left outline-none transition-colors hover:bg-well focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            title={item.sql_content}
            onClick={() => onSelect(item.sql_content)}
          >
            <span className="flex max-w-full items-center gap-2">
              {item.status === "success" ? (
                <CircleCheck role="img" aria-label="Finished" className="size-3.5 shrink-0 text-success-ink" />
              ) : item.status === "cancelled" ? (
                <Ban role="img" aria-label="Stopped" className="size-3.5 shrink-0 text-muted-foreground" />
              ) : (
                <CircleX role="img" aria-label="Failed" className="size-3.5 shrink-0 text-danger-ink" />
              )}
              <span className="truncate font-mono text-xs">{item.sql_content}</span>
            </span>
            <span className="max-w-full truncate pl-[22px] text-[11px] text-muted-foreground tabular-nums">
              {[
                formatTime(item.executed_at),
                item.duration_ms !== null && formatTook(item.duration_ms),
                item.rows_affected !== null &&
                  `${item.rows_affected.toLocaleString()} ${item.rows_affected === 1 ? "row" : "rows"}`,
                item.database_name,
              ]
                .filter(Boolean)
                .join(", ")}
            </span>
            {item.error_message && (
              <span className="max-w-full truncate pl-[22px] text-[11px] text-danger-ink">{item.error_message}</span>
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

import { useState, useEffect, useCallback, useRef } from "react";
import { X, Search, Trash2, Clock, CheckCircle2, AlertCircle, Ban } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import * as dbQueries from "@/db/queries/dbClient";
import type { DbQueryHistoryRow } from "@/types/db";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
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
      {/* Header */}
      <div className="flex items-center justify-between border-b border-white/10 px-3 py-2">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <Clock className="h-3.5 w-3.5" />
          Query history
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 text-muted-foreground"
            onClick={() => void handleClear()}
            disabled={clearing || !items?.length}
            aria-label="Clear history"
            title="Clear history"
          >
            <Trash2 className="h-3 w-3" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 text-muted-foreground"
            onClick={onClose}
            aria-label="Close history"
          >
            <X className="h-3 w-3" />
          </Button>
        </div>
      </div>

      {/* Search */}
      <div className="border-b border-white/10 px-2 py-1.5">
        <div className="relative">
          <Search className="absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search history..."
            aria-label="Search history"
            className="h-7 pl-7 text-xs"
          />
        </div>
      </div>

      {/* Items */}
      <div className="flex-1 overflow-y-auto">
        {items === null ? (
          error ? (
            <ErrorState
              compact
              title="Couldn't load the history"
              error={error}
              onRetry={() => void load()}
            />
          ) : (
            <LoadingState compact />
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
            className="flex w-full flex-col gap-0.5 border-b border-white/5 px-3 py-2 text-left hover:bg-white/5"
            onClick={() => onSelect(item.sql_content)}
          >
            <div className="flex items-center gap-1.5">
              {item.status === "success" ? (
                <CheckCircle2 className="h-3 w-3 shrink-0 text-green-400" />
              ) : item.status === "cancelled" ? (
                <Ban className="h-3 w-3 shrink-0 text-muted-foreground" />
              ) : (
                <AlertCircle className="h-3 w-3 shrink-0 text-red-400" />
              )}
              <span className="truncate text-xs font-mono">{item.sql_content}</span>
            </div>
            <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
              <span>{formatTime(item.executed_at)}</span>
              {item.duration_ms !== null && <span>{item.duration_ms}ms</span>}
              {item.rows_affected !== null && <span>{item.rows_affected} rows</span>}
              {item.database_name && (
                <span className="rounded bg-white/5 px-1">{item.database_name}</span>
              )}
            </div>
            {item.error_message && (
              <span className="truncate text-[10px] text-red-400/70">{item.error_message}</span>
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
  if (diff < 60000) return "just now";
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  return d.toLocaleDateString();
}

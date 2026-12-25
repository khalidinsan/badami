import { useMemo, useState } from "react";
import { Search, Trash2, X, Filter, Clock } from "lucide-react";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ScrollArea } from "@/components/ui/scroll-area";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import type { ApiHistorySummary } from "@/db/queries/api";
import { HISTORY_LIMIT, useApiHistory } from "@/hooks/useApiHistory";
import { confirmAction } from "@/lib/confirm";
import { formatDateTime } from "@/lib/dateUtils";
import { toastError } from "@/lib/errors";
import { METHOD_COLORS, HTTP_METHODS } from "@/types/api";
import type { HttpMethod } from "@/types/api";
import { HistoryDetail, StatusBadge } from "./HistoryDetail";

dayjs.extend(relativeTime);

interface HistoryPanelProps {
  /** Only show requests of this project's collections */
  projectId?: string;
  onClose: () => void;
}

type StatusFilter = "all" | "2xx" | "3xx" | "4xx" | "5xx" | "error";

export function HistoryPanel({ projectId, onClose }: HistoryPanelProps) {
  const { entries, error, reload, remove, clear } = useApiHistory(projectId);
  const [openId, setOpenId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [methodFilter, setMethodFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (entries ?? []).filter(
      (h) =>
        h.url.toLowerCase().includes(q) &&
        (methodFilter === "all" || h.method === methodFilter) &&
        (statusFilter === "all" ||
          (statusFilter === "error"
            ? !h.status_code
            : String(h.status_code ?? "")[0] === statusFilter[0])),
    );
  }, [entries, search, methodFilter, statusFilter]);

  const handleClear = async () => {
    const confirmed = await confirmAction({
      title: projectId ? "Clear this project's history?" : "Clear all history?",
      description: projectId
        ? "All sent requests of this project and their responses are deleted. Your saved requests stay."
        : "All sent requests and their responses are deleted, including those of projects. Your saved requests stay.",
      confirmLabel: "Clear history",
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await clear();
    } catch (err) {
      toastError("Couldn't clear the history", err);
    }
  };

  const handleDelete = async (entry: ApiHistorySummary) => {
    const confirmed = await confirmAction({
      title: "Delete this history entry?",
      description: `${entry.method} ${entry.url}\nIts stored request and response are lost.`,
      confirmLabel: "Delete entry",
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await remove(entry.id);
      if (openId === entry.id) setOpenId(null);
    } catch (err) {
      toastError("Couldn't delete the history entry", err);
    }
  };

  const clearFilters = () => {
    setSearch("");
    setMethodFilter("all");
    setStatusFilter("all");
  };

  if (openId) {
    return <HistoryDetail key={openId} entryId={openId} onBack={() => setOpenId(null)} />;
  }

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-white/10 px-3 py-2">
        <div className="flex items-center gap-1.5">
          <Clock className="h-3.5 w-3.5 text-[#007AFF]" />
          <h3 className="text-xs font-semibold">History</h3>
          {entries && (
            <span className="rounded-full bg-muted/60 px-1.5 py-px text-[10px] text-muted-foreground">
              {filtered.length}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {!!entries?.length && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 gap-1 text-[10px] text-muted-foreground hover:text-destructive"
              onClick={handleClear}
            >
              Clear All
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            aria-label="Close history"
            onClick={onClose}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Search + Filters */}
      <div className="space-y-2 border-b border-white/5 px-3 py-2">
        <div className="relative">
          <Search className="absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search URL..."
            aria-label="Search history by URL"
            className="h-7 border-white/10 bg-white/5 pl-7 text-xs"
          />
        </div>
        <div className="flex gap-2">
          <Select value={methodFilter} onValueChange={setMethodFilter}>
            <SelectTrigger
              className="h-6 w-28 border-white/10 bg-white/5 text-[10px]"
              aria-label="Method"
            >
              <Filter className="mr-1 h-2.5 w-2.5" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Methods</SelectItem>
              {HTTP_METHODS.map((m) => (
                <SelectItem key={m} value={m}>
                  <span style={{ color: METHOD_COLORS[m] }}>{m}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as StatusFilter)}>
            <SelectTrigger
              className="h-6 w-24 border-white/10 bg-white/5 text-[10px]"
              aria-label="Status"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Status</SelectItem>
              <SelectItem value="2xx">
                <span className="text-green-500">2xx</span>
              </SelectItem>
              <SelectItem value="3xx">
                <span className="text-blue-500">3xx</span>
              </SelectItem>
              <SelectItem value="4xx">
                <span className="text-yellow-500">4xx</span>
              </SelectItem>
              <SelectItem value="5xx">
                <span className="text-red-500">5xx</span>
              </SelectItem>
              <SelectItem value="error">
                <span className="text-gray-500">Failed</span>
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* History list */}
      <ScrollArea className="min-h-0 flex-1">
        <div className="px-2 pb-2">
          {!entries && error ? (
            <ErrorState
              title="Couldn't load the history"
              error={error}
              onRetry={() => void reload()}
            />
          ) : !entries ? (
            <LoadingState label="Loading history..." />
          ) : entries.length === 0 ? (
            <EmptyState
              icon={Clock}
              title="No history yet"
              description="Requests you send show up here."
            />
          ) : filtered.length === 0 ? (
            <EmptyState
              title="No matching entries"
              action={
                <Button size="sm" variant="outline" className="h-7 text-xs" onClick={clearFilters}>
                  Clear filters
                </Button>
              }
            />
          ) : (
            filtered.map((entry) => (
              <div
                key={entry.id}
                className="group flex items-center rounded-md transition-colors focus-within:bg-white/5 hover:bg-white/5"
              >
                <button
                  type="button"
                  onClick={() => setOpenId(entry.id)}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs"
                >
                  <StatusBadge status={entry.status_code} />
                  <span
                    className="w-12 shrink-0 text-[10px] font-bold"
                    style={{ color: METHOD_COLORS[entry.method as HttpMethod] || "#6b7280" }}
                  >
                    {entry.method}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground">
                    {entry.url}
                  </span>
                  {!!entry.elapsed_ms && (
                    <span className="shrink-0 text-[10px] text-muted-foreground/60">
                      {entry.elapsed_ms} ms
                    </span>
                  )}
                  <span
                    className="shrink-0 text-[10px] text-muted-foreground/60"
                    title={formatDateTime(entry.sent_at)}
                  >
                    {dayjs(entry.sent_at).fromNow()}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleDelete(entry)}
                  title="Delete"
                  aria-label={`Delete ${entry.method} ${entry.url} from history`}
                  className="mr-1 shrink-0 rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-focus-within:opacity-100 group-hover:opacity-100"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            ))
          )}
          {entries?.length === HISTORY_LIMIT && (
            <p className="py-3 text-center text-[10px] text-muted-foreground">
              Showing the newest {HISTORY_LIMIT} requests
            </p>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

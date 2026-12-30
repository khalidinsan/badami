import { useMemo, useState } from "react";
import { Search, Trash2, X } from "lucide-react";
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
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import type { ApiHistorySummary } from "@/db/queries/api";
import { HISTORY_LIMIT, useApiHistory } from "@/hooks/useApiHistory";
import { confirmAction } from "@/lib/confirm";
import { formatDateTime } from "@/lib/dateUtils";
import { toastError } from "@/lib/errors";
import { HTTP_METHODS } from "@/types/api";
import { MethodBadge, StatusBadge } from "./badges";
import { HistoryDetail } from "./HistoryDetail";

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
    <section
      aria-label="History"
      className="surface-card @container flex h-full flex-col overflow-hidden"
    >
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 pt-3.5 pb-3">
        <h2 className="flex-1 px-1 font-display text-[17px] font-semibold @2xl:flex-none">
          History
          {entries && (
            <span className="ml-2 font-sans text-xs font-medium text-muted-foreground tabular-nums">
              {filtered.length}
            </span>
          )}
        </h2>
        {/* On a line of its own when there is no room beside the title */}
        <div className="order-last flex w-full items-center gap-2 @2xl:order-none @2xl:w-auto @2xl:flex-1">
          <div className="relative min-w-0 flex-1">
            <Search className="absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Find by address"
              aria-label="Search history by URL"
              className="rounded-full pl-10 text-[13px] md:text-[13px]"
            />
          </div>
          <Select value={methodFilter} onValueChange={setMethodFilter}>
            <SelectTrigger className="rounded-full text-[13px]" aria-label="Method">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All methods</SelectItem>
              {HTTP_METHODS.map((m) => (
                <SelectItem key={m} value={m}>
                  <MethodBadge method={m} />
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as StatusFilter)}>
            <SelectTrigger className="rounded-full text-[13px]" aria-label="Status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Any status</SelectItem>
              <SelectItem value="2xx">2xx success</SelectItem>
              <SelectItem value="3xx">3xx redirect</SelectItem>
              <SelectItem value="4xx">4xx client error</SelectItem>
              <SelectItem value="5xx">5xx server error</SelectItem>
              <SelectItem value="error">No answer</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {!!entries?.length && (
          <Button variant="ghost" size="sm" onClick={handleClear}>
            <Trash2 />
            Clear all
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" aria-label="Close history" onClick={onClose}>
          <X />
        </Button>
      </div>

      <div className="min-h-0 flex-1 border-t border-border overflow-y-auto">
        <div className="px-3 pt-2 pb-24">
          {!entries && error ? (
            <ErrorState
              title="Couldn't load the history"
              error={error}
              onRetry={() => void reload()}
            />
          ) : !entries ? (
            <div role="status" className="view-state-delayed space-y-3 p-2">
              <span className="sr-only">Loading history</span>
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <Skeleton key={i} className="h-6 w-full" />
              ))}
            </div>
          ) : entries.length === 0 ? (
            <EmptyState
              art="api"
              title="No history yet"
              description="Every request you send shows up here, with its answer."
            />
          ) : filtered.length === 0 ? (
            <EmptyState
              art="searchempty"
              title="No matching requests"
              description="Try another address, method, or status."
              action={
                <Button variant="outline" onClick={clearFilters}>
                  Clear filters
                </Button>
              }
            />
          ) : (
            filtered.map((entry) => (
              <div
                key={entry.id}
                className="group flex items-center rounded-xl transition-colors focus-within:bg-well hover:bg-well"
              >
                <button
                  type="button"
                  onClick={() => setOpenId(entry.id)}
                  className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-2 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="flex w-14 shrink-0">
                    <StatusBadge status={entry.status_code} />
                  </span>
                  <span className="flex w-[50px] shrink-0">
                    <MethodBadge method={entry.method} short />
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-xs">{entry.url}</span>
                  {!!entry.elapsed_ms && (
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      {entry.elapsed_ms} ms
                    </span>
                  )}
                  <span
                    className="shrink-0 text-xs text-muted-foreground"
                    title={formatDateTime(entry.sent_at)}
                  >
                    {dayjs(entry.sent_at).fromNow()}
                  </span>
                </button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => void handleDelete(entry)}
                  title="Delete"
                  aria-label={`Delete ${entry.method} ${entry.url} from history`}
                  className="mr-1 text-muted-foreground opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-danger-soft hover:text-danger-ink"
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            ))
          )}
          {entries?.length === HISTORY_LIMIT && (
            <p className="py-3 text-center text-xs text-muted-foreground">
              Showing the newest {HISTORY_LIMIT} requests
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

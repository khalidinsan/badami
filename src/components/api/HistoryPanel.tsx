import { useMemo, useState } from "react";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { ExternalLink, ListFilter, MoreHorizontal, RotateCcw, SquareTerminal, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { copyText } from "@/components/database/copyText";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { CloseButton } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SearchField } from "@/components/ui/field";
import type { MenuDef } from "@/components/ui/menu";
import { StepSlide } from "@/components/ui/motion";
import { Notice } from "@/components/ui/notice";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/view-state";
import { getHistoryEntry, type ApiHistorySummary } from "@/db/queries/api";
import { HISTORY_LIMIT, requestOfEntry, restoreFromHistory, useApiHistory } from "@/hooks/useApiHistory";
import { confirmAction } from "@/lib/confirm";
import { generateCurl } from "@/lib/curlExporter";
import { formatDateTime } from "@/lib/dateUtils";
import { errorText, toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { findRequest, useApiStore } from "@/stores/apiStore";
import { HTTP_METHODS } from "@/types/api";
import type { ApiHistoryRow } from "@/types/db";
import { BadgeSlot, METHOD_WORDS, MethodBadge, StatusBadge } from "./badges";
import { HistoryDetail } from "./HistoryDetail";

dayjs.extend(relativeTime);

interface HistoryPanelProps {
  /** Only show requests of this project's collections */
  projectId?: string;
  onClose: () => void;
}

type StatusFilter = "all" | "2xx" | "3xx" | "4xx" | "5xx" | "error";

const STATUS_FILTERS: {
  value: StatusFilter;
  mark: string;
  label: string;
  variant: "success" | "default" | "warning" | "destructive" | "secondary";
}[] = [
  { value: "2xx", mark: "2xx", label: "Success", variant: "success" },
  { value: "3xx", mark: "3xx", label: "Redirect", variant: "default" },
  { value: "4xx", mark: "4xx", label: "Client error", variant: "warning" },
  { value: "5xx", mark: "5xx", label: "Server error", variant: "destructive" },
  { value: "error", mark: "None", label: "No answer", variant: "secondary" },
];

const FILTER_ICON = (
  <BadgeSlot>
    <ListFilter className="size-4 text-ink-2" />
  </BadgeSlot>
);

async function fullEntry(id: string): Promise<ApiHistoryRow> {
  const entry = await getHistoryEntry(id);
  if (!entry) throw new Error("This entry was deleted.");
  return entry;
}

/** Opens a sent request as a new one, and says when its auth settings are missing. */
export async function restoreEntry(entry: ApiHistoryRow) {
  if (await restoreFromHistory(entry)) return;
  toast.success("Restored as a new request", {
    description: "History doesn't keep auth settings. Enter them again in the Auth tab.",
  });
}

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
          (statusFilter === "error" ? !h.status_code : String(h.status_code ?? "")[0] === statusFilter[0])),
    );
  }, [entries, search, methodFilter, statusFilter]);

  const handleClear = () =>
    void confirmAction({
      title: projectId ? "Clear this project's history?" : "Clear all history?",
      description: projectId
        ? "Every sent request of this project and its answer go. Your saved requests stay."
        : "Every sent request and its answer go, also those of projects. Your saved requests stay.",
      confirmLabel: "Clear history",
      cancelLabel: "Keep it",
      destructive: true,
      run: clear,
      runningLabel: "Clearing",
      failedTitle: "Couldn't clear the history",
    });

  const handleDelete = async (entry: ApiHistorySummary) => {
    const deleted = await confirmAction({
      title: "Delete this entry?",
      description: `${entry.method} ${entry.url}\nIts request and answer are lost.`,
      confirmLabel: "Delete entry",
      destructive: true,
      run: () => remove(entry.id),
      runningLabel: "Deleting",
      failedTitle: "Couldn't delete the entry",
    });
    if (deleted && openId === entry.id) setOpenId(null);
  };

  const menu = (entry: ApiHistorySummary) => (): MenuDef => {
    const original = findRequest(useApiStore.getState().requests, entry.request_id);
    return {
      groups: [
        {
          items: [
            original && {
              label: "Open request",
              icon: ExternalLink,
              onSelect: () => useApiStore.getState().selectRequest(original.id),
            },
            {
              label: "Restore as new request",
              icon: RotateCcw,
              onSelect: () =>
                void fullEntry(entry.id)
                  .then(restoreEntry)
                  .catch((err) => toastError("Couldn't restore the request", err)),
            },
            {
              label: "Copy as cURL",
              icon: SquareTerminal,
              onSelect: () =>
                void fullEntry(entry.id)
                  .then((full) => copyText(generateCurl(requestOfEntry(full)), "cURL copied"))
                  .catch((err) => toastError("Couldn't copy the cURL command", err)),
            },
          ],
        },
      ],
      danger: [{ label: "Delete entry", icon: Trash2, onSelect: () => void handleDelete(entry) }],
    };
  };

  const clearFilters = () => {
    setSearch("");
    setMethodFilter("all");
    setStatusFilter("all");
  };

  // The list stays mounted below, so Back returns to the same place in it
  return (
    <>
      {openId && (
        <StepSlide step={1} className="motion-step h-full">
          <HistoryDetail key={openId} entryId={openId} onBack={() => setOpenId(null)} />
        </StepSlide>
      )}
      <section
        aria-label="History"
        className={cn("surface-card @container flex h-full flex-col overflow-hidden", openId && "hidden")}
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
            <SearchField
              value={search}
              onChange={setSearch}
              label="Search history by URL"
              placeholder="Find by address"
              className="min-w-0 flex-1 [&_input]:border-transparent [&_input]:bg-well [&_input]:text-[13px]"
            />
            <Select value={methodFilter} onValueChange={setMethodFilter}>
              <SelectTrigger className="rounded-full text-[13px]" aria-label="Method">
                <SelectValue>{methodFilter === "all" ? "All methods" : methodFilter}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all" icon={FILTER_ICON}>
                  All methods
                </SelectItem>
                <SelectSeparator />
                {HTTP_METHODS.map((m) => (
                  <SelectItem
                    key={m}
                    value={m}
                    icon={
                      <BadgeSlot>
                        <MethodBadge method={m} />
                      </BadgeSlot>
                    }
                  >
                    {METHOD_WORDS[m]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as StatusFilter)}>
              <SelectTrigger className="rounded-full text-[13px]" aria-label="Status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all" icon={FILTER_ICON}>
                  Any status
                </SelectItem>
                <SelectSeparator />
                {STATUS_FILTERS.map(({ value, mark, label, variant }) => (
                  <SelectItem
                    key={value}
                    value={value}
                    icon={
                      <BadgeSlot>
                        <Badge variant={variant} className="font-semibold">
                          {mark}
                        </Badge>
                      </BadgeSlot>
                    }
                  >
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {!!entries?.length && (
            <Button variant="ghost" size="sm" onClick={handleClear}>
              <Trash2 />
              Clear all
            </Button>
          )}
          <CloseButton label="Close history" onClick={onClose} />
        </div>

        <div className="min-h-0 flex-1 border-t border-border overflow-y-auto">
          <div className="px-3 pt-2 pb-24">
            {!entries && error ? (
              <Notice
                title="Couldn't load the history"
                action={
                  <Button size="sm" variant="outline" onClick={() => void reload()}>
                    Try again
                  </Button>
                }
              >
                {errorText(error)}
              </Notice>
            ) : !entries ? (
              <div role="status" className="view-state-delayed space-y-3 p-2">
                <span className="sr-only">Loading history</span>
                {[92, 74, 84, 66, 88, 70].map((width) => (
                  <Skeleton key={width} className="my-3 h-3 rounded-full" style={{ width: `${width}%` }} />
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
                  <Button variant="secondary" onClick={clearFilters}>
                    Clear filters
                  </Button>
                }
              />
            ) : (
              filtered.map((entry) => (
                <ContextMenu key={entry.id}>
                  <ContextMenuTrigger asChild>
                    <div className="flex items-center rounded-xl transition-colors focus-within:bg-well hover:bg-well">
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
                        <span className="shrink-0 text-xs text-muted-foreground" title={formatDateTime(entry.sent_at)}>
                          {dayjs(entry.sent_at).fromNow()}
                        </span>
                      </button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`More actions for ${entry.method} ${entry.url}`}
                            className="mr-1 text-muted-foreground data-[state=open]:bg-track"
                          >
                            <MoreHorizontal />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" menu={menu(entry)} />
                      </DropdownMenu>
                    </div>
                  </ContextMenuTrigger>
                  <ContextMenuContent menu={menu(entry)} />
                </ContextMenu>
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
    </>
  );
}

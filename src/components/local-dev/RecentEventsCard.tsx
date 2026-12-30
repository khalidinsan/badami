import { useState } from "react";
import { ChevronDown, CircleAlert, Info, Trash2, TriangleAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapse } from "@/components/ui/motion";
import {
  clearPersistedEvents,
  useLocalDevStore,
  type RecentServiceEvent,
} from "@/stores/localDevStore";
import { cn } from "@/lib/utils";

/**
 * In-memory supervisor transition log.
 *
 * Fed by `acquireServiceEvents`, which listens on the `ld://service-*` topics
 * plus `ld://mariadb-crashed`. Capped at the store's `MAX_RECENT_EVENTS`.
 * "Clear" wipes both the in-memory list and `local_dev_events` on disk — the
 * authoritative audit lives in that table, not here.
 */
export function RecentEventsCard() {
  const events = useLocalDevStore((s) => s.recentEvents);
  const clearRecentEvents = useLocalDevStore((s) => s.clearRecentEvents);
  const [open, setOpen] = useState(false);

  const errors = events.filter((e) => e.level === "error").length;
  const warnings = events.filter((e) => e.level === "warn").length;

  return (
    <section className="surface-card px-[18px] py-4" aria-label="Recent events">
      <div className="flex min-h-8 items-center gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronDown
            className={cn("size-4 shrink-0 text-ink-2 transition-transform", !open && "-rotate-90")}
          />
          <h2 className="truncate font-display text-[17px] font-semibold">Recent events</h2>
          {errors > 0 && (
            <Badge variant="destructive">
              {errors} error{errors === 1 ? "" : "s"}
            </Badge>
          )}
          {warnings > 0 && (
            <Badge variant="warning">
              {warnings} warning{warnings === 1 ? "" : "s"}
            </Badge>
          )}
          {events.length === 0 && <span className="text-xs text-muted-foreground">None yet</span>}
        </button>
        {events.length > 0 && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              clearRecentEvents();
              // Fire-and-forget: the persisted audit lives in a separate
              // table and should match what the user just emptied in the UI.
              void clearPersistedEvents();
            }}
          >
            <Trash2 />
            Clear
          </Button>
        )}
      </div>
      <Collapse open={open}>
        {events.length === 0 ? (
          <p className="pt-2 pl-6 text-[13px] text-muted-foreground">
            Starts, stops, and crashes appear here.
          </p>
        ) : (
          <ul className="pt-1">
            {events.map((event) => (
              <EventRow key={event.id} event={event} />
            ))}
          </ul>
        )}
      </Collapse>
    </section>
  );
}

const LEVELS = {
  error: { icon: CircleAlert, className: "text-danger-ink" },
  warn: { icon: TriangleAlert, className: "text-warning-ink" },
  info: { icon: Info, className: "text-muted-foreground" },
  debug: { icon: Info, className: "text-muted-foreground" },
};

function EventRow({ event }: { event: RecentServiceEvent }) {
  const openServiceLog = useLocalDevStore((s) => s.openServiceLog);
  const { icon: Icon, className } = LEVELS[event.level];
  return (
    <li className="flex items-center gap-2.5 border-t border-border py-2 text-[13px] first:border-0">
      <Icon className={cn("size-4 shrink-0", className)} aria-label={event.level} />
      <p className="min-w-0 flex-1 break-words">{event.message}</p>
      <time className="shrink-0 text-xs text-muted-foreground tabular-nums" dateTime={event.at}>
        {new Date(event.at).toLocaleTimeString()}
      </time>
      <Button size="xs" variant="ghost" onClick={() => openServiceLog(event.service_id)}>
        Log
      </Button>
    </li>
  );
}

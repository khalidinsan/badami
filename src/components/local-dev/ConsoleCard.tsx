import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { v4 as uuidv4 } from "uuid";
import { AnimatePresence, motion } from "framer-motion";
import { CircleCheck, Filter, Pause, Play, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EASE_OUT, RefreshIcon } from "@/components/ui/motion";
import { NoticeSlot } from "@/components/ui/notice";
import { Segmented } from "@/components/ui/segmented";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Tip } from "@/components/ui/tooltip";
import { LoadErrorNote } from "@/components/local-dev/LoadErrorNote";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { serviceName, useLocalDevStore, type RecentServiceEvent } from "@/stores/localDevStore";
import {
  isServiceRunning,
  serviceStatusShort,
  type LogStreamFrame,
  type LogTailResult,
} from "@/types/localDev";
import { serviceIcon } from "./menus";
import { useStackHealth } from "./serviceView";

/** Max lines kept in-memory before trimming the head of the view. */
const MAX_LIVE_LINES = 2000;
/** How often to refresh Problems scan while following (no per-service event). */
const PROBLEMS_POLL_MS = 2500;

type LineLevel = "error" | "warn" | null;

/**
 * Classify a log line so failures are visible without reading every line.
 *
 * Mirrors `classify_log_line` in supervisor.rs, which does the same job for the
 * Problems scan. Covers the three formats this stack produces: nginx
 * (`[error]`), PHP-FPM / PHP (`PHP Fatal error`, `WARNING:`), MariaDB (`[ERROR]`).
 */
function lineLevel(line: string): LineLevel {
  if (/\[(error|crit|alert|emerg)\]|\[ERROR\]|PHP (Fatal error|Parse error)|\bFATAL\b/i.test(line)) {
    return "error";
  }
  if (/\[warn\]|\[Warning\]|^WARNING:|PHP Warning|\bdeprecated\b/i.test(line)) {
    return "warn";
  }
  return null;
}

const LEVEL_CLASS: Record<Exclude<LineLevel, null>, string> = {
  error: "text-[#ffa3a6]",
  warn: "text-[#ffc98f]",
};

/** Split a line around case-insensitive matches so they can be marked. */
function highlightParts(text: string, query: string): Array<{ s: string; hit: boolean }> {
  if (!query) return [{ s: text, hit: false }];
  const parts: Array<{ s: string; hit: boolean }> = [];
  const lowerText = text.toLowerCase();
  const lowerQuery = query.toLowerCase();
  let from = 0;
  for (;;) {
    const at = lowerText.indexOf(lowerQuery, from);
    if (at === -1) break;
    if (at > from) parts.push({ s: text.slice(from, at), hit: false });
    parts.push({ s: text.slice(at, at + query.length), hit: true });
    from = at + query.length;
  }
  if (from < text.length) parts.push({ s: text.slice(from), hit: false });
  return parts;
}

function LogLine({ text, level, query = "" }: { text: string; level: LineLevel; query?: string }) {
  return (
    <div className={cn("break-all whitespace-pre-wrap", level && LEVEL_CLASS[level])}>
      {highlightParts(text, query).map((p, i) =>
        p.hit ? (
          <mark key={i} className="rounded-sm bg-[#ffc98f]/30 text-inherit">
            {p.s}
          </mark>
        ) : (
          <span key={i}>{p.s}</span>
        ),
      )}
    </div>
  );
}

interface ConsoleCardProps {
  /**
   * The card is actually on screen.
   *
   * The Local Dev page stays mounted under tab keep-alive, and sibling sub-tabs
   * only hide it with CSS. Without this it would keep tailing log files while
   * the user is somewhere else entirely.
   */
  active: boolean;
}

/** Live view of the stack: what just happened, one service's log, or all problems. */
export function ConsoleCard({ active }: ConsoleCardProps) {
  const logsOpen = useLocalDevStore((s) => s.logsOpen);
  const logMode = useLocalDevStore((s) => s.logMode);
  const selected = useLocalDevStore((s) => s.selectedServiceId);
  const setLogsOpen = useLocalDevStore((s) => s.setLogsOpen);
  const setLogMode = useLocalDevStore((s) => s.setLogMode);
  const { running } = useStackHealth();
  const busy = useLocalDevStore((s) => s.run !== null);
  const card = useRef<HTMLElement>(null);
  const view = logsOpen ? logMode : "events";

  // "Show log" can be far away from here.
  const shown = useRef(logsOpen);
  useEffect(() => {
    if (logsOpen && active && !shown.current) {
      card.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
    shown.current = logsOpen;
  }, [logsOpen, active, selected]);

  return (
    // Always dark, so the controls in it take their dark colours too.
    <section
      ref={card}
      aria-label="What's happening"
      className="dark elev-card flex h-[330px] flex-col overflow-hidden rounded-2xl bg-console text-[#dce6ff]"
    >
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-[18px] pt-3.5 pb-2">
        <h2 className="flex-1 text-[13px] font-semibold whitespace-nowrap">What&apos;s happening</h2>
        <span className="text-xs text-[#8fa3d1]">{running > 0 || busy ? "Live" : "Nothing running"}</span>
        <Segmented
          label="What to show"
          value={view}
          onChange={(next) => {
            setLogsOpen(next !== "events");
            if (next !== "events") setLogMode(next);
          }}
          options={[
            { value: "events", label: "Events" },
            { value: "tail", label: "Log" },
            { value: "problems", label: "Problems" },
          ]}
        />
      </div>
      {view === "events" ? (
        <EventsView active={active} />
      ) : view === "tail" ? (
        <TailView active={active} />
      ) : (
        <ProblemsView active={active} />
      )}
    </section>
  );
}

const BODY = "min-h-0 flex-1 overflow-auto px-[18px] pt-1 pb-3.5 font-mono text-xs leading-6";

/** Keeps the newest line in view until the user scrolls up. */
function useStickToBottom(content: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const onScroll = useCallback(() => {
    const el = ref.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  }, []);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [content]);
  return { ref, onScroll, stick };
}

const eventTime = (at: string) =>
  new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function eventClass(event: RecentServiceEvent): string | undefined {
  if (event.level === "error" || event.level === "warn") return LEVEL_CLASS[event.level];
  return /is running$|started/.test(event.message) ? "text-[#7de6be]" : undefined;
}

function EventsView({ active }: { active: boolean }) {
  const events = useLocalDevStore((s) => s.recentEvents);
  const run = useLocalDevStore((s) => s.run);
  const services = useLocalDevStore((s) => s.services);
  const failedId = useLocalDevStore((s) => Object.keys(s.startErrors)[0]);
  const tail = useLocalDevStore((s) => (s.logTail?.service_id === failedId ? s.logTail : null));
  const fetchLogs = useLocalDevStore((s) => s.fetchLogs);

  // The log answers only after a run, so ask once it is over.
  const running = run !== null;
  useEffect(() => {
    if (active && failedId && !running) void fetchLogs(failedId);
  }, [active, failedId, running, fetchLogs]);

  const nameOf = (id: string) => {
    const service = services.find((s) => s.id === id);
    return service ? serviceName(service) : id;
  };
  const oldestFirst = useMemo(() => [...events].reverse(), [events]);
  const lastLines = failedId ? (tail?.lines.slice(-4) ?? []) : [];
  const { ref, onScroll } = useStickToBottom(`${events[0]?.id}:${run?.current}:${lastLines.length}`);

  return (
    <div ref={ref} onScroll={onScroll} className={BODY} role="log">
      {oldestFirst.map((event) => (
        <div key={event.id} className="flex gap-4">
          <span className="shrink-0 text-[#8fa3d1] tabular-nums">{eventTime(event.at)}</span>
          <span className={cn("min-w-0 break-words", eventClass(event))}>{event.message}</span>
        </div>
      ))}
      {run?.current && (
        <div className="flex items-center gap-2 text-[#a9cbff]">
          <Spinner className="size-3" />
          {nameOf(run.current)} is{" "}
          {run.action === "stop" ? "stopping" : run.action === "start" ? "starting" : "restarting"}
        </div>
      )}
      {failedId && !running && lastLines.length > 0 && (
        <div className="mt-1">
          <p className="text-[#8fa3d1]">Last lines of the {nameOf(failedId)} log</p>
          {lastLines.map((line, i) => (
            <LogLine key={i} text={line} level={lineLevel(line)} />
          ))}
        </div>
      )}
      {events.length === 0 && !run && (
        <p className="text-[#8fa3d1]">Nothing has started or stopped since you opened Badami.</p>
      )}
    </div>
  );
}

function FollowButton() {
  const follow = useLocalDevStore((s) => s.logFollow);
  const setFollow = useLocalDevStore((s) => s.setLogFollow);
  return (
    <Tip label={follow ? "New lines appear as they are written" : "Paused. Turn on to continue from where it stopped"}>
      <Button
        size="sm"
        variant={follow ? "secondary" : "ghost"}
        aria-pressed={follow}
        onClick={() => setFollow(!follow)}
      >
        {follow ? <Pause /> : <Play />}
        Follow
      </Button>
    </Tip>
  );
}

function TailView({ active }: { active: boolean }) {
  const selected = useLocalDevStore((s) => s.selectedServiceId);
  const logTail = useLocalDevStore((s) => s.logTail);
  const loading = useLocalDevStore((s) => s.logLoading);
  const follow = useLocalDevStore((s) => s.logFollow);
  const services = useLocalDevStore((s) => s.services);
  const loadError = useLocalDevStore((s) => s.loadErrors.logs);
  const fetchLogs = useLocalDevStore((s) => s.fetchLogs);
  const setSelectedServiceId = useLocalDevStore((s) => s.setSelectedServiceId);

  const [errorsOnly, setErrorsOnly] = useState(false);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  /** Lines streamed after the backlog `tail`. Ignored once a newer backlog is in. */
  const [stream, setStream] = useState<{
    tail: LogTailResult;
    replaced: boolean;
    lines: string[];
  } | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const tail = logTail?.service_id === selected ? logTail : null;

  // Fetch the backlog on open and when the source changes. The lines already on
  // screen stay until the fresh ones replace them.
  useEffect(() => {
    if (active && selected) void fetchLogs(selected);
  }, [selected, active, fetchLogs]);

  // Live log stream. It continues at the byte where the backlog ends, so no
  // line is lost or shown twice, and restarts whenever a new backlog arrives.
  const streaming = active && follow;
  useEffect(() => {
    if (!streaming || !tail) return;
    const subscriptionId = uuidv4();
    let cancelled = false;
    let unlisten: UnlistenFn | null = null;
    let subscribed = false;
    setStream(null);
    setStreamError(null);

    const start = async () => {
      try {
        const stop = await listen<LogStreamFrame>(`ld://log/${subscriptionId}`, ({ payload }) => {
          if (cancelled) return;
          setStreamError(payload.error ?? null);
          const incoming = payload.lines ?? [];
          if (incoming.length === 0 && !payload.reset) return;
          setStream((prev) => ({
            tail,
            // The file was truncated or rotated: what was shown is gone from it.
            replaced: payload.reset || !!prev?.replaced,
            lines: (payload.reset ? incoming : (prev?.lines ?? []).concat(incoming)).slice(
              -MAX_LIVE_LINES,
            ),
          }));
        });
        if (cancelled) {
          stop();
          return;
        }
        unlisten = stop;
        await invoke("ld_log_subscribe", {
          serviceId: tail.service_id,
          subscriptionId,
          fromOffset: tail.end_offset,
        });
        subscribed = true;
        if (cancelled) void invoke("ld_log_unsubscribe", { subscriptionId });
      } catch (err) {
        if (!cancelled) setStreamError(errorText(err));
      }
    };
    void start();

    return () => {
      cancelled = true;
      unlisten?.();
      if (subscribed) void invoke("ld_log_unsubscribe", { subscriptionId });
    };
  }, [streaming, tail]);

  const lines = useMemo(() => {
    if (!tail) return [];
    if (stream?.tail !== tail) return tail.lines;
    // Hard cap: trim from the head so the newest lines stay visible.
    return (stream.replaced ? stream.lines : tail.lines.concat(stream.lines)).slice(
      -MAX_LIVE_LINES,
    );
  }, [tail, stream]);

  const visibleLines = useMemo(() => {
    const q = query.trim().toLowerCase();
    return lines
      .map((text, i) => ({ text, i, level: lineLevel(text) }))
      .filter((l) => (errorsOnly ? l.level !== null : true))
      .filter((l) => (q ? l.text.toLowerCase().includes(q) : true));
  }, [lines, errorsOnly, query]);

  const errorCount = useMemo(
    () => lines.reduce((n, l) => (lineLevel(l) === "error" ? n + 1 : n), 0),
    [lines],
  );
  const { ref, onScroll, stick } = useStickToBottom(visibleLines);

  /** Services worth offering as a source, most useful first. */
  const sources = useMemo(() => {
    const rank = (id: string) => {
      if (id === "nginx") return 0;
      if (id.startsWith("php-fpm-")) return 1;
      if (id === "mariadb" || id === "mysql") return 2;
      return id === "redis" ? 3 : 4;
    };
    return [...services].sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id));
  }, [services]);
  const source = services.find((s) => s.id === selected);
  const label = source ? serviceName(source) : selected;

  const closeSearch = () => {
    setQuery("");
    setSearchOpen(false);
  };

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-[18px] pb-2">
        <Select
          value={selected ?? undefined}
          onValueChange={(id) => {
            stick.current = true;
            setSelectedServiceId(id);
          }}
        >
          <SelectTrigger size="sm" aria-label="Service" className="w-[170px] text-[13px]">
            <SelectValue placeholder="Choose a service" />
          </SelectTrigger>
          <SelectContent console>
            {sources.map((s) => (
              <SelectItem
                key={s.id}
                value={s.id}
                icon={serviceIcon(s)}
                aside={isServiceRunning(s.status) ? undefined : serviceStatusShort(s.status)}
              >
                {serviceName(s)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <AnimatePresence initial={false} mode="wait">
          {searchOpen ? (
            <motion.div
              key="field"
              initial={{ width: 32, opacity: 0 }}
              animate={{ width: 196, opacity: 1 }}
              exit={{ width: 32, opacity: 0, transition: { duration: 0.12 } }}
              transition={{ duration: 0.2, ease: EASE_OUT }}
              className="relative overflow-hidden"
            >
              <Search aria-hidden className="absolute top-2 left-2.5 size-4 text-[#8fa3d1]" />
              <Input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Escape") return;
                  e.stopPropagation();
                  closeSearch();
                }}
                placeholder="Find in the log"
                aria-label="Filter lines"
                className="h-8 w-full rounded-full px-8 text-[13px] text-foreground md:text-[13px]"
              />
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Close search"
                className="absolute top-1 right-1"
                onClick={closeSearch}
              >
                <X />
              </Button>
            </motion.div>
          ) : (
            <motion.div key="button" exit={{ opacity: 0, transition: { duration: 0 } }}>
              <Tip label="Find in the log">
                <Button size="icon-sm" variant="ghost" aria-label="Search log" onClick={() => setSearchOpen(true)}>
                  <Search />
                </Button>
              </Tip>
            </motion.div>
          )}
        </AnimatePresence>
        <div className="ml-auto flex items-center gap-1">
          {errorCount > 0 && (
            <span className={cn("mr-1 text-xs tabular-nums", LEVEL_CLASS.error)}>
              {errorCount} error{errorCount === 1 ? "" : "s"}
            </span>
          )}
          <Tip label="Show only errors and warnings">
            <Button
              size="sm"
              variant={errorsOnly ? "secondary" : "ghost"}
              aria-pressed={errorsOnly}
              onClick={() => setErrorsOnly((v) => !v)}
            >
              <Filter />
              Errors
            </Button>
          </Tip>
          <FollowButton />
          <Tip label="Reload the log">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={loading ? "Reloading the log" : "Reload the log"}
              disabled={loading || !selected}
              onClick={() => {
                stick.current = true;
                if (selected) void fetchLogs(selected);
              }}
            >
              <RefreshIcon busy={loading} />
            </Button>
          </Tip>
        </div>
      </div>
      {tail && (
        <p className="shrink-0 truncate px-[18px] pb-1 font-mono text-[11px] text-[#8fa3d1]" title={tail.path}>
          {tail.path}
          {tail.truncated && ", only the end of the file"}
        </p>
      )}
      <NoticeSlot className="px-3 pb-2">
        {selected && tail && (loadError || streamError) && (
          <LoadErrorNote
            stale
            title={loadError ? "Couldn't reload this log" : "Live updates stopped"}
            error={loadError ?? streamError ?? ""}
            onRetry={() => void fetchLogs(selected)}
          />
        )}
      </NoticeSlot>
      {!selected ? (
        <p className={cn(BODY, "text-[#8fa3d1]")}>Choose a service to see its log.</p>
      ) : loadError && !tail ? (
        <div className="px-3">
          <LoadErrorNote
            title={`Couldn't load the ${label} log`}
            error={loadError}
            onRetry={() => void fetchLogs(selected)}
          />
        </div>
      ) : (
        <div ref={ref} onScroll={onScroll} className={cn(BODY, "leading-5")}>
          {!tail ? (
            <p className="flex items-center gap-2 text-[#8fa3d1]">
              <Spinner className="size-3.5" />
              Loading the {label} log
            </p>
          ) : visibleLines.length === 0 ? (
            <p className="text-[#8fa3d1]">
              {lines.length === 0
                ? "This log is empty."
                : `None of the last ${lines.length} lines match.`}
            </p>
          ) : (
            visibleLines.map((line) => (
              <LogLine key={line.i} text={line.text} level={line.level} query={query.trim()} />
            ))
          )}
        </div>
      )}
    </>
  );
}

function ProblemsView({ active }: { active: boolean }) {
  const report = useLocalDevStore((s) => s.problemsReport);
  const loading = useLocalDevStore((s) => s.problemsLoading);
  const follow = useLocalDevStore((s) => s.logFollow);
  const error = useLocalDevStore((s) => s.loadErrors.problems);
  const fetchProblems = useLocalDevStore((s) => s.fetchProblems);
  const revealServiceLog = useLocalDevStore((s) => s.revealServiceLog);

  // Problems view has no event stream, so poll it on an interval while
  // following. Cheap: the backend caps the scan window per service.
  useEffect(() => {
    if (!active) return;
    void fetchProblems();
    if (!follow) return;
    const timer = window.setInterval(() => void fetchProblems(), PROBLEMS_POLL_MS);
    return () => window.clearInterval(timer);
  }, [active, follow, fetchProblems]);

  const services = useLocalDevStore((s) => s.services);
  /** The poll stays quiet, only a press turns the icon. */
  const [asked, setAsked] = useState(false);
  const scan = async () => {
    setAsked(true);
    await fetchProblems();
    setAsked(false);
  };
  const nameOf = (id: string, label: string) => {
    const service = services.find((s) => s.id === id);
    return service ? serviceName(service) : label;
  };
  const withProblems = report?.services.filter((svc) => svc.errors + svc.warnings > 0) ?? [];
  const clean = report?.services.filter((svc) => svc.errors + svc.warnings === 0) ?? [];
  const cleanNames = clean.map((svc) => nameOf(svc.service_id, svc.label)).join(", ");

  const counts = (errors: number, warnings: number) =>
    [
      errors > 0 && `${errors} error${errors === 1 ? "" : "s"}`,
      warnings > 0 && `${warnings} warning${warnings === 1 ? "" : "s"}`,
    ]
      .filter(Boolean)
      .join(", ");

  return (
    <>
      <div className="flex shrink-0 items-center gap-1 px-[18px] pb-2">
        <span className="flex-1 text-xs text-[#8fa3d1]">
          {report ? counts(report.total_errors, report.total_warnings) : ""}
        </span>
        <FollowButton />
        <Tip label="Scan the logs again">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={asked ? "Scanning the logs" : "Scan the logs again"}
            disabled={loading}
            onClick={() => void scan()}
          >
            <RefreshIcon busy={asked} />
          </Button>
        </Tip>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-auto px-[18px] pb-3.5">
        {report && error && (
          <LoadErrorNote
            stale
            title="The last scan failed. These results are older."
            error={error}
            onRetry={() => void fetchProblems()}
          />
        )}
        {/* The last note sums up the scan; the ones before it name logs that
            could not be read. */}
        {report && report.notes.length > 1 && (
          <p className="rounded-xl bg-warning-soft px-3 py-2 text-xs break-words text-warning-ink">
            Some logs couldn&apos;t be read: {report.notes.slice(0, -1).join(", ")}
          </p>
        )}
        {!report ? (
          error ? (
            <LoadErrorNote title="Couldn't scan the logs" error={error} onRetry={() => void fetchProblems()} />
          ) : (
            <p role="status" className="flex items-center gap-2 font-mono text-xs text-[#8fa3d1]">
              <Spinner className="size-3.5" />
              Scanning the logs
            </p>
          )
        ) : withProblems.length === 0 ? (
          <p className="flex items-center gap-2 font-mono text-xs text-[#7de6be]">
            <CircleCheck className="size-3.5 shrink-0" />
            {report.notes.length > 1 ? "No problems in the logs that could be read" : "No problems found"}
          </p>
        ) : (
          <>
            {withProblems.map((svc) => (
              <section key={svc.service_id}>
                <div className="flex items-center gap-2 text-[13px]">
                  <h3 className="font-semibold">{nameOf(svc.service_id, svc.label)}</h3>
                  <span className="flex-1 text-xs text-[#8fa3d1]">
                    {counts(svc.errors, svc.warnings)} in {svc.scanned} lines
                  </span>
                  <Button size="xs" variant="ghost" onClick={() => revealServiceLog(svc.service_id)}>
                    Open log
                  </Button>
                </div>
                <div className="font-mono text-xs leading-5">
                  {svc.problems.map((p, i) => (
                    <LogLine key={i} text={p.text} level={p.level} />
                  ))}
                </div>
              </section>
            ))}
            {cleanNames && (
              <p className="flex items-center gap-2 text-xs text-[#8fa3d1]">
                <CircleCheck className="size-3.5 shrink-0 text-[#7de6be]" />
                Nothing wrong in {cleanNames}
              </p>
            )}
          </>
        )}
      </div>
    </>
  );
}

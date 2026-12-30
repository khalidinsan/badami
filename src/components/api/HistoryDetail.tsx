import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Copy, RotateCcw, SquareArrowOutUpRight } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import { getHistoryEntry, HISTORY_BODY_LIMIT } from "@/db/queries/api";
import { requestOfEntry, restoreFromHistory } from "@/hooks/useApiHistory";
import { isFormBody, parseBodyType, parseRows } from "@/lib/apiRequest";
import { generateCurl } from "@/lib/curlExporter";
import { formatDateTime } from "@/lib/dateUtils";
import { toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { findRequest, useApiStore } from "@/stores/apiStore";
import type { KeyValueEntry, SendRequestResponse } from "@/types/api";
import type { ApiHistoryRow } from "@/types/db";
import { MethodBadge } from "./badges";
import { ResponseDetails, type ResponseTab } from "./tabs/ResponseDetails";
import { RequestFailure } from "./tabs/ResponseStates";

/** `Set-Cookie: name=value; Domain=...` as the Cookies tab shows it */
function parseCookie(header: string) {
  const [pair, ...attributes] = header.split(";").map((part) => part.trim());
  const [name, ...value] = pair.split("=");
  const domain = attributes.find((a) => a.toLowerCase().startsWith("domain="));
  return { name, value: value.join("="), domain: domain?.slice("domain=".length) ?? "" };
}

function responseOfEntry(entry: ApiHistoryRow): SendRequestResponse {
  const headers = parseRows(entry.response_headers);
  const body = entry.response_body ?? "";
  const size = entry.response_size ?? 0;
  return {
    status: entry.status_code ?? 0,
    status_text: "",
    headers,
    body,
    body_size: size,
    truncated:
      body.length >= HISTORY_BODY_LIMIT && new TextEncoder().encode(body).length < size,
    is_binary: entry.response_body === null && size > 0,
    elapsed_ms: entry.elapsed_ms ?? 0,
    cookies: headers.filter((h) => h.key === "set-cookie").map((h) => parseCookie(h.value)),
  };
}

interface HistoryDetailProps {
  entryId: string;
  onBack: () => void;
}

/** What was sent and what came back. Only looking at it changes nothing. */
export function HistoryDetail({ entryId, onBack }: HistoryDetailProps) {
  const [entry, setEntry] = useState<ApiHistoryRow | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [tab, setTab] = useState<ResponseTab>("body");
  const [restoring, setRestoring] = useState(false);
  const original = useApiStore((s) => findRequest(s.requests, entry?.request_id ?? null));
  const selectRequest = useApiStore((s) => s.selectRequest);

  const load = useCallback(async () => {
    setError(null);
    try {
      const row = await getHistoryEntry(entryId);
      if (!row) throw new Error("This entry was deleted.");
      setEntry(row);
    } catch (err) {
      setError(err);
    }
  }, [entryId]);
  useEffect(() => {
    void load();
  }, [load]);

  const response = useMemo(() => entry && responseOfEntry(entry), [entry]);

  const handleRestore = async () => {
    if (!entry) return;
    setRestoring(true);
    try {
      const hasAuth = await restoreFromHistory(entry);
      toast.success("Restored as a new request", {
        description: hasAuth
          ? undefined
          : "History doesn't keep auth settings. Enter them again in the Auth tab.",
      });
    } catch (err) {
      toastError("Couldn't restore the request", err);
      setRestoring(false);
    }
  };

  const handleCopyCurl = async () => {
    if (!entry) return;
    try {
      await navigator.clipboard.writeText(generateCurl(requestOfEntry(entry)));
      toast.success("cURL copied to clipboard", {
        description:
          (entry.auth_type ?? "none") === "none"
            ? undefined
            : "Without auth, because history doesn't keep auth settings.",
      });
    } catch (err) {
      toastError("Couldn't copy the cURL command", err);
    }
  };

  return (
    <div className="flex h-full flex-col gap-4">
      <section
        aria-label="Sent request"
        className="surface-card flex max-h-[45%] shrink-0 flex-col overflow-hidden"
      >
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-3 pt-3 pb-2">
          <Button variant="ghost" size="sm" onClick={onBack} autoFocus>
            <ArrowLeft />
            History
          </Button>
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <Button
              variant="ghost"
              size="sm"
              title="Copy as cURL"
              disabled={!entry}
              onClick={handleCopyCurl}
            >
              <Copy />
              cURL
            </Button>
            {original && (
              <Button variant="secondary" size="sm" onClick={() => selectRequest(original.id)}>
                <SquareArrowOutUpRight />
                Open request
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              disabled={!entry}
              loading={restoring}
              onClick={handleRestore}
            >
              <RotateCcw />
              {restoring ? "Restoring" : "Restore as new request"}
            </Button>
          </div>
        </div>
        {error ? (
          <ErrorState
            title="Couldn't open the history entry"
            error={error}
            onRetry={() => void load()}
          />
        ) : !entry ? (
          <LoadingState compact label="Loading entry" />
        ) : (
          <SentRequest entry={entry} />
        )}
      </section>

      {!error && entry && response && (
        <div className="min-h-0 flex-1">
          {entry.status_code ? (
            <ResponseDetails
              response={response}
              activeTab={tab}
              onTabChange={setTab}
              partialNote={
                response.is_binary
                  ? "History doesn't keep binary responses."
                  : "History only keeps the start of large responses."
              }
            />
          ) : (
            <RequestFailure message={entry.response_body || "Unknown error"} />
          )}
        </div>
      )}
    </div>
  );
}

function SentRequest({ entry }: { entry: ApiHistoryRow }) {
  const bodyType = parseBodyType(requestOfEntry(entry).body_type);
  const isForm = isFormBody(bodyType);
  return (
    <div className="min-h-0 space-y-3 overflow-auto px-5 pt-1 pb-4">
      <div className="flex items-start gap-2.5">
        <MethodBadge method={entry.method} />
        <span className="min-w-0 flex-1 font-mono text-[13px] leading-6 break-all select-text">
          {entry.url}
        </span>
        <span className="shrink-0 text-xs leading-6 text-muted-foreground">
          {formatDateTime(entry.sent_at)}
        </span>
      </div>
      <Rows title="Params" rows={parseRows(entry.params)} />
      <Rows title="Headers" rows={parseRows(entry.request_headers)} />
      {isForm && <Rows title="Form fields" rows={parseRows(entry.request_body)} />}
      {!isForm && entry.request_body && (
        <Section title="Body">
          <pre className="font-mono text-xs break-all whitespace-pre-wrap text-ink-2 select-text">
            {entry.request_body}
          </pre>
        </Section>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl bg-well px-3 py-2">
      <p className="mb-1 text-[11px] font-semibold text-muted-foreground">{title}</p>
      {children}
    </div>
  );
}

function Rows({ title, rows }: { title: string; rows: KeyValueEntry[] }) {
  const named = rows.filter((row) => row.key);
  if (named.length === 0) return null;
  return (
    <Section title={title}>
      {named.map((row, i) => (
        <p
          key={i}
          className={cn(
            "font-mono text-xs leading-5 break-all select-text",
            !row.enabled && "text-muted-foreground",
          )}
        >
          <span className={cn(row.enabled && "text-blue-ink")}>{row.key}</span>: {row.value}
          {!row.enabled && " (not sent)"}
        </p>
      ))}
    </Section>
  );
}

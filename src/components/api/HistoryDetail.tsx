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
import { getStatusColor, type KeyValueEntry, type SendRequestResponse } from "@/types/api";
import type { ApiHistoryRow } from "@/types/db";
import { ResponseDetails, type ResponseTab } from "./tabs/ResponseDetails";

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
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-1 border-b border-white/10 px-3 py-2">
        <Button
          variant="ghost"
          size="sm"
          className="h-6 gap-1 text-[11px]"
          onClick={onBack}
          autoFocus
        >
          <ArrowLeft className="h-3 w-3" />
          History
        </Button>
        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="h-6 gap-1 text-[11px] text-muted-foreground"
            disabled={!entry}
            onClick={handleCopyCurl}
          >
            <Copy className="h-3 w-3" />
            cURL
          </Button>
          {original && (
            <Button
              variant="outline"
              size="sm"
              className="h-6 gap-1 text-[11px]"
              onClick={() => selectRequest(original.id)}
            >
              <SquareArrowOutUpRight className="h-3 w-3" />
              Open request
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            className="h-6 gap-1 text-[11px]"
            disabled={!entry || restoring}
            onClick={handleRestore}
          >
            <RotateCcw className="h-3 w-3" />
            Restore as new request
          </Button>
        </div>
      </div>

      {error ? (
        <ErrorState
          title="Couldn't open the history entry"
          error={error}
          onRetry={() => void load()}
        />
      ) : !entry || !response ? (
        <LoadingState label="Loading entry..." />
      ) : (
        <>
          <SentRequest entry={entry} />
          <div className="min-h-0 flex-1 border-t border-white/10">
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
              <ErrorState title="Request failed" error={entry.response_body || "Unknown error"} />
            )}
          </div>
        </>
      )}
    </div>
  );
}

export function StatusBadge({ status }: { status: number | null }) {
  return (
    <span
      className="shrink-0 rounded px-1 py-0.5 text-[10px] font-bold text-white"
      style={{ backgroundColor: status ? getStatusColor(status) : "#6b7280" }}
    >
      {status || "ERR"}
    </span>
  );
}

function SentRequest({ entry }: { entry: ApiHistoryRow }) {
  const bodyType = parseBodyType(requestOfEntry(entry).body_type);
  const isForm = isFormBody(bodyType);
  return (
    <div className="max-h-[40%] shrink-0 space-y-3 overflow-auto p-3 text-xs">
      <div className="flex items-start gap-2">
        <StatusBadge status={entry.status_code} />
        <span className="font-bold">{entry.method}</span>
        <span className="min-w-0 flex-1 select-text break-all font-mono">{entry.url}</span>
        <span className="shrink-0 text-[10px] text-muted-foreground">
          {formatDateTime(entry.sent_at)}
        </span>
      </div>
      <Rows title="Params" rows={parseRows(entry.params)} />
      <Rows title="Headers" rows={parseRows(entry.request_headers)} />
      {isForm && <Rows title="Form fields" rows={parseRows(entry.request_body)} />}
      {!isForm && entry.request_body && (
        <Section title="Body">
          <pre className="select-text whitespace-pre-wrap break-all font-mono text-[11px] text-foreground/80">
            {entry.request_body}
          </pre>
        </Section>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="mb-1 text-[11px] font-medium text-muted-foreground">{title}</p>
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
          className={cn("select-text break-all font-mono text-[11px]", !row.enabled && "opacity-50")}
        >
          <span className="text-[#007AFF]">{row.key}</span>: {row.value}
          {!row.enabled && " (not sent)"}
        </p>
      ))}
    </Section>
  );
}

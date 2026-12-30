import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertCircle, Check, Copy, Settings2, ShieldOff, Timer, Variable } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { getCollectionVariables, getEnvVariablesByEnvironment } from "@/db/queries/api";
import { MAX_TIMEOUT, parseAuth, parseBodyType, parseRows } from "@/lib/apiRequest";
import { cancelRequest, sendRequest } from "@/lib/apiSend";
import { useAutosave } from "@/lib/autosave";
import { generateCurl } from "@/lib/curlExporter";
import { useShowing } from "@/lib/currentView";
import { errorText, toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { requestSaveKey, sendOptionsOf, useApiStore, type RunProblem } from "@/stores/apiStore";
import type { HttpMethod, KeyValueEntry } from "@/types/api";
import type { ApiEnvironmentRow, ApiRequestRow } from "@/types/db";
import { CollectionVariablesEditor } from "./CollectionVariablesEditor";
import { EnvironmentEditor } from "./EnvironmentEditor";
import { EnvironmentSelector } from "./EnvironmentSelector";
import { AuthTab } from "./tabs/AuthTab";
import { BodyTab } from "./tabs/BodyTab";
import { HeadersTab } from "./tabs/HeadersTab";
import { ParamsTab } from "./tabs/ParamsTab";
import { ResponsePanel } from "./tabs/ResponsePanel";
import { UrlBar, type VariableInfo } from "./UrlBar";

const NO_ENVIRONMENTS: ApiEnvironmentRow[] = [];

/** Variables a request can use, for the highlights in the URL. */
function useVariableInfo(collectionId: string, environmentId: string | null) {
  const version = useApiStore((s) => s.variablesVersion);
  const [variables, setVariables] = useState<Map<string, VariableInfo> | null>(null);

  useEffect(() => {
    let stale = false;
    Promise.all([
      environmentId ? getEnvVariablesByEnvironment(environmentId) : [],
      getCollectionVariables(collectionId),
    ])
      .then(([environmentRows, collectionRows]) => {
        if (stale) return;
        const next = new Map<string, VariableInfo>();
        for (const [source, rows] of [
          ["environment", environmentRows],
          ["collection", collectionRows],
        ] as const) {
          for (const v of rows) {
            if (!v.enabled || !v.var_key || next.has(v.var_key)) continue;
            const label = v.credential_field
              ? "Linked credential"
              : v.is_secret
                ? "Secret value"
                : v.plain_value || "Empty";
            next.set(v.var_key, { source, label });
          }
        }
        setVariables(next);
      })
      .catch((err) => {
        // Only the highlights depend on it. Sending reads them again.
        console.error("Couldn't load variables", err);
        if (!stale) setVariables(null);
      });
    return () => {
      stale = true;
    };
  }, [collectionId, environmentId, version]);

  return variables;
}

/** Show it with `key={row.id}`: dialogs and tabs belong to one request. */
export function RequestBuilder({ row }: { row: ApiRequestRow }) {
  const draft = useApiStore((s) => s.drafts[row.id]);
  const request = useMemo(() => ({ ...row, ...draft }), [row, draft]);
  const { id, collection_id: collectionId } = request;
  useShowing({ kind: "api_request", id, title: request.name });

  const editRequest = useApiStore((s) => s.editRequest);
  const setBodyType = useApiStore((s) => s.setBodyType);
  const setAuthType = useApiStore((s) => s.setAuthType);
  const setActiveEnvironment = useApiStore((s) => s.setActiveEnvironment);
  const activeTab = useApiStore((s) => s.activeTab);
  const setActiveTab = useApiStore((s) => s.setActiveTab);
  const sending = useApiStore((s) => s.runs[id]?.sending ?? false);
  const environments = useApiStore((s) => s.environments[collectionId] ?? NO_ENVIRONMENTS);
  const activeId = environments.find((e) => e.is_active === 1)?.id ?? null;
  const variables = useVariableInfo(collectionId, activeId);

  const [envEditorOpen, setEnvEditorOpen] = useState(false);
  const [colVarsOpen, setColVarsOpen] = useState(false);

  const headers = useMemo(() => parseRows(request.headers), [request.headers]);
  const params = useMemo(() => parseRows(request.params), [request.params]);
  const bodyType = parseBodyType(request.body_type);
  const authConfig = useMemo(
    () => parseAuth(request),
    [request.auth_type, request.auth_config], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const hasEnvironments = environments.length > 0;
  const handleFix = useCallback(
    (fix: NonNullable<RunProblem["fix"]>) => {
      if (fix === "auth") setActiveTab("auth");
      else if (hasEnvironments) setEnvEditorOpen(true);
      else setColVarsOpen(true);
    },
    [setActiveTab, hasEnvironments],
  );

  const handleSelectEnvironment = async (environmentId: string | null) => {
    try {
      await setActiveEnvironment(collectionId, environmentId);
    } catch (err) {
      toastError("Couldn't switch the environment", err);
    }
  };

  const handleCopyCurl = async () => {
    try {
      const options = sendOptionsOf(useApiStore.getState(), id);
      await navigator.clipboard.writeText(generateCurl(request, options.disableSslVerify));
      toast.success("cURL copied to clipboard");
    } catch (err) {
      toastError("Couldn't copy the cURL command", err);
    }
  };

  const used = (rows: KeyValueEntry[]) => rows.filter((r) => r.enabled && r.key).length;
  const requestTabs = [
    { id: "params" as const, label: "Params", badge: used(params) || null },
    { id: "headers" as const, label: "Headers", badge: used(headers) || null },
    {
      id: "body" as const,
      label: "Body",
      badge: { none: null, json: "JSON", raw: "Raw", form_data: "Form", urlencoded: "URL encoded" }[
        bodyType
      ],
    },
    {
      id: "auth" as const,
      label: "Auth",
      badge: authConfig
        ? { bearer: "Bearer", basic: "Basic", api_key: "API key", oauth2: "OAuth 2.0" }[
            authConfig.type
          ]
        : null,
    },
  ];

  return (
    <div className="flex h-full flex-col">
      {/* Top section: URL bar + environment */}
      <div className="shrink-0 space-y-2 border-b border-white/10 p-3">
        <UrlBar
          method={request.method as HttpMethod}
          url={request.url}
          sending={sending}
          variables={variables}
          onMethodChange={(method) => editRequest(id, { method })}
          onUrlChange={(url) => editRequest(id, { url })}
          onSend={() => void sendRequest(id)}
          onCancel={() => cancelRequest(id)}
        />
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-muted-foreground">Environment:</span>
          <EnvironmentSelector
            environments={environments}
            activeId={activeId}
            onSelect={handleSelectEnvironment}
          />
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            title="Manage environments"
            aria-label="Manage environments"
            onClick={() => setEnvEditorOpen(true)}
          >
            <Settings2 className="h-3.5 w-3.5 text-muted-foreground" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            title="Collection variables"
            aria-label="Collection variables"
            onClick={() => setColVarsOpen(true)}
          >
            <Variable className="h-3.5 w-3.5 text-muted-foreground" />
          </Button>
          <SendOptionControls requestId={id} />

          <div className="ml-auto flex items-center gap-1">
            <SaveStatus requestId={id} />
            <Button
              variant="ghost"
              size="sm"
              className="h-6 gap-1 text-[10px] text-muted-foreground"
              title="Copy as cURL"
              onClick={handleCopyCurl}
            >
              <Copy className="h-3 w-3" />
              cURL
            </Button>
          </div>
        </div>
      </div>

      {/* Request tabs */}
      <div className="flex shrink-0 items-center gap-1 border-b border-white/10 px-3">
        {requestTabs.map((tab) => (
          <button
            type="button"
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            aria-pressed={activeTab === tab.id}
            className={cn(
              "relative flex items-center gap-1 px-3 py-2 text-xs font-medium transition-colors",
              activeTab === tab.id
                ? "text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {tab.label}
            {tab.badge && (
              <span className="rounded-full bg-[#007AFF]/15 px-1.5 text-[10px] text-[#007AFF]">
                {tab.badge}
              </span>
            )}
            {activeTab === tab.id && (
              <span className="absolute bottom-0 left-0 right-0 h-0.5 rounded-t bg-[#007AFF]" />
            )}
          </button>
        ))}
      </div>

      {/* Tab content */}
      <div className="min-h-0 shrink-0 overflow-auto" style={{ maxHeight: "40%" }}>
        {activeTab === "params" && (
          <ParamsTab
            params={params}
            onChange={(rows) => editRequest(id, { params: JSON.stringify(rows) })}
          />
        )}
        {activeTab === "headers" && (
          <HeadersTab
            headers={headers}
            onChange={(rows) => editRequest(id, { headers: JSON.stringify(rows) })}
          />
        )}
        {activeTab === "body" && (
          <BodyTab
            bodyType={bodyType}
            bodyContent={request.body_content ?? ""}
            onTypeChange={(type) => setBodyType(id, type)}
            onContentChange={(content) => editRequest(id, { body_content: content || null })}
          />
        )}
        {activeTab === "auth" && (
          <AuthTab
            request={request}
            config={authConfig}
            onTypeChange={(type) => setAuthType(id, type)}
            onConfigChange={(config) => editRequest(id, { auth_config: JSON.stringify(config) })}
          />
        )}
      </div>

      {/* Response section */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden border-t border-white/10">
        <ResponsePanel requestId={id} onFix={handleFix} />
      </div>

      <EnvironmentEditor
        open={envEditorOpen}
        onClose={() => setEnvEditorOpen(false)}
        collectionId={collectionId}
      />
      <CollectionVariablesEditor
        open={colVarsOpen}
        onClose={() => setColVarsOpen(false)}
        collectionId={collectionId}
      />
    </div>
  );
}

// The store schedules the saves, because edits outlive this screen.
const savedByStore = async () => {};

function SaveStatus({ requestId }: { requestId: string }) {
  const { status, error, retry } = useAutosave(requestSaveKey(requestId), savedByStore);
  if (status === "error") {
    return (
      <Button
        variant="ghost"
        size="sm"
        className="h-6 gap-1 text-[10px] text-destructive"
        title={errorText(error)}
        onClick={() => void retry()}
      >
        <AlertCircle className="h-3 w-3" />
        Not saved. Retry
      </Button>
    );
  }
  return (
    <span role="status" className="flex items-center gap-1 text-[10px] text-muted-foreground/70">
      {status === "saved" && (
        <>
          <Check className="h-3 w-3" />
          Saved
        </>
      )}
      {(status === "pending" || status === "saving") && "Saving..."}
    </span>
  );
}

function SendOptionControls({ requestId }: { requestId: string }) {
  const { disableSslVerify, timeoutSeconds } = useApiStore((s) => sendOptionsOf(s, requestId));
  const setSendOptions = useApiStore((s) => s.setSendOptions);
  /** What is typed, until it is a valid number of seconds */
  const [timeoutText, setTimeoutText] = useState<string | null>(null);

  const commitTimeout = () => {
    if (timeoutText === null) return;
    const seconds = parseInt(timeoutText, 10);
    if (seconds) {
      setSendOptions(requestId, {
        timeoutSeconds: Math.max(1, Math.min(MAX_TIMEOUT, seconds)),
      });
    }
    setTimeoutText(null);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setSendOptions(requestId, { disableSslVerify: !disableSslVerify })}
        title={disableSslVerify ? "Certificates are not checked" : "Certificates are checked"}
        aria-label="Skip certificate checks"
        aria-pressed={disableSslVerify}
        className={cn(
          "flex h-6 items-center gap-1 rounded px-1.5 text-[10px] font-medium transition-colors",
          disableSslVerify
            ? "bg-yellow-500/15 text-yellow-600"
            : "text-muted-foreground/50 hover:text-muted-foreground",
        )}
      >
        <ShieldOff className="h-3 w-3" />
        {disableSslVerify && "SSL off"}
      </button>

      <div className="flex items-center gap-1">
        <Timer className="h-3 w-3 text-muted-foreground/50" />
        <input
          type="number"
          min={1}
          max={MAX_TIMEOUT}
          value={timeoutText ?? timeoutSeconds}
          onChange={(e) => setTimeoutText(e.target.value)}
          onBlur={commitTimeout}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitTimeout();
          }}
          className="h-5 w-10 rounded border border-white/10 bg-white/5 px-1 text-center text-[10px] text-muted-foreground outline-none focus:border-[#007AFF]/40"
          title="Timeout (seconds)"
          aria-label="Timeout in seconds"
        />
        <span className="text-[10px] text-muted-foreground/40">s</span>
      </div>
    </>
  );
}

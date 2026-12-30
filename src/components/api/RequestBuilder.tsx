import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { Check, CircleAlert, Info, ShieldOff, SlidersHorizontal } from "lucide-react";
import { useTabActive } from "@/components/layout/TabActive";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { NumberField } from "@/components/ui/number-field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tip } from "@/components/ui/tooltip";
import { getCollectionVariables, getEnvVariablesByEnvironment } from "@/db/queries/api";
import { MAX_TIMEOUT, parseAuth, parseBodyType, parseRows } from "@/lib/apiRequest";
import { cancelRequest, sendRequest } from "@/lib/apiSend";
import { useAutosave } from "@/lib/autosave";
import { generateCurl } from "@/lib/curlExporter";
import { useShowing } from "@/lib/currentView";
import { errorText } from "@/lib/errors";
import {
  markRequestShown,
  requestSaveKey,
  sendOptionsOf,
  useApiStore,
  type RunProblem,
} from "@/stores/apiStore";
import type { HttpMethod, KeyValueEntry } from "@/types/api";
import type { ApiRequestRow } from "@/types/db";
import type { VariableScope } from "./ApiWorkspace";
import { NO_ENVIRONMENTS } from "./EnvironmentMenu";
import { AuthTab } from "./tabs/AuthTab";
import { BodyTab } from "./tabs/BodyTab";
import { HeadersTab } from "./tabs/HeadersTab";
import { ParamsTab } from "./tabs/ParamsTab";
import { ResponsePanel } from "./tabs/ResponsePanel";
import { UrlBar, type VariableInfo } from "./UrlBar";

/** Variables a request can use, for the highlights in the URL. */
function useVariableInfo(
  collectionId: string,
  environmentId: string | null,
  environmentName: string | undefined,
) {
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
            const isHidden = !!v.credential_field || v.is_secret === 1;
            const owner = source === "collection" ? "the collection" : environmentName;
            next.set(v.var_key, {
              source,
              from: `${v.credential_field ? "linked credential, " : v.is_secret ? "secret, " : ""}from ${owner}`,
              value: isHidden ? "••••••" : v.plain_value || null,
            });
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
  }, [collectionId, environmentId, environmentName, version]);

  return variables;
}

interface RequestBuilderProps {
  row: ApiRequestRow;
  onEditVariables: (scope: VariableScope) => void;
}

/** Show it with `key={row.id}`: what is typed and shown belongs to one request. */
export function RequestBuilder({ row, onEditVariables }: RequestBuilderProps) {
  const draft = useApiStore((s) => s.drafts[row.id]);
  const request = useMemo(() => ({ ...row, ...draft }), [row, draft]);
  const { id, collection_id: collectionId } = request;
  useShowing({ kind: "api_request", id, title: request.name });
  const { isActive } = useTabActive();
  useEffect(() => (isActive ? markRequestShown(id) : undefined), [id, isActive]);

  const editRequest = useApiStore((s) => s.editRequest);
  const setBodyType = useApiStore((s) => s.setBodyType);
  const setAuthType = useApiStore((s) => s.setAuthType);
  const activeTab = useApiStore((s) => s.activeTab);
  const setActiveTab = useApiStore((s) => s.setActiveTab);
  const sending = useApiStore((s) => s.runs[id]?.sending ?? false);
  const environments = useApiStore((s) => s.environments[collectionId] ?? NO_ENVIRONMENTS);
  const environment = environments.find((e) => e.is_active === 1);
  const variables = useVariableInfo(collectionId, environment?.id ?? null, environment?.name);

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
      else onEditVariables(hasEnvironments ? "environment" : "collection");
    },
    [setActiveTab, hasEnvironments, onEditVariables],
  );

  const used = (rows: KeyValueEntry[]) => rows.filter((r) => r.enabled && r.key).length;
  const tab = (value: typeof activeTab, label: string, badge: string | number | null) => ({
    value,
    label: (
      <>
        {label}
        {!!badge && <span className="text-[11px] font-medium opacity-75">{badge}</span>}
      </>
    ),
  });
  const requestTabs = [
    tab("params", "Params", used(params)),
    tab("headers", "Headers", used(headers)),
    tab(
      "body",
      "Body",
      { none: null, json: "JSON", raw: "Raw", form_data: "Form", urlencoded: "URL encoded" }[
        bodyType
      ],
    ),
    tab(
      "auth",
      "Auth",
      authConfig &&
        { bearer: "Bearer", basic: "Basic", api_key: "API key", oauth2: "OAuth 2.0" }[
          authConfig.type
        ],
    ),
  ];

  return (
    // A short window scrolls as a whole, so the response keeps a usable height.
    <div className="@container flex h-full flex-col gap-4 [@media(max-height:620px)]:-mx-4 [@media(max-height:620px)]:-mb-6 [@media(max-height:620px)]:h-[calc(100%+24px)] [@media(max-height:620px)]:overflow-y-auto [@media(max-height:620px)]:px-4 [@media(max-height:620px)]:pb-6">
      <UrlBar
        method={request.method as HttpMethod}
        url={request.url}
        sending={sending}
        variables={variables}
        environmentName={environment?.name}
        onMethodChange={(method) => editRequest(id, { method })}
        onUrlChange={(url) => editRequest(id, { url })}
        onSend={() => void sendRequest(id)}
        onCancel={() => cancelRequest(id)}
      />

      <section
        aria-label="Request"
        className="surface-card flex max-h-[max(45%,220px)] min-h-0 shrink-0 flex-col overflow-hidden"
      >
        <div className="flex shrink-0 flex-wrap items-center gap-x-1 gap-y-2 px-4 pt-3.5 pb-2">
          <Segmented
            label="Parts of the request"
            value={activeTab}
            onChange={setActiveTab}
            options={requestTabs}
          />
          <div className="ml-auto flex flex-wrap items-center gap-1">
            <SaveStatus requestId={id} />
            <span className="hidden px-2 text-xs text-muted-foreground @2xl:inline">
              {environment ? `Variables from ${environment.name}` : "No environment"}
            </span>
            <CopyButton
              text={() => generateCurl(request, sendOptionsOf(useApiStore.getState(), id).disableSslVerify)}
              label="Copy as cURL"
            >
              cURL
            </CopyButton>
            <SendOptionsMenu requestId={id} />
          </div>
        </div>

        <div key={activeTab} className="motion-page min-h-0 overflow-auto px-4 pb-4">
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
      </section>

      <div className="min-h-0 flex-1 [@media(max-height:620px)]:min-h-[300px] [@media(max-height:620px)]:shrink-0">
        <ResponsePanel requestId={id} onFix={handleFix} />
      </div>
    </div>
  );
}

// The store schedules the saves, because edits outlive this screen.
const savedByStore = async () => {};

function SaveStatus({ requestId }: { requestId: string }) {
  const { status, error, retry } = useAutosave(requestSaveKey(requestId), savedByStore);
  if (status === "error") {
    return (
      <Tip label={errorText(error)} side="bottom">
        <Button variant="destructive" size="sm" onClick={() => void retry()}>
          <CircleAlert />
          Not saved. Try again
        </Button>
      </Tip>
    );
  }
  return (
    <span role="status" className="relative flex items-center gap-1 text-xs text-muted-foreground">
      {status === "saved" && (
        <>
          <Check className="motion-mark size-3.5 text-success-ink" />
          <span className="sr-only @lg:not-sr-only">Saved</span>
        </>
      )}
      {(status === "pending" || status === "saving") && (
        <>
          <Spinner className="size-3.5" />
          Saving
        </>
      )}
    </span>
  );
}

function SendOptionsMenu({ requestId }: { requestId: string }) {
  const { disableSslVerify, timeoutSeconds } = useApiStore((s) => sendOptionsOf(s, requestId));
  const setSendOptions = useApiStore((s) => s.setSendOptions);
  const id = useId();

  return (
    <>
      {disableSslVerify && (
        <Badge variant="warning">
          <ShieldOff />
          Certificates not checked
        </Badge>
      )}
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="sm" aria-label="Options">
            <SlidersHorizontal />
            <span className="hidden @lg:inline">Options</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <label htmlFor={`${id}-timeout`} className="text-[13px] font-medium">
              Time limit
              <span className="block text-xs font-normal text-muted-foreground">
                Stop waiting after this many seconds
              </span>
            </label>
            <NumberField
              id={`${id}-timeout`}
              aria-label="Time limit in seconds"
              value={timeoutSeconds}
              min={1}
              max={MAX_TIMEOUT}
              onChange={(seconds) => setSendOptions(requestId, { timeoutSeconds: seconds })}
              className="w-[112px]"
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <label htmlFor={`${id}-certificates`} className="text-[13px] font-medium">
              Skip certificate checks
              <span className="block text-xs font-normal text-muted-foreground">
                Only for servers you know, such as a local one
              </span>
            </label>
            <Switch
              id={`${id}-certificates`}
              checked={disableSslVerify}
              onCheckedChange={(skip) => setSendOptions(requestId, { disableSslVerify: skip })}
              aria-label="Skip certificate checks"
            />
          </div>
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Info className="size-3.5 shrink-0" />
            For this request, until you close Badami
          </p>
        </PopoverContent>
      </Popover>
    </>
  );
}

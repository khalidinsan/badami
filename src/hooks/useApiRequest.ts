import { useCallback, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useApiStore } from "@/stores/apiStore";
import * as apiQueries from "@/db/queries/api";
import { loadApiVariables, resolveApiString, type ApiVariables } from "@/lib/apiVariables";
import type { SendRequestPayload, SendRequestResponse, KeyValueEntry } from "@/types/api";
import type { ApiRequestRow } from "@/types/db";

async function resolveKVList(
  list: { key: string; value: string }[],
  variables: ApiVariables,
): Promise<{ key: string; value: string }[]> {
  return Promise.all(
    list.map(async (kv) => ({
      key: await resolveApiString(kv.key, variables),
      value: await resolveApiString(kv.value, variables),
    })),
  );
}

async function resolveAuthConfig(
  config: Record<string, string> | null,
  variables: ApiVariables,
): Promise<Record<string, string> | null> {
  if (!config) return null;
  const resolved: Record<string, string> = {};
  for (const [k, v] of Object.entries(config)) {
    resolved[k] = typeof v === "string" ? await resolveApiString(v, variables) : v;
  }
  return resolved;
}

export function useApiRequest() {
  const { response, sending, setResponse, setSending } = useApiStore();
  const abortRef = useRef(false);

  const sendRequest = useCallback(
    async (
      request: ApiRequestRow,
      environmentId: string | null,
      opts?: { disableSslVerify?: boolean; timeoutSeconds?: number },
    ) => {
      setSending(true);
      setResponse(null);
      abortRef.current = false;

      try {
        // Build variable map from collection vars + active environment
        const variables = await loadApiVariables(request.collection_id, environmentId);

        // Parse stored JSON fields
        const headers: KeyValueEntry[] = request.headers
          ? JSON.parse(request.headers)
          : [];
        const params: KeyValueEntry[] = request.params
          ? JSON.parse(request.params)
          : [];
        const authConfig = request.auth_config
          ? JSON.parse(request.auth_config)
          : null;

        const enabledHeaders = headers
          .filter((h) => h.enabled && h.key)
          .map((h) => ({ key: h.key, value: h.value }));
        const enabledParams = params
          .filter((p) => p.enabled && p.key)
          .map((p) => ({ key: p.key, value: p.value }));

        // Resolve all variables
        const resolvedUrl = await resolveApiString(request.url, variables);
        const resolvedHeaders = await resolveKVList(enabledHeaders, variables);
        const resolvedParams = await resolveKVList(enabledParams, variables);
        const resolvedBody =
          request.body_type !== "none" && request.body_content
            ? await resolveApiString(request.body_content, variables)
            : request.body_content;
        // OAuth2 sends only the token already fetched, never the client secret.
        const resolvedAuth =
          request.auth_type === "oauth2"
            ? { cached_token: authConfig?.cached_token ?? "" }
            : await resolveAuthConfig(authConfig, variables);

        const payload: SendRequestPayload = {
          method: request.method,
          url: resolvedUrl,
          headers: resolvedHeaders,
          params: resolvedParams,
          body:
            request.body_type !== "none"
              ? { body_type: request.body_type, content: resolvedBody }
              : null,
          auth: {
            auth_type: request.auth_type,
            config: resolvedAuth,
          },
          environment_id: environmentId,
          disable_ssl_verify: opts?.disableSslVerify ?? false,
          timeout_seconds: opts?.timeoutSeconds ?? 30,
        };

        const result = await invoke<SendRequestResponse>(
          "api_send_request",
          { payload },
        );

        if (!abortRef.current) {
          setResponse(result);
        }

        // Save to history (original unresolved values for privacy)
        await apiQueries.createHistoryEntry({
          request_id: request.id,
          collection_id: request.collection_id,
          method: request.method,
          url: request.url,
          request_headers: JSON.stringify(enabledHeaders),
          request_body: request.body_content,
          auth_type: request.auth_type,
          status_code: result.status,
          response_headers: JSON.stringify(result.headers),
          response_body: result.body,
          response_size: result.body_size,
          elapsed_ms: result.elapsed_ms,
        });

        return result;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!abortRef.current) {
          setResponse({
            status: 0,
            status_text: "Error",
            headers: [],
            body: message,
            body_size: message.length,
            elapsed_ms: 0,
            cookies: [],
          });
        }
        throw err;
      } finally {
        setSending(false);
      }
    },
    [setResponse, setSending],
  );

  const cancel = useCallback(() => {
    abortRef.current = true;
    setSending(false);
  }, [setSending]);

  return { response, sending, sendRequest, cancel };
}

import { invoke } from "@tauri-apps/api/core";
import { v4 as uuidv4 } from "uuid";
import * as apiQueries from "@/db/queries/api";
import type { OwnedVariable } from "@/db/queries/api";
import { getFieldsByCredential } from "@/db/queries/credentials";
import {
  buildPayload,
  parseBodyType,
  parseRows,
  RequestBlockedError,
  type SendOptions,
} from "@/lib/apiRequest";
import { collectSecrets, hideValues, textOfRequest } from "@/lib/apiSecrets";
import {
  findUnresolved,
  loadApiVariables,
  resolveApiString,
  splitVariables,
} from "@/lib/apiVariables";
import { flushAutosave } from "@/lib/autosave";
import { decryptStored } from "@/lib/credentialSecret";
import { emitDataChanged } from "@/lib/dataEvents";
import { errorText, toastError } from "@/lib/errors";
import {
  currentRequest,
  requestSaveKey,
  sendOptionsOf,
  setRun,
  useApiStore,
  type ApiRun,
} from "@/stores/apiStore";
import type { OAuth2AuthConfig, SendRequestPayload, SendRequestResponse } from "@/types/api";
import type { ApiEnvironmentRow, ApiRequestRow } from "@/types/db";

/** Send a request as it is on screen, saved or not. The outcome goes to its run. */
export async function sendRequest(id: string, allowUnresolved = false): Promise<void> {
  const state = useApiStore.getState();
  const request = currentRequest(id);
  const previous = state.runs[id];
  if (!request || previous?.sending) return;

  const runId = uuidv4();
  setRun(id, { runId, sending: true, response: null, problem: null });
  /** False after a cancel, a newer run, or deleting the request */
  const isCurrent = () => {
    const run = useApiStore.getState().runs[id];
    return run?.runId === runId && run.sending;
  };
  const finish = (outcome: Partial<ApiRun>) => {
    if (!isCurrent()) return;
    setRun(id, { runId, sending: false, response: null, problem: null, ...outcome });
  };
  void flushAutosave(requestSaveKey(id));

  const environment = activeEnvironment(request.collection_id);
  let payload: SendRequestPayload;
  let secrets: string[];
  try {
    ({ payload, secrets } = await payloadOf(request, environment, {
      ...sendOptionsOf(state, id),
      allowUnresolved,
    }));
  } catch (err) {
    finish({
      problem: {
        kind: "blocked",
        message: errorText(err),
        fix: err instanceof RequestBlockedError ? err.fix : undefined,
      },
    });
    return;
  }
  if (!isCurrent()) return;

  let response: SendRequestResponse | null = null;
  let error = "";
  try {
    response = await invoke<SendRequestResponse>("api_send_request", {
      runId,
      previousRunId: previous?.runId ?? null,
      payload,
    });
    finish({ response });
  } catch (err) {
    error = errorText(err);
    finish({ problem: { kind: "failed", message: error } });
  }

  await addToHistory(request, response, error, secrets);
}

export const activeEnvironment = (collectionId: string): ApiEnvironmentRow | undefined =>
  useApiStore.getState().environments[collectionId]?.find((e) => e.is_active === 1);

async function payloadOf(
  request: ApiRequestRow,
  environment: ApiEnvironmentRow | undefined,
  options: SendOptions & { allowUnresolved: boolean },
): Promise<{ payload: SendRequestPayload; secrets: string[] }> {
  const variables = await loadApiVariables(request.collection_id, environment?.id ?? null);
  const payload = await buildPayload(request, variables, {
    ...options,
    environmentName: environment?.name ?? null,
  });
  return { payload, secrets: await secretsSent(request, payload, environment?.id ?? null) };
}

/** The secret values in what is sent */
async function secretsSent(
  request: ApiRequestRow,
  payload: SendRequestPayload,
  environmentId: string | null,
): Promise<string[]> {
  const used = new Set(splitVariables(textOfRequest(request)).map((part) => part.name));
  const variables = (await apiQueries.getAllVariables()).filter(
    (v) =>
      v.collection_id === request.collection_id &&
      (!v.environment_id || v.environment_id === environmentId) &&
      used.has(v.var_key),
  );
  const { auth_type, config } = payload.auth;
  const filled = {
    url: payload.url,
    headers: JSON.stringify(payload.headers),
    params: JSON.stringify(payload.params),
    body_type: payload.body?.body_type ?? "none",
    body_content: payload.body?.content ?? null,
    auth_type,
    auth_config: JSON.stringify({ type: auth_type, ...config }),
  };
  // History keeps the body of a saved request as it is, so there is nothing to
  // gain from hiding its values in the response.
  const { values } = request.id
    ? collectSecrets(variables, [request, filled], [])
    : collectSecrets(variables, [request], [filled]);
  return [...values, ...(await credentialSecrets(request, variables))];
}

/**
 * Secrets of the vault that a request uses. Rejects when the vault is locked:
 * then it is not known what to hide.
 */
export async function credentialSecrets(
  request: ApiRequestRow,
  variables: OwnedVariable[],
): Promise<string[]> {
  const links = new Map<string, { id: string; field: string }>();
  for (const { name } of splitVariables(textOfRequest(request))) {
    if (!name) continue;
    const [, id, field] = name.match(/^CRED:([^:]+):(.+)$/) ?? [];
    if (id) links.set(name, { id, field });
    for (const v of variables) {
      if (v.collection_id !== request.collection_id || v.var_key !== name) continue;
      if (v.credential_id && v.credential_field) {
        links.set(v.id, { id: v.credential_id, field: v.credential_field });
      }
    }
  }
  const values = await Promise.all(
    [...links.values()].map(async ({ id, field }) => {
      const saved = (await getFieldsByCredential(id)).find((f) => f.field_key === field);
      return saved?.encrypted_value ? decryptStored(saved.encrypted_value, saved.iv) : null;
    }),
  );
  return values.filter((v): v is string => !!v);
}

/** Never rejects: the request was sent, whether or not this works. */
async function addToHistory(
  request: ApiRequestRow,
  response: SendRequestResponse | null,
  error: string,
  /** Values that a server can send back. History keeps none of them. */
  secrets: string[],
) {
  const bodyType = parseBodyType(request.body_type);
  try {
    await apiQueries.createHistoryEntry({
      request_id: request.id,
      collection_id: request.collection_id,
      method: request.method,
      // Without variables filled in, so that no secret ends up in history
      url: request.url,
      request_headers: JSON.stringify(parseRows(request.headers)),
      params: JSON.stringify(parseRows(request.params)),
      body_type: bodyType,
      request_body: bodyType === "none" ? null : request.body_content,
      auth_type: request.auth_type,
      status_code: response?.status ?? null,
      response_headers:
        response &&
        JSON.stringify(
          response.headers.map((h) => ({ ...h, value: hideValues(h.value, secrets) })),
        ),
      response_body: response?.is_binary ? null : hideValues(response?.body ?? error, secrets),
      response_size: response?.body_size ?? null,
      elapsed_ms: response?.elapsed_ms ?? null,
    });
    emitDataChanged("api");
  } catch (err) {
    toastError("Couldn't add the request to history", err);
  }
}

/** Its full response is removed when the next one starts. */
let lastUnsavedRun: string | null = null;

/**
 * Send a request that is not in a collection. Aborting `signal` closes the
 * connection. `logged` is what history keeps, with the secrets left out.
 */
export async function sendUnsaved(
  request: ApiRequestRow,
  logged: ApiRequestRow,
  options: SendOptions & { allowUnresolved: boolean },
  signal: AbortSignal,
): Promise<{ runId: string; response: SendRequestResponse }> {
  const environment = activeEnvironment(request.collection_id);
  const { payload, secrets } = await payloadOf(request, environment, options);
  signal.throwIfAborted();
  const runId = uuidv4();
  const previousRunId = lastUnsavedRun;
  lastUnsavedRun = runId;
  const cancel = () => {
    invoke("api_cancel_request", { runId }).catch((err) =>
      toastError("Couldn't stop the request", err),
    );
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const response = await invoke<SendRequestResponse>("api_send_request", {
      runId,
      previousRunId,
      payload,
    });
    await addToHistory(logged, response, "", secrets);
    return { runId, response };
  } catch (err) {
    await addToHistory(logged, null, errorText(err), secrets);
    throw err;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

/** Get a new access token with the client credentials of a request. */
export async function fetchOAuthToken(request: ApiRequestRow, config: OAuth2AuthConfig) {
  const variables = await loadApiVariables(
    request.collection_id,
    activeEnvironment(request.collection_id)?.id ?? null,
  );
  const fields = [config.token_url, config.client_id, config.client_secret, config.scope];
  const unresolved = findUnresolved(fields, variables);
  if (unresolved.length > 0) throw new Error(`No value for ${unresolved.join(", ")}.`);

  const [tokenUrl, clientId, clientSecret, scope] = await Promise.all(
    fields.map((field) => resolveApiString(field, variables)),
  );
  const result = await invoke<{ access_token: string; expires_in?: number | string }>(
    "api_fetch_oauth2_token",
    { tokenUrl, clientId, clientSecret, scope },
  );
  const seconds = Number(result.expires_in);
  return {
    token: result.access_token,
    // Optional: without it, the lifetime is not known.
    expiresAt: seconds > 0 ? new Date(Date.now() + seconds * 1000).toISOString() : undefined,
  };
}

export function cancelRequest(id: string) {
  const run = useApiStore.getState().runs[id];
  if (!run?.sending) return;
  setRun(id, {
    ...run,
    sending: false,
    problem: {
      kind: "cancelled",
      message: "The server may already have processed the request.",
    },
  });
  invoke("api_cancel_request", { runId: run.runId }).catch((err) =>
    toastError("Couldn't stop the request", err),
  );
}

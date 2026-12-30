import { invoke } from "@tauri-apps/api/core";
import { v4 as uuidv4 } from "uuid";
import * as apiQueries from "@/db/queries/api";
import type { OwnedVariable } from "@/db/queries/api";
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
import { readCredential } from "@/lib/vaultItems";
import { useActivityStore, type Activity } from "@/stores/activityStore";
import {
  currentRequest,
  findRequest,
  isRequestShown,
  requestActivityId,
  requestSaveKey,
  sendOptionsOf,
  setRun,
  useApiStore,
  type ApiRun,
} from "@/stores/apiStore";
import { useAppTabStore } from "@/stores/appTabStore";
import {
  formatBytes,
  type OAuth2AuthConfig,
  type SendRequestPayload,
  type SendRequestResponse,
} from "@/types/api";
import type { ApiEnvironmentRow, ApiRequestRow } from "@/types/db";

/** Shorter work is over before the Island could say something useful. */
const ISLAND_AFTER_MS = 700;
const FAILURE_SHOWN_MS = 5000;

/**
 * Show work in the Island once it takes a while. Call the result when the work
 * ends. It returns whether the Island shows it, and so has to hear the outcome.
 */
function announceIfSlow(
  id: string,
  describe: () => Pick<Activity, "title" | "detail" | "onCancel" | "onOpen">,
  isRunning: () => boolean = () => true,
): () => boolean {
  const { startActivity, dismissActivity } = useActivityStore.getState();
  // What is left of the previous try
  dismissActivity(id);
  let announced = false;
  const timer = setTimeout(() => {
    if (!isRunning()) return;
    announced = true;
    startActivity({ id, ...describe() });
  }, ISLAND_AFTER_MS);
  return () => {
    clearTimeout(timer);
    return announced;
  };
}

function openRequest(id: string) {
  if (isRequestShown(id)) return;
  useApiStore.getState().selectRequest(id);
  useAppTabStore.getState().openPath("/api");
}

const statusLabel = ({ status, status_text }: SendRequestResponse) =>
  `${status} ${status_text}`.trim();

/** Tell the Island how a send ended. */
function reportOutcome(
  { id, name }: ApiRequestRow,
  { response, problem }: Partial<ApiRun>,
  retry: () => void,
) {
  const { finishActivity, failActivity } = useActivityStore.getState();
  const activityId = requestActivityId(id);
  const onOpen = isRequestShown(id) ? undefined : () => openRequest(id);
  const show = onOpen && { label: "Show", run: onOpen };
  if (response) {
    const numbers = `${response.elapsed_ms} ms, ${formatBytes(response.body_size)}`;
    const ending = {
      title: statusLabel(response),
      detail: onOpen ? `${name}: ${numbers}` : numbers,
      onOpen,
    };
    if (response.status < 400) finishActivity(activityId, ending);
    else failActivity(activityId, { ...ending, action: show });
  } else if (problem?.kind === "blocked") {
    failActivity(activityId, {
      title: `${name} wasn't sent`,
      detail: problem.message,
      onOpen,
      action: show,
    });
  } else if (problem) {
    failActivity(activityId, {
      title: explainFailure(problem.message).title,
      detail: name,
      onOpen,
      action: { label: "Try again", run: retry },
    });
  }
  if (onOpen) return;
  // The page shows a failure too, so it doesn't have to stay in the Island.
  const failure = useActivityStore
    .getState()
    .activities.find((a) => a.id === activityId && a.state === "failed");
  if (!failure) return;
  setTimeout(() => {
    const { activities, dismissActivity } = useActivityStore.getState();
    if (activities.includes(failure)) dismissActivity(activityId);
  }, FAILURE_SHOWN_MS);
}

/** What an error of `api_send_request` means, and what to do about it. */
export function explainFailure(message: string): { title: string; advice?: string } {
  // Anything else is about the request itself, and says what to change.
  if (!/^(Couldn't get a response|Connection closed)/.test(message)) {
    return { title: "Request failed" };
  }
  const has = (pattern: RegExp) => pattern.test(message);
  const seconds = message.match(/no answer within (\d+) seconds/)?.[1];
  if (seconds) {
    return {
      title: "The server took too long",
      advice: `There was no full answer within ${seconds} seconds. Try again, or set a longer time limit in the request's options.`,
    };
  }
  if (has(/certificate|UnknownIssuer/i)) {
    if (has(/expired/i)) {
      return {
        title: "The certificate has expired",
        advice: "The owner of the server has to renew it. Also check the date on this computer.",
      };
    }
    if (has(/not ?valid ?for ?name/i)) {
      return {
        title: "The certificate is for another address",
        advice: "Check the host in the address.",
      };
    }
    return {
      title: "The certificate isn't trusted",
      advice: "If you know this server, you can skip certificate checks in the request's options.",
    };
  }
  if (has(/lookup address|dns error|name or service not known|no such host/i)) {
    return {
      title: "Address not found",
      advice: "Check the spelling of the host, and your internet connection.",
    };
  }
  if (has(/refused/i)) {
    return {
      title: "Connection refused",
      advice: "Nothing accepts connections there. Check that the server is running and that the port is right.",
    };
  }
  if (has(/unreachable|no route to host/i)) {
    return {
      title: "The server can't be reached",
      advice: "Check your internet connection, or the VPN if the server needs one.",
    };
  }
  if (has(/InvalidContentType|corrupt message/i)) {
    return {
      title: "No secure connection",
      advice: "The server didn't answer with https. Check the port, or try http:// in the address.",
    };
  }
  if (has(/timed out/i)) {
    return {
      title: "The server didn't answer",
      advice: "Check the address and the port, and whether a firewall is in the way.",
    };
  }
  if (has(/connection closed|connection reset|closed before|broken pipe|unexpected eof/i)) {
    return {
      title: "The connection was cut off",
      advice: "The server closed it before the answer was complete. Try again.",
    };
  }
  return { title: "Request failed" };
}

/** Send a request as it is on screen, saved or not. The outcome goes to its run. */
export async function sendRequest(id: string, allowUnresolved = false): Promise<void> {
  const state = useApiStore.getState();
  const request = currentRequest(id);
  const previous = state.runs[id];
  if (!request || previous?.sending) return;

  const runId = uuidv4();
  const startedAt = Date.now();
  setRun(id, { runId, startedAt, sending: true, response: null, problem: null });
  /** False after a cancel, a newer run, or deleting the request */
  const isCurrent = () => {
    const run = useApiStore.getState().runs[id];
    return run?.runId === runId && run.sending;
  };
  let host = "";
  const waitingFor = () => (host ? `Waiting for ${host}` : "Filling in the variables");
  const endAnnouncement = announceIfSlow(
    requestActivityId(id),
    () => ({
      title: `Sending ${request.name}`,
      detail: waitingFor(),
      onCancel: () => cancelRequest(id),
      onOpen: () => openRequest(id),
    }),
    isCurrent,
  );
  const finish = (outcome: Partial<ApiRun>) => {
    if (!isCurrent()) return;
    setRun(id, { runId, startedAt, sending: false, response: null, problem: null, ...outcome });
    if (endAnnouncement() || !isRequestShown(id)) {
      reportOutcome(request, outcome, () => void sendRequest(id, allowUnresolved));
    }
  };
  void flushAutosave(requestSaveKey(id));

  const environment = activeEnvironment(request.collection_id);
  const options = sendOptionsOf(state, id);
  let payload: SendRequestPayload;
  let secrets: string[];
  try {
    ({ payload, secrets } = await payloadOf(request, environment, { ...options, allowUnresolved }));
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
  host = hideValues(hostOf(payload.url), secrets);
  setRun(id, {
    ...useApiStore.getState().runs[id],
    sent: { at: Date.now(), host, timeoutSeconds: options.timeoutSeconds },
  });
  useActivityStore.getState().updateActivity(requestActivityId(id), { detail: waitingFor() });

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

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    // Sending reports what is wrong with it.
    return "the server";
  }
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
      const saved = (await readCredential(id))?.fields.find((f) => f.field_key === field);
      return saved?.secret ? decryptStored(saved.secret) : null;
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
      reportStopFailure(requestActivityId(request.id || runId), request.name, err),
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

export const tokenActivityId = (requestId: string) => `api:${requestId}:token`;

/** Get a new access token with the client credentials of a request. */
export async function fetchOAuthToken(request: ApiRequestRow, config: OAuth2AuthConfig) {
  const activityId = tokenActivityId(request.id);
  const detail = request.name || undefined;
  const endAnnouncement = announceIfSlow(activityId, () => ({
    title: "Getting an access token",
    detail,
  }));
  try {
    const result = await requestToken(request, config);
    if (endAnnouncement()) {
      useActivityStore.getState().finishActivity(activityId, { title: "Access token ready", detail });
    }
    return result;
  } catch (err) {
    if (endAnnouncement()) {
      useActivityStore
        .getState()
        .failActivity(activityId, { title: "Couldn't get an access token", detail: errorText(err) });
    }
    throw err;
  }
}

async function requestToken(request: ApiRequestRow, config: OAuth2AuthConfig) {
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

/** Nobody waits for the answer any more, but the server may still work on it. */
function reportStopFailure(activityId: string, name: string, err: unknown) {
  const { startActivity, failActivity } = useActivityStore.getState();
  startActivity({ id: activityId, title: `Stopping ${name || "the request"}` });
  failActivity(activityId, { title: "Couldn't stop the request", detail: errorText(err) });
}

export function cancelRequest(id: string) {
  const run = useApiStore.getState().runs[id];
  if (!run?.sending) return;
  setRun(id, {
    ...run,
    sending: false,
    problem: {
      kind: "cancelled",
      message: "The server may already have worked on it.",
    },
  });
  useActivityStore.getState().dismissActivity(requestActivityId(id));
  const name = findRequest(useApiStore.getState().requests, id)?.name ?? "";
  invoke("api_cancel_request", { runId: run.runId }).catch((err) =>
    reportStopFailure(requestActivityId(id), name, err),
  );
}

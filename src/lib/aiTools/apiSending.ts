import * as apiQueries from "@/db/queries/api";
import { requestOfEntry } from "@/hooks/useApiHistory";
import {
  buildPayload,
  isFormBody,
  isTokenExpired,
  parseAuth,
  parseRows,
  type SendOptions,
} from "@/lib/apiRequest";
import {
  MASK,
  maskAuthField,
  maskRequest,
  maskText,
  maskValue,
  textOfRequest,
} from "@/lib/apiSecrets";
import {
  activeEnvironment,
  cancelRequest,
  credentialSecrets,
  fetchOAuthToken,
  sendRequest,
  sendUnsaved,
} from "@/lib/apiSend";
import {
  loadApiVariables,
  resolveApiString,
  splitVariables,
  type ApiVariables,
} from "@/lib/apiVariables";
import { appendQuery } from "@/lib/curlExporter";
import { errorText } from "@/lib/errors";
import { currentRequest, sendOptionsOf } from "@/stores/apiStore";
import type { OAuth2AuthConfig, SendRequestPayload, SendRequestResponse } from "@/types/api";
import type { ApiRequestRow } from "@/types/db";
import { EMPTY_REQUEST, requestInputs, requestPatch } from "./apiRequestArgs";
import {
  describeRequest,
  findCollection,
  getRequest,
  loadSecrets,
  pageOfText,
  refresh,
  requestItem,
  type Secrets,
  store,
} from "./apiShared";
import type { Approval, ToolArgs, ToolContext, ToolOutcome } from "./types";

/** Reads and changes nothing on the server, by convention */
const READ_METHODS = ["GET", "HEAD", "OPTIONS"];

interface SendPlan {
  request: ApiRequestRow;
  options: SendOptions & { allowUnresolved: boolean };
  /** Set when an access token has to be fetched first */
  oauth: OAuth2AuthConfig | null;
  secrets: Secrets;
  /** Everything the user agreed to. Another one means that it has to be asked again. */
  fingerprint: string;
}

/** Without the OAuth token, which is renewed while sending */
function fingerprintOf(request: ApiRequestRow): string {
  const auth = parseAuth(request);
  return JSON.stringify({
    ...request,
    updated_at: "",
    auth_config: auth && { ...auth, cached_token: "", token_expires_at: "" },
  });
}

async function planSend(args: ToolArgs, inputs: Record<string, string> | null): Promise<SendPlan> {
  await refresh();
  const { id, allow_unresolved, collection_id, ...fields } = args;
  let request: ApiRequestRow;
  let options: SendOptions;
  if (id) {
    if (collection_id || Object.keys(fields).length > 0) {
      throw new Error("With an id, the saved request is sent as it is. Change it with save_api_request first.");
    }
    request = getRequest(id);
    options = sendOptionsOf(store(), id);
    if (store().runs[id]?.sending) {
      throw new Error("This request is being sent already. Wait, or stop it with cancel_api_request.");
    }
  } else {
    if (!args.url && !args.curl) throw new Error("Pass the id of a saved request, or a url, or a curl command.");
    if (collection_id) findCollection(collection_id);
    // Before the user has typed them, secrets are shown as set.
    const typed = inputs ?? Object.fromEntries(requestInputs(args).map(({ key }) => [key, MASK]));
    const parsed = requestPatch(fields, EMPTY_REQUEST, typed, []);
    if (parsed.warnings.length > 0) {
      throw new Error(`This command can't be sent as it is: ${parsed.warnings.join("; ")}.`);
    }
    request = { ...EMPTY_REQUEST, ...parsed.patch, collection_id: collection_id ?? "" };
    options = { disableSslVerify: false, timeoutSeconds: 30, ...parsed.options };
  }

  const auth = parseAuth(request);
  const oauth = auth?.type === "oauth2" && (!auth.cached_token || isTokenExpired(auth)) ? auth : null;
  if (oauth && !oauth.token_url.trim()) throw new Error("auth.token_url is empty, so there is no access token.");
  const secrets = await loadSecrets(request);
  const environmentId = activeEnvironment(request.collection_id)?.id ?? null;
  return {
    request,
    options: { ...options, allowUnresolved: allow_unresolved === true },
    oauth,
    secrets,
    fingerprint: JSON.stringify([
      id ? fingerprintOf(request) : args,
      options,
      !!oauth,
      environmentId,
      secrets.variables.filter(
        (v) =>
          v.collection_id === request.collection_id &&
          (!v.environment_id || v.environment_id === environmentId),
      ),
    ]),
  };
}

const hideLinks = (text: string) => text.replace(/\{\{\s*CRED:[^}]*\}\}/g, MASK);

/** What would be sent, with plain variables filled in and secrets hidden. */
async function previewSend({ request, options, oauth, secrets }: SendPlan) {
  const { collection_id } = request;
  const environment = activeEnvironment(collection_id);
  const secretNames = new Set(
    secrets.variables
      .filter((v) => v.collection_id === collection_id && secrets.isSecret(v))
      .map((v) => v.var_key),
  );
  const variables: ApiVariables = new Map(
    [...(await loadApiVariables(collection_id, environment?.id ?? null))].map(([name, read]) => [
      name,
      secretNames.has(name) ? async () => MASK : read,
    ]),
  );
  const known = secrets.values;

  const url = hideLinks(request.url);
  // A base URL can be a secret too.
  const hiddenStart = (await resolveApiString(url, variables)).trim().startsWith(MASK);
  const config = parseAuth(request);
  const payload = await buildPayload(
    {
      ...request,
      url: hiddenStart ? `https://${url.trim()}` : url,
      headers: request.headers && hideLinks(request.headers),
      params: request.params && hideLinks(request.params),
      body_content: request.body_content && hideLinks(request.body_content),
      auth_config:
        config &&
        hideLinks(
          JSON.stringify(
            oauth ? { ...config, cached_token: MASK, token_expires_at: undefined } : config,
          ),
        ),
    },
    variables,
    { ...options, environmentName: environment?.name ?? null },
  );

  const sentUrl = hiddenStart ? payload.url.slice("https://".length) : payload.url;
  const authority = sentUrl.match(/^https?:\/\/([^/?#\\]*)/i)?.[1] ?? MASK;
  let origin: string | null = null;
  try {
    // Without a known host, the user can't allow it for the rest of the chat.
    if (!authority.includes(MASK)) origin = new URL(sentUrl).origin;
  } catch {
    // Sending reports what is wrong with the URL.
  }
  const lines: string[] = [];
  if (oauth) {
    const tokenUrl = await resolveApiString(hideLinks(oauth.token_url), variables);
    lines.push(`POST ${maskText(tokenUrl, known)}`, "(gets a new access token first)", "");
  }
  lines.push(...payloadLines(payload, sentUrl, known));
  return { code: lines.join("\n"), origin, payload };
}

function payloadLines(payload: SendRequestPayload, url: string, known: string[]): string[] {
  const { config } = payload.auth;
  const params = payload.params.map((p) => ({ key: maskText(p.key, known), value: maskValue(p.key, p.value, known) }));
  const headers = payload.headers.map((h) => `${maskText(h.key, known)}: ${maskValue(h.key, h.value, known)}`);
  switch (payload.auth.auth_type) {
    case "bearer":
    case "oauth2":
      if (config?.token || config?.cached_token) headers.push(`Authorization: Bearer ${MASK}`);
      break;
    case "basic":
      headers.push(`Authorization: Basic ${maskAuthField("username", config?.username ?? "", known)}:${MASK}`);
      break;
    case "api_key":
      if (!config?.key) break;
      if (config.add_to === "query") params.push({ key: config.key, value: MASK });
      else headers.push(`${config.key}: ${MASK}`);
      break;
  }
  const lines = [`${payload.method} ${appendQuery(maskText(url, known), params)}`, ...headers];
  const { body } = payload;
  if (body?.content) {
    lines.push(
      "",
      isFormBody(body.body_type as Parameters<typeof isFormBody>[0])
        ? parseRows(body.content).map((r) => `${maskText(r.key, known)}=${maskValue(r.key, r.value, known)}`).join("\n")
        : maskText(body.content, known),
    );
  }
  return lines;
}

/** The variables and vault fields that put a secret in a request */
function secretSources({ request, secrets }: SendPlan): string[] {
  const environmentId = activeEnvironment(request.collection_id)?.id;
  const sources = new Set<string>();
  for (const { name } of splitVariables(textOfRequest(request))) {
    if (name?.startsWith("CRED:")) sources.add(name);
    for (const v of secrets.variables) {
      if (v.var_key !== name || v.collection_id !== request.collection_id) continue;
      if (v.environment_id && v.environment_id !== environmentId) continue;
      if (secrets.isSecret(v)) sources.add(`${v.id}:${v.credential_id}:${v.credential_field}`);
    }
  }
  return [...sources].sort();
}

/** What the user was asked, by the call it was for */
const asked = new WeakMap<ToolContext, string>();

export async function approveSend(args: ToolArgs, ctx: ToolContext): Promise<Approval> {
  const plan = await planSend(args, null);
  const { code, origin, payload } = await previewSend(plan);
  asked.set(ctx, plan.fingerprint);

  const { request, options, oauth } = plan;
  const inputs = args.id ? [] : requestInputs(args);
  const collection = store().collections.find((c) => c.id === request.collection_id);
  const host = origin?.replace(/^https?:\/\//, "");
  // Some servers let these replace the method.
  const overridden =
    payload.headers.some((h) => /method-?override|^x-http-method$/i.test(h.key.trim())) ||
    payload.params.some((p) => p.key === "_method") ||
    /[?&]_method=/i.test(payload.url);
  const mayRemember =
    READ_METHODS.includes(request.method) &&
    !overridden &&
    !oauth &&
    !payload.body &&
    inputs.length === 0 &&
    origin;
  // Another secret has to be asked for, even when it goes to the same host.
  const sources = secretSources(plan);
  const notes = [
    collection && `Uses ${activeEnvironment(collection.id)?.name ?? "the variables"} of "${collection.name}".`,
    options.disableSslVerify && "Certificates are not checked.",
  ].filter(Boolean);
  return {
    title: `Send ${request.method} ${request.name ? `"${request.name}"` : "request"}${host ? ` to ${host}` : ""}?`,
    description: notes.join(" ") || undefined,
    code,
    confirmLabel: "Send request",
    destructive: request.method === "DELETE" || undefined,
    inputs: inputs.length > 0 ? inputs : undefined,
    remember: mayRemember
      ? {
          key: [
            `api:${request.collection_id || "unsaved"}:${origin}:read`,
            ...(options.disableSslVerify ? ["insecure"] : []),
            ...sources,
          ].join(":"),
          label: `Allow ${READ_METHODS.join(", ")} to ${host}${collection ? ` from "${collection.name}"` : ""}${sources.length > 0 ? " with the same secrets" : ""} in this chat`,
        }
      : undefined,
  };
}

/** Stop waiting when the reply is stopped. */
function abortable<T>(work: Promise<T>, signal: AbortSignal, onAbort?: () => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      onAbort?.();
      reject(signal.reason);
    };
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

export async function send(args: ToolArgs, ctx: ToolContext): Promise<ToolOutcome> {
  const { signal } = ctx;
  const plan = await planSend(args, ctx.inputs);
  if (asked.get(ctx) !== plan.fingerprint) {
    throw new Error("The request was changed after the user agreed to it, so it wasn't sent. Try again.");
  }
  signal.throwIfAborted();

  const { options, oauth } = plan;
  let { request } = plan;
  if (oauth) {
    let fetched: Awaited<ReturnType<typeof fetchOAuthToken>>;
    try {
      fetched = await abortable(fetchOAuthToken(request, oauth), signal);
    } catch (err) {
      signal.throwIfAborted();
      throw await withoutSecrets(err, request);
    }
    // The token must not go anywhere else than what the user agreed to.
    const now = await planSend(args, ctx.inputs);
    if (now.fingerprint !== plan.fingerprint) {
      throw new Error("The request or its environment changed while the access token was fetched, so it wasn't sent. Try again.");
    }
    signal.throwIfAborted();
    request = now.request;
    const { token, expiresAt } = fetched;
    if (args.id) store().setOAuthToken(request.id, token, expiresAt);
    else {
      const auth_config = JSON.stringify({ ...oauth, cached_token: token, token_expires_at: expiresAt });
      request = { ...request, auth_config };
    }
  }

  let runId: string;
  let response: SendRequestResponse;
  try {
    ({ runId, response } = args.id
      ? await sendSaved(request, options.allowUnresolved, signal)
      : await abortable(
          sendUnsaved(request, maskRequest(request, plan.secrets.values), options, signal),
          signal,
        ));
  } catch (err) {
    signal.throwIfAborted();
    throw await withoutSecrets(err, request);
  }

  const latest = (args.id && currentRequest(args.id)) || request;
  const seen = await keepResponse(runId, response, [request, latest]);
  const url = maskText(request.url, seen.known);
  return {
    data: showResponse(runId, seen.response, {}),
    change: READ_METHODS.includes(request.method)
      ? undefined
      : {
          summary: `Sent ${request.method} ${url} (${response.status})`,
          item: args.id ? requestItem(request) : undefined,
        },
  };
}

/** An error with the secrets of the request left out. Servers can repeat them. */
async function withoutSecrets(err: unknown, request: ApiRequestRow): Promise<Error> {
  const { known, complete } = await secretsToHide([request]);
  return new Error(complete ? maskText(errorText(err), known) : REASON_WITHHELD);
}

/** Send it as the Send button does, so its tab shows the response. */
async function sendSaved(request: ApiRequestRow, allowUnresolved: boolean, signal: AbortSignal) {
  const { id } = request;
  const now = currentRequest(id);
  if (!now || fingerprintOf(now) !== fingerprintOf(request)) {
    throw new Error("The request was changed just now, so it wasn't sent. Try again.");
  }
  if (store().runs[id]?.sending) throw new Error("This request is being sent already.");
  const sending = sendRequest(id, allowUnresolved);
  const { runId } = store().runs[id];
  await abortable(sending, signal, () => {
    if (store().runs[id]?.runId === runId) cancelRequest(id);
  });
  const run = store().runs[id];
  if (run?.runId !== runId) throw new Error("The request was deleted or sent again before it finished.");
  if (run.problem) {
    const { kind, message } = run.problem;
    throw new Error(
      kind === "cancelled" ? `The request was cancelled. ${message}` : kind === "blocked" ? `Nothing was sent. ${message}` : message,
    );
  }
  return { runId, response: run.response! };
}

// ─── Responses ───────────────────────────────────────────────────────

interface SeenResponse {
  status: number | null;
  status_text?: string;
  elapsed_ms: number | null;
  size: number | null;
  headers: { key: string; value: string }[];
  body: string;
  note?: string;
}

/** The latest responses the assistant got, without secrets, to read the rest of them */
const seenResponses = new Map<string, SeenResponse>();
const SEEN_LIMIT = 5;

/** Everything to hide in what came back for these requests. */
async function secretsToHide(requests: ApiRequestRow[]) {
  const { values, variables } = await loadSecrets(...requests);
  try {
    const linked = await Promise.all(requests.map((r) => credentialSecrets(r, variables)));
    return { known: [...values, ...linked.flat()], complete: true };
  } catch (err) {
    console.error("Couldn't read the linked credentials", err);
    return { known: values, complete: false };
  }
}

const BINARY = "The body is binary, so it can't be shown.";
const REASON_WITHHELD =
  "The request failed. The reason is left out, because the linked credentials couldn't be read to hide them in it. The user may have to unlock the vault.";
const WITHHELD =
  "The headers and body are left out, because the linked credentials couldn't be read to hide them. The user may have to unlock the vault.";

async function keepResponse(runId: string, response: SendRequestResponse, requests: ApiRequestRow[]) {
  const { known, complete } = await secretsToHide(requests);
  const seen: SeenResponse = {
    status: response.status,
    status_text: response.status_text,
    elapsed_ms: response.elapsed_ms,
    size: response.body_size,
    headers: complete ? hideHeaders(response.headers, known) : [],
    body: complete ? maskText(response.body, known) : "",
    note: !complete
      ? WITHHELD
      : response.is_binary
        ? BINARY
        : response.truncated
          ? "Only the first 5 MB of the body is here."
          : undefined,
  };
  seenResponses.delete(runId);
  seenResponses.set(runId, seen);
  if (seenResponses.size > SEEN_LIMIT) {
    seenResponses.delete(seenResponses.keys().next().value!);
  }
  return { response: seen, known };
}

const hideHeaders = (headers: { key: string; value: string }[], known: string[]) =>
  headers.map(({ key, value }) => ({ key, value: maskValue(key, value, known) }));

function showResponse(id: string | undefined, seen: SeenResponse, page: ToolArgs) {
  return {
    response_id: id,
    status: seen.status,
    status_text: seen.status_text || undefined,
    time_ms: seen.elapsed_ms,
    size_bytes: seen.size,
    note: seen.note,
    headers: page.offset ? undefined : seen.headers,
    ...pageOfText(seen.body, page),
  };
}

export async function getResponse(args: ToolArgs): Promise<ToolOutcome> {
  const { response_id, request_id, history_id, sent_body } = args;
  if ([response_id, request_id, history_id].filter(Boolean).length !== 1) {
    throw new Error("Pass exactly one of response_id, request_id, and history_id.");
  }
  if (response_id) {
    const seen = seenResponses.get(response_id);
    if (!seen) {
      throw new Error(`The response "${response_id}" is no longer kept. list_api_history has the sent requests.`);
    }
    return { data: showResponse(response_id, seen, args) };
  }

  await refresh();
  if (request_id) {
    const request = getRequest(request_id);
    const run = store().runs[request_id];
    if (run?.sending) return { data: { sending: true } };
    if (run?.problem) {
      const { message } = await withoutSecrets(run.problem.message, request);
      return { data: { problem: run.problem.kind, message } };
    }
    if (!run?.response) {
      throw new Error("This request has no response since Badami was opened. list_api_history has older ones.");
    }
    const { response } = await keepResponse(run.runId, run.response, [request]);
    return { data: showResponse(run.runId, response, args) };
  }

  const entry = await apiQueries.getHistoryEntry(history_id);
  if (!entry) throw new Error(`No history entry has the id "${history_id}". list_api_history shows the ids.`);
  const sent: ApiRequestRow = {
    ...EMPTY_REQUEST,
    ...requestOfEntry(entry),
    collection_id: entry.collection_id ?? "",
  };
  const original = entry.request_id ? currentRequest(entry.request_id) : undefined;
  const { known, complete } = await secretsToHide(original ? [sent, original] : [sent]);
  const request = { ...maskRequest(sent, known), auth_config: null };
  if (sent_body) return { data: { request: describeRequest(request, args) } };
  const failed = entry.status_code === null;
  const isBinary = entry.response_body === null && (entry.response_size ?? 0) > 0;
  return {
    data: {
      sent_at: entry.sent_at,
      request_id: entry.request_id,
      request: args.offset
        ? undefined
        : describeRequest(request, { limit: 4_000 }),
      ...showResponse(
        undefined,
        {
          status: entry.status_code,
          elapsed_ms: entry.elapsed_ms,
          size: entry.response_size,
          headers: complete ? hideHeaders(parseRows(entry.response_headers), known) : [],
          body: complete ? maskText(entry.response_body ?? "", known) : "",
          note: !complete
            ? WITHHELD
            : failed
              ? "The request failed. The body is the error."
              : isBinary
                ? BINARY
                : (entry.response_body?.length ?? 0) >= apiQueries.HISTORY_BODY_LIMIT
                  ? "History only keeps the start of large bodies."
                  : undefined,
        },
        args,
      ),
    },
  };
}

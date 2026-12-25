import { invoke } from "@tauri-apps/api/core";
import { v4 as uuidv4 } from "uuid";
import * as apiQueries from "@/db/queries/api";
import { buildPayload, parseBodyType, parseRows, RequestBlockedError } from "@/lib/apiRequest";
import { loadApiVariables } from "@/lib/apiVariables";
import { flushAutosave } from "@/lib/autosave";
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
import type { SendRequestPayload, SendRequestResponse } from "@/types/api";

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

  let payload: SendRequestPayload;
  try {
    const environment = state.environments[request.collection_id]?.find((e) => e.is_active === 1);
    payload = await buildPayload(
      request,
      await loadApiVariables(request.collection_id, environment?.id ?? null),
      {
        ...sendOptionsOf(state, id),
        environmentName: environment?.name ?? null,
        allowUnresolved,
      },
    );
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

  const bodyType = parseBodyType(request.body_type);
  try {
    await apiQueries.createHistoryEntry({
      request_id: id,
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
      response_headers: response && JSON.stringify(response.headers),
      response_body: response ? (response.is_binary ? null : response.body) : error,
      response_size: response?.body_size ?? null,
      elapsed_ms: response?.elapsed_ms ?? null,
    });
    emitDataChanged("api");
  } catch (err) {
    toastError("Couldn't add the request to history", err);
  }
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

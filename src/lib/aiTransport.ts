import { Channel, invoke } from "@tauri-apps/api/core";
import { v4 as uuidv4 } from "uuid";

interface AiRequest {
  url: string;
  headers: Record<string, string>;
  /** Sent as JSON with POST. Without it the request is a GET. */
  body?: unknown;
  signal?: AbortSignal;
  /** Receives each server-sent event. Without it the body is returned instead. */
  onEvent?: (event: any) => void;
}

type AiEvent = { type: "data"; data: string } | { type: "end" };

/** Call an AI provider through the backend. Throws on HTTP errors and when aborted. */
export async function requestAi({ url, headers, body, signal, onEvent }: AiRequest): Promise<string> {
  signal?.throwIfAborted();
  const requestId = uuidv4();
  const channel = new Channel<AiEvent>();
  let failure: unknown;
  const ended = new Promise<void>((resolve) => {
    channel.onmessage = (event) => {
      if (event.type === "end") return resolve();
      if (signal?.aborted || failure) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(event.data);
      } catch {
        return; // "[DONE]" and keep-alives
      }
      try {
        onEvent?.(parsed);
      } catch (err) {
        failure = err;
      }
    };
  });

  const run = async () => {
    const response = await invoke<{ status: number; body: string | null }>("ai_request", {
      requestId,
      method: body === undefined ? "GET" : "POST",
      url,
      headers: { ...headers, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? null : JSON.stringify(body),
      stream: !!onEvent,
      onEvent: channel,
    }).catch((err) => {
      throw new Error(`Could not reach ${new URL(url).host}: ${err}`);
    });
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`${errorMessage(response.body ?? "")} (HTTP ${response.status})`);
    }
    if (onEvent) await ended;
    if (failure) throw failure;
    return response.body ?? "";
  };

  if (!signal) return run();
  let onAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => {
      invoke("ai_cancel", { requestId }).catch(() => {});
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort);
  });
  try {
    return await Promise.race([run(), aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

function errorMessage(body: string): string {
  try {
    const json = JSON.parse(body);
    const message = json.error?.message ?? json.error ?? json.message ?? json.detail;
    if (typeof message === "string" && message) return message;
  } catch {
    // not JSON
  }
  return body.trim().slice(0, 300) || "Request failed";
}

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

/** A failed AI request, with what is needed to tell the common causes apart. */
export class AiError extends Error {
  readonly status?: number;
  /** The provider's own error code, or "network", "config", or "empty" from us */
  readonly code?: string;

  constructor(message: string, { status, code }: { status?: number; code?: string } = {}) {
    super(message);
    this.name = "AiError";
    this.status = status;
    this.code = code;
  }

  /** From the `error` object that providers put in bodies and stream events. */
  static from(error: any, fallback: string, status?: number): AiError {
    const message =
      typeof error === "string" ? error : typeof error?.message === "string" ? error.message : "";
    const code = error?.code ?? error?.type;
    return new AiError(`${message || fallback}${status ? ` (HTTP ${status})` : ""}`, {
      // OpenRouter reports the HTTP status of a failed stream in `code`.
      status: status ?? (typeof code === "number" ? code : undefined),
      code: typeof code === "string" ? code : undefined,
    });
  }
}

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
      throw new AiError(`Could not reach ${new URL(url).host}: ${err}`, { code: "network" });
    });
    if (response.status < 200 || response.status >= 300) {
      throw responseError(response.body ?? "", response.status);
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

function responseError(body: string, status: number): AiError {
  const fallback = body.trim().slice(0, 300) || "Request failed";
  try {
    const json = JSON.parse(body);
    return AiError.from(json.error ?? json.message ?? json.detail, fallback, status);
  } catch {
    return AiError.from(null, fallback, status); // not JSON
  }
}

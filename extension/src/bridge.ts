import { BadamiError, type ErrorCode } from "./protocol";
import { dropToken, getToken } from "./store";

/** The line to Badami. It opens when something is asked and comes back by itself after it broke. */

const HOST = "com.khalid.badami.browser";
const NORMAL = 15_000;
/** Pairing and unlocking wait for the user. Badami gives up after two minutes, so it answers first. */
const PATIENT = 130_000;

interface Waiting {
  resolve(answer: Record<string, unknown>): void;
  reject(error: BadamiError): void;
  timer: ReturnType<typeof setTimeout>;
}

type Pushed = "locked" | "unlocked" | "changed" | "unpaired" | "settings";

let port: chrome.runtime.Port | null = null;
let nextId = 1;
let retry: ReturnType<typeof setTimeout> | undefined;
let tries = 0;
const waiting = new Map<number, Waiting>();
let onPushed: (event: Pushed | "closed") => void = () => {};

export const listen = (handler: typeof onPushed) => {
  onPushed = handler;
};

let onOffer: (on: boolean) => void = () => {};

/** Badami's own switch "Offer to save logins", every time Badami tells it. */
export const listenToOffer = (handler: typeof onOffer) => {
  onOffer = handler;
};

const NOT_RUNNING = () => new BadamiError("not_running", "Badami is not open.");

function open(): chrome.runtime.Port {
  if (port) return port;
  clearTimeout(retry);
  const opened = chrome.runtime.connectNative(HOST);
  port = opened;
  let lived = false;
  opened.onMessage.addListener((message: Record<string, unknown>) => {
    if (opened !== port) return;
    tries = 0;
    lived = true;
    if (typeof message.offerToSave === "boolean") onOffer(message.offerToSave);
    if (typeof message.event === "string") {
      if (message.event === "unpaired") void dropToken().then(() => onPushed("unpaired"));
      else onPushed(message.event as Pushed);
      return;
    }
    const request = waiting.get(message.id as number);
    if (!request) return;
    waiting.delete(message.id as number);
    clearTimeout(request.timer);
    if (message.ok === true) request.resolve(message);
    else {
      const error = (message.error ?? {}) as { code?: ErrorCode; message?: string };
      request.reject(new BadamiError(error.code ?? "failed", error.message ?? "Badami could not do that."));
    }
  });
  opened.onDisconnect.addListener((closed) => {
    // Firefox puts the reason on the port, Chromium in lastError.
    const reason = chrome.runtime.lastError?.message ?? (closed as { error?: Error }).error?.message ?? "";
    if (opened !== port) return;
    port = null;
    const missing = /not found|no such native|forbidden|not allowed|disallowed/i.test(reason);
    const error = missing ? new BadamiError("not_installed", "Badami is not set up for this browser.") : NOT_RUNNING();
    for (const request of waiting.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    waiting.clear();
    // A line that never worked is no news, and telling it would make the popup ask again at once.
    if (lived) onPushed("closed");
    // While this worker lives. After it stops, the next event that needs Badami opens the line.
    if (!missing && tries < 6) retry = setTimeout(() => void getToken().then((token) => token && open()), 1000 * 2 ** tries++);
  });
  return opened;
}

export async function ask<T>(type: string, fields: Record<string, unknown> = {}): Promise<T> {
  const token = await getToken();
  const answer = await new Promise<Record<string, unknown>>((resolve, reject) => {
    const id = nextId++;
    const patient = type === "pair" || type === "unlock";
    const timer = setTimeout(
      () => {
        waiting.delete(id);
        reject(new BadamiError("failed", "Badami took too long to answer. Try again."));
      },
      patient ? PATIENT : NORMAL,
    );
    waiting.set(id, { resolve, reject, timer });
    try {
      open().postMessage({ id, ...(token ? { token } : {}), ...fields, type });
    } catch {
      waiting.delete(id);
      clearTimeout(timer);
      reject(NOT_RUNNING());
    }
  }).catch(async (error: BadamiError) => {
    if (error.code === "not_paired" && token && token === (await getToken())) await dropToken();
    throw error;
  });
  return answer as T;
}

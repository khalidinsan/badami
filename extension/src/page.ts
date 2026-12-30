import { ask } from "./bridge";
import { BadamiError, type ContentMessage, type Fields, type FillResult, type Item, type Place, type Secrets } from "./protocol";

/** What the extension knows about the pages: which frames hold login fields, and how a secret reaches one. */

export interface Frame {
  tabId: number;
  frameId: number;
  documentId?: string;
  address: string;
  /** From the browser, never from the page. Without query, because that part can hold secrets. */
  url: string;
  host: string;
  origin: string;
  fields: Fields;
}

type Sender = chrome.runtime.MessageSender;

/**
 * The address a frame really has. Null when there is none that a login could belong to.
 * The browser keeps the first address of a document in `sender`, and the present one in the tab.
 */
export async function addressOf(sender: Sender): Promise<URL | null> {
  if (sender.origin === "null") return null;
  const known = webAddress([sender.url, sender.origin]);
  if (!known || sender.frameId !== 0 || sender.tab?.id === undefined) return known;
  const now = webAddress([(await chrome.tabs.get(sender.tab.id).catch(() => undefined))?.url]);
  return now?.origin === known.origin ? now : known;
}

function webAddress(from: (string | undefined)[]): URL | null {
  for (const text of from) {
    try {
      const url = new URL(text ?? "");
      if (url.protocol !== "https:" && url.protocol !== "http:") continue;
      url.search = url.hash = url.username = url.password = "";
      return url;
    } catch {
      // about:srcdoc and friends take the origin of the page that made them.
    }
  }
  return null;
}

const runs = new Map<string, { tabId: number; frames: Frame[]; hints: Set<string> }>();
const tickets = new Map<string, { frame: Frame; secrets: Secrets }>();

export async function onFrame(message: Extract<ContentMessage, { type: "frame" }>, sender: Sender) {
  const run = runs.get(message.run);
  const url = await addressOf(sender);
  if (!run || !url || sender.tab?.id !== run.tabId || message.fields.opaque) return;
  if (sender.frameId === 0) message.frames.forEach((origin) => run.hints.add(origin));
  run.frames.push({
    tabId: run.tabId,
    frameId: sender.frameId ?? 0,
    documentId: sender.documentId,
    address: message.address,
    url: url.href,
    host: url.host,
    origin: url.origin,
    fields: message.fields,
  });
}

/** Gives the secret to the one document it was made for, once. */
export async function onTake(message: Extract<ContentMessage, { type: "take" }>, sender: Sender): Promise<Secrets | null> {
  const held = tickets.get(message.ticket);
  tickets.delete(message.ticket);
  const url = await addressOf(sender);
  if (!held || !url) return null;
  const { frame, secrets } = held;
  const same =
    sender.tab?.id === frame.tabId &&
    sender.frameId === frame.frameId &&
    sender.documentId === frame.documentId &&
    message.address === frame.address &&
    url.href === frame.url;
  return same ? secrets : null;
}

/** Goes up from a frame to the page itself and asks at every level if the frame can be seen there. */
export async function onSeen(sender: Sender): Promise<boolean> {
  const tabId = sender.tab?.id;
  let frameId = sender.frameId ?? -1;
  if (tabId === undefined) return false;
  while (frameId !== 0) {
    const answers: chrome.scripting.InjectionResult<boolean | null>[] = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: (id: number) => globalThis.badamiFill?.showsFrame(id) ?? null,
      args: [frameId],
    });
    const holder = answers.find(({ result }) => typeof result === "boolean");
    if (!holder?.result) return false;
    frameId = holder.frameId;
  }
  return true;
}

const within = <T>(ms: number, work: Promise<T>) =>
  Promise.race([work, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms))]);

export interface Look {
  /** False on pages that the browser keeps closed, like its own settings or the store. */
  reachable: boolean;
  frames: Frame[];
  hints: string[];
}

/** Looks at every frame that the user let us into. */
export async function look(tabId: number): Promise<Look> {
  const run = crypto.randomUUID();
  const target = { tabId, allFrames: true };
  const state = { tabId, frames: [] as Frame[], hints: new Set<string>() };
  runs.set(run, state);
  try {
    // A frame that never finishes loading must not hold up the others.
    await chrome.scripting.executeScript({ target, files: ["fill.js"], injectImmediately: true });
    await within(
      2500,
      chrome.scripting.executeScript({ target, func: (id: string) => globalThis.badamiFill?.scan(id), args: [run], injectImmediately: true }),
    );
  } catch {
    if (!state.frames.length) return { reachable: false, frames: [], hints: [] };
  } finally {
    runs.delete(run);
  }
  state.frames.sort((a, b) => a.frameId - b.frameId);
  return { reachable: true, frames: state.frames, hints: [...state.hints] };
}

const wantsLogin = (fields: Fields) => fields.username || fields.current || fields.code;

/** The hosts on this page that can get a login: the page itself, then frames that hold login fields. */
export async function placesOf(frames: Frame[]): Promise<Place[]> {
  const top = frames.find((frame) => frame.frameId === 0);
  const chosen: Frame[] = [];
  for (const frame of [...frames.filter((f) => wantsLogin(f.fields)), ...(top ? [top] : [])]) {
    if (!chosen.some((other) => other.host === frame.host && other.origin === frame.origin)) chosen.push(frame);
  }
  chosen.sort((a, b) => Number(b.origin === top?.origin) - Number(a.origin === top?.origin));
  return Promise.all(
    chosen.map(async (frame) => ({
      frameId: frame.frameId,
      host: frame.host,
      secure: frame.url.startsWith("https:"),
      framed: frame.origin !== top?.origin,
      fields: frame.fields,
      items: await loginsFor(frame.url),
    })),
  );
}

export const loginsFor = async (url: string) => (await ask<{ items: Item[] }>("logins", { url })).items;

/** Hands secrets to a frame. `secrets` holds only what this frame has fields for. */
async function hand(frame: Frame, secrets: Secrets): Promise<FillResult> {
  const ticket = crypto.randomUUID();
  tickets.set(ticket, { frame, secrets });
  try {
    const run = chrome.scripting.executeScript({
      target: { tabId: frame.tabId, frameIds: [frame.frameId] },
      func: (id: string) => globalThis.badamiFill?.fill(id),
      args: [ticket],
      injectImmediately: true,
    });
    const results = await within(5000, run);
    return (results?.[0]?.result as FillResult | undefined) ?? { filled: [], reason: "moved" };
  } catch {
    return { filled: [], reason: "moved" };
  } finally {
    tickets.delete(ticket);
  }
}

/** Fills one login into one frame. Badami checks once more that the login belongs to the address. */
export async function fillLogin(frame: Frame, item: Item): Promise<string> {
  const { fields } = frame;
  const secrets: Secrets = {};
  if (fields.current) {
    const login = await ask<{ username: string; password: string }>("fill", { itemId: item.id, url: frame.url });
    if (fields.username) secrets.username = login.username;
    secrets.password = login.password;
  } else if (fields.username) secrets.username = item.username ?? "";
  if (fields.code && item.hasTotp) secrets.code = (await ask<{ code: string }>("totp", { itemId: item.id, url: frame.url })).code;

  if (!secrets.username && !secrets.password && !secrets.code) {
    if (fields.code) throw new BadamiError("not_found", `${item.name} has no one-time code.`);
    if (fields.fresh) throw new BadamiError("not_found", "This page asks for a new password. Use Generate.");
    if (!wantsLogin(fields)) throw new BadamiError("not_found", `No login fields to fill on ${frame.host}.`);
    throw new BadamiError("not_found", `${item.name} has nothing for these fields.`);
  }
  return tellResult(frame, await hand(frame, secrets));
}

export async function fillFresh(frame: Frame, password: string): Promise<string> {
  return tellResult(frame, await hand(frame, { fresh: password }));
}

const NAMES: Record<keyof Secrets, string> = { username: "username", password: "password", fresh: "new password", code: "one-time code" };

function tellResult(frame: Frame, result: FillResult): string {
  if (result.filled.length) {
    const names = result.filled.map((part) => NAMES[part]);
    const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
    return `Filled the ${list} on ${frame.host}.`;
  }
  const why = {
    insecure: `Nothing filled. This form on ${frame.host} sends your password without encryption.`,
    moved: "Nothing filled. The page changed in the meantime. Try again.",
    hidden: `Nothing filled. The fields on ${frame.host} are hidden or covered.`,
    none: `No login fields to fill on ${frame.host}.`,
  };
  throw new BadamiError("failed", why[result.reason ?? "none"]);
}

export async function readForm(frame: Frame): Promise<{ username: string; password: string }> {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId: frame.tabId, frameIds: [frame.frameId] },
    func: () => globalThis.badamiFill?.read(),
  });
  return result?.result ?? { username: "", password: "" };
}

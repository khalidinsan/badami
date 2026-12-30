import { ask } from "./bridge";
import { addressOf, look, loginsFor } from "./page";
import { BadamiError, type ContentMessage, type Item, type PendingInfo } from "./protocol";
import { changeSettings, getSettings, offersToSave } from "./store";

/**
 * Logins the user just sent, until Badami is asked about them. They live here, in the memory of the
 * worker, for two minutes at most. If the worker stops, they are gone.
 */

const KEEP = 120_000;
/** A page that loaded still needs a moment to draw its login form again. */
const SETTLE = 1200;

interface Pending {
  tabId: number;
  frameId: number;
  url: string;
  host: string;
  username: string;
  password: string;
  kind: "login" | "signup" | "change";
  expiry: ReturnType<typeof setTimeout>;
  /** The login seems to have worked, so the user can be asked. */
  ready: boolean;
  answer?: { result: "new" | "changed"; itemId: string | null; name: string | null; choices: Item[] };
}

const pending = new Map<number, Pending>();
/** The name typed on the first of two steps. */
const steps = new Map<number, { username: string; until: number }>();
const looks = new Map<number, ReturnType<typeof setTimeout>>();
let onChange: (tabId: number) => void = () => {};

export const onPendingChange = (handler: typeof onChange) => {
  onChange = handler;
};

export function drop(tabId: number) {
  const held = pending.get(tabId);
  clearTimeout(looks.get(tabId));
  looks.delete(tabId);
  if (!held) return;
  clearTimeout(held.expiry);
  held.password = "";
  pending.delete(tabId);
  if (held.ready) onChange(tabId);
}

export function forgetTab(tabId: number) {
  drop(tabId);
  steps.delete(tabId);
}

/** Saving is no longer offered, so nothing that was caught may stay. */
export function dropAll() {
  for (const tabId of [...pending.keys()]) drop(tabId);
  steps.clear();
}

export const isAsking = (tabId: number) => pending.get(tabId)?.ready === true && pending.get(tabId)?.answer !== undefined;

export async function onContent(message: ContentMessage, sender: chrome.runtime.MessageSender) {
  const tabId = sender.tab?.id;
  const url = await addressOf(sender);
  if (tabId === undefined || !url) return;
  if (message.type === "stepped") {
    steps.set(tabId, { username: message.username.slice(0, 500), until: Date.now() + KEEP });
  } else if (message.type === "submitted") {
    const step = steps.get(tabId);
    const username = message.username || (step && step.until > Date.now() ? step.username : "");
    drop(tabId);
    const held: Pending = {
      tabId,
      frameId: sender.frameId ?? 0,
      url: url.href,
      host: url.host,
      username: username.slice(0, 500),
      password: message.password,
      kind: message.kind,
      expiry: setTimeout(() => drop(tabId), KEEP),
      ready: false,
    };
    pending.set(tabId, held);
    const settings = await getSettings();
    if (!(await offersToSave()) || settings.neverSave.includes(held.host) || !held.password || held.password.length > 4096) {
      if (pending.get(tabId) === held) drop(tabId);
      return;
    }
    // A frame can close without a word after a login, so look by ourselves too.
    if (held.frameId !== 0) lookLater(held, 4000);
  } else if (message.type === "rejected") {
    if (pending.get(tabId)?.host === url.host) drop(tabId);
  } else if (message.type === "left") {
    const held = pending.get(tabId);
    if (held && held.host === url.host) await settle(held);
  }
}

/** The tab finished loading. If it shows a password field again, the password was wrong. */
export function onLoaded(tabId: number) {
  const held = pending.get(tabId);
  if (held && !held.ready) lookLater(held, SETTLE);
}

function lookLater(held: Pending, wait: number) {
  clearTimeout(looks.get(held.tabId));
  looks.set(
    held.tabId,
    setTimeout(async () => {
      if (pending.get(held.tabId) !== held || held.ready) return;
      const { reachable, frames } = await look(held.tabId);
      if (pending.get(held.tabId) !== held || held.ready || !reachable) return;
      // A form to change the password often comes back, empty, when it worked.
      const again = frames.some(({ fields }) => {
        if (held.kind === "change") return fields.kind === "change" && fields.refused;
        return held.kind === "login" ? fields.current : fields.kind === "signup";
      });
      if (again) drop(held.tabId);
      else await settle(held);
    }, wait),
  );
}

async function settle(held: Pending) {
  held.ready = true;
  steps.delete(held.tabId);
  await check(held);
}

async function check(held: Pending) {
  try {
    const same = await compare(held);
    if (pending.get(held.tabId) !== held) return;
    if (same) drop(held.tabId);
    else onChange(held.tabId);
  } catch (error) {
    // Locked or closed: the question waits until Badami can answer, or the two minutes are over.
    if (error instanceof BadamiError && error.code !== "locked" && error.code !== "not_running") drop(held.tabId);
  }
}

async function compare(held: Pending): Promise<boolean> {
  type Answer = { result: "new" | "changed" | "same"; itemId?: string; name?: string };
  const { url, username, password } = held;
  const answer = await ask<Answer>("checkLogin", { url, username, password });
  if (answer.result === "same") return true;
  const choices = !username && !answer.itemId ? await loginsFor(url) : [];
  held.answer = { result: answer.result, itemId: answer.itemId ?? null, name: answer.name ?? null, choices };
  return false;
}

/** Badami can answer again. */
export async function recheck() {
  for (const held of [...pending.values()]) if (held.ready && !held.answer) await check(held);
}

export function infoFor(tabId: number): PendingInfo | null {
  const held = pending.get(tabId);
  if (!held?.ready) return null;
  return {
    host: held.host,
    username: held.username,
    result: held.answer?.result ?? "unknown",
    name: held.answer?.name ?? null,
    choices: held.answer?.choices ?? [],
  };
}

/** `itemId` is the login the user picked when the page did not say whose password it is. */
export async function save(tabId: number, itemId: string | null, name: string, username: string) {
  const held = pending.get(tabId);
  if (!held?.answer) throw new BadamiError("not_found", "This login is no longer here. Log in again to save it.");
  const allowed = held.answer.itemId ?? (held.answer.choices.some((item) => item.id === itemId) ? itemId : null);
  // An update changes the password only. Badami keeps the old one in the history.
  await ask("save", {
    ...(allowed ? { itemId: allowed } : {}),
    name: allowed ? "" : name.trim().slice(0, 200) || held.host,
    username: allowed ? "" : username.trim().slice(0, 500),
    password: held.password,
    url: held.url,
  });
  if (pending.get(tabId) === held) drop(tabId);
}

export async function skip(tabId: number, never: boolean) {
  const held = pending.get(tabId);
  if (held && never) {
    const { neverSave } = await getSettings();
    if (!neverSave.includes(held.host)) await changeSettings({ neverSave: [...neverSave, held.host].sort() });
  }
  drop(tabId);
}

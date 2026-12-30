import type { Fields, FillReason, FillResult, Secrets } from "../protocol";
import { all, find, focusedElement, formOf, showsRefusal, type Found } from "./fields";
import { bringIntoView, frameVisible, showsFrame, usable } from "./visible";

/**
 * Runs in a page only after the user asked for it. Lives in the isolated world, so the page can't
 * call it, and asks the extension for the secret itself, so the browser vouches for the address.
 */

const look = (): Found => find(document, usable, focusedElement());

const fieldsOf = (found: Found): Fields => ({
  kind: found.kind,
  username: !!found.username,
  current: !!found.current,
  fresh: found.fresh.length > 0,
  code: found.code.length > 0,
  refused: showsRefusal(found),
  opaque: self.origin === "null",
});

/** Hosts of frames that this script may not have reached. Only a hint: nothing is filled because of it. */
function frameOrigins(): string[] {
  const origins = new Set<string>();
  for (const frame of all(HTMLIFrameElement)) {
    try {
      const url = new URL(frame.src);
      if (/^https?:$/.test(url.protocol) && url.origin !== location.origin) origins.add(url.origin);
    } catch {
      // No address, or not a web page.
    }
  }
  return [...origins].slice(0, 8);
}

/** The password would travel unencrypted although the page itself is safe. */
function sendsInsecurely(input: HTMLInputElement): boolean {
  const form = formOf(input);
  if (location.protocol !== "https:" || !form) return false;
  // Attributes, because an input named "action" hides the property.
  const targets = [form, ...form.querySelectorAll("[formaction]")].map((el) => el.getAttribute(el === form ? "action" : "formaction"));
  return targets.some((target) => {
    if (!target) return false;
    try {
      return new URL(target, document.baseURI).protocol === "http:";
    } catch {
      return false;
    }
  });
}

function put(input: HTMLInputElement, value: string): boolean {
  if (!usable(input)) return false;
  input.focus();
  // Handlers of the page ran just now.
  if (!usable(input)) return false;
  input.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, composed: true }));
  input.value = value;
  input.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertReplacementText" }));
  input.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, composed: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  return input.value === value;
}

function putCode(boxes: HTMLInputElement[], code: string): boolean {
  if (boxes.length === 1) return put(boxes[0], code);
  if (boxes.length !== code.length) return false;
  return boxes.map((box, index) => put(box, code[index])).every(Boolean);
}

async function fill(ticket: string): Promise<FillResult> {
  globalThis.badamiInline?.closeMenu();
  const empty = (reason: FillReason): FillResult => ({ filled: [], reason });
  const before = look();
  const targets = [before.username, before.current, ...before.fresh, ...before.code].filter((el) => !!el);
  if (!targets.length) return empty("none");
  if (targets.some(sendsInsecurely)) return empty("insecure");
  const main = before.current ?? targets[0];
  bringIntoView(main);
  if (!(await frameVisible(main))) return empty("hidden");

  const address = location.href;
  const secrets: Secrets | null = await chrome.runtime.sendMessage({ type: "take", ticket, address });
  if (!secrets || location.href !== address) return empty("moved");

  // The page had time to change since the first look.
  const found = look();
  const filled: FillResult["filled"] = [];
  const here = () => location.href === address;
  if (secrets.username && found.username && here() && put(found.username, secrets.username)) filled.push("username");
  if (secrets.password && found.current && here() && !sendsInsecurely(found.current) && put(found.current, secrets.password)) filled.push("password");
  if (secrets.fresh) {
    const fresh = secrets.fresh;
    const done = found.fresh.filter((input) => here() && !sendsInsecurely(input) && put(input, fresh));
    if (done.length) filled.push("fresh");
  }
  if (secrets.code && found.code.length && here() && putCode(found.code, secrets.code)) filled.push("code");
  return filled.length ? { filled } : empty("hidden");
}

/** What the user typed, for "New login" in the popup. */
function read() {
  const found = look();
  const password = found.current ?? found.fresh[0];
  const username = found.username ?? (password ? all(HTMLInputElement).find((input) => input.type === "email" && input.value) : undefined);
  return { username: username?.value ?? "", password: (found.fresh[0] ?? password)?.value ?? "" };
}

const api = {
  scan: (run: string) => chrome.runtime.sendMessage({ type: "frame", run, address: location.href, fields: fieldsOf(look()), frames: frameOrigins() }),
  fill,
  read,
  showsFrame,
};

declare global {
  // eslint-disable-next-line no-var
  var badamiFill: typeof api | undefined;
}
globalThis.badamiFill = api;

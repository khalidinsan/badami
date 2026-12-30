import { STOP_WATCHING, type ContentMessage } from "../protocol";
import { find, focusedElement, formOf, parentOf, showsRefusal } from "./fields";
import { usable } from "./visible";

/**
 * Notices a login that the user sends. Only runs on pages while "Offer to save logins" is on.
 * It hands the password to the extension and forgets it. It never puts anything into the page.
 */

const NOT_SENDING = /\b(cancel|close|show|hide|forgot|reset|back|help|batal|tutup|lupa|kembali|tampilkan|sembunyikan)\b/i;
const POLL = 400;
const GIVE_UP = 20_000;

let watching: ReturnType<typeof setInterval> | undefined;

function tell(message: ContentMessage) {
  try {
    chrome.runtime.sendMessage(message).catch(() => {});
  } catch {
    // The extension was updated or removed. The next page load has a fresh script.
    stop();
  }
}

/** Single page apps don't load a new page, so the form going away is the sign of success. */
function follow(field: HTMLInputElement, kind: "login" | "signup" | "change") {
  clearInterval(watching);
  const started = Date.now();
  let gone = 0;
  let wrong = 0;
  watching = setInterval(() => {
    const found = find(document, usable);
    const still = found.current ?? found.fresh[0];
    gone = still ? 0 : gone + 1;
    wrong = showsRefusal(found) ? wrong + 1 : 0;
    const emptied = still === field && !field.value && Date.now() - started > 2500;
    // A form to change the password often stays, empty, when it worked. A login form does not.
    if (gone === 3 || (emptied && !wrong && kind === "change")) {
      tell({ type: "left" });
      clearInterval(watching);
    } else if (wrong === 2 || emptied) {
      tell({ type: "rejected" });
      clearInterval(watching);
    } else if (Date.now() - started > GIVE_UP) clearInterval(watching);
  }, POLL);
}

function sending(within: Element | null) {
  const found = find(document, usable, within instanceof HTMLInputElement ? within : focusedElement());
  const password = found.fresh[0] ?? found.current;
  const username = found.username?.value.trim() ?? "";
  if (!password) {
    if (username && found.kind === "username") tell({ type: "stepped", username });
    return;
  }
  if (!password.value) return;
  const kind = found.kind === "change" || found.kind === "signup" ? found.kind : "login";
  tell({ type: "submitted", kind, username, password: password.value });
  follow(password, kind);
}

function buttonIn(path: EventTarget[]): HTMLElement | undefined {
  return path
    .slice(0, 6)
    .find(
      (el): el is HTMLElement =>
        el instanceof HTMLElement &&
        (el.matches('button, input[type="submit"], input[type="button"], input[type="image"], a, [role="button"]') ||
          (!(el instanceof HTMLInputElement) && el !== document.body && getComputedStyle(el).cursor === "pointer" && el.localName !== "label")),
    );
}

/** Does this button belong to the same form, or the same part of the page, as the fields? */
function belongs(button: Element): boolean {
  const found = find(document, usable, focusedElement());
  const field = found.current ?? found.fresh[0] ?? found.username;
  if (!field) return false;
  const form = formOf(field);
  if (form) return form.contains(button) || (button as HTMLButtonElement).form === form || !!parentsOf(button).includes(form);
  let shared = parentOf(field);
  for (let steps = 0; shared && steps < 6; steps++, shared = parentOf(shared)) {
    if (parentsOf(button).includes(shared)) return shared !== document.body || document.querySelectorAll("button").length < 5;
  }
  return false;
}

function parentsOf(el: Element): Element[] {
  const parents: Element[] = [];
  for (let up = parentOf(el); up; up = parentOf(up)) parents.push(up);
  return parents;
}

function onSubmit(event: Event) {
  if (event.isTrusted) sending(event.target as Element);
}

function onClick(event: MouseEvent) {
  if (!event.isTrusted) return;
  const button = buttonIn(event.composedPath());
  if (!button) return;
  const label = `${button.textContent} ${button.getAttribute("aria-label") ?? ""} ${(button as HTMLInputElement).value ?? ""}`.slice(0, 200);
  if (!NOT_SENDING.test(label) && belongs(button)) sending(button);
}

function onKey(event: KeyboardEvent) {
  const target = event.composedPath()[0];
  if (event.isTrusted && event.key === "Enter" && target instanceof HTMLInputElement) sending(target);
}

function onMessage(message: unknown) {
  if (message === STOP_WATCHING) stop();
}

function stop() {
  // So that the script can start again in this page
  globalThis.badamiWatch = false;
  clearInterval(watching);
  removeEventListener("submit", onSubmit, true);
  removeEventListener("click", onClick, true);
  removeEventListener("keydown", onKey, true);
  try {
    chrome.runtime.onMessage.removeListener(onMessage);
  } catch {
    // The extension is gone, and its listener with it.
  }
}

declare global {
  // eslint-disable-next-line no-var
  var badamiWatch: boolean | undefined;
}
if (!globalThis.badamiWatch) {
  globalThis.badamiWatch = true;
  addEventListener("submit", onSubmit, true);
  addEventListener("click", onClick, true);
  addEventListener("keydown", onKey, true);
  chrome.runtime.onMessage.addListener(onMessage);
}

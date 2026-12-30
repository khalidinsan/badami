import logo from "../../icons/32.png";
import { STOP_FIELDS, type ContentMessage, type FieldKind, type MenuMessage } from "../protocol";
import { find, focusedElement, parentOf } from "./fields";
import { usable } from "./visible";

/**
 * Puts a small Badami button into the login field under the mouse, and opens the menu under it. The menu is
 * a page of the extension in a frame, so the website can't read which logins there are. Nothing here knows a login.
 */

const SIZE = 22;
const GAP = 8;
const LAYER = "2147483647";

interface Mark {
  input: HTMLInputElement;
  kind: FieldKind;
  host: HTMLElement;
  button: HTMLElement;
}
interface Menu {
  mark: Mark;
  host: HTMLElement;
  frame: HTMLIFrameElement;
  height: number;
}

let marks: Mark[] = [];
let menu: Menu | null = null;
let opening = false;
/** Where the mouse is. A label can lie over a field, so this is compared with the place of the field. */
let pointer: { x: number; y: number } | null = null;
let scanTimer: ReturnType<typeof setTimeout> | undefined;
let lastCost = 0;

const style = (el: HTMLElement, rules: Record<string, string>) => {
  for (const [name, value] of Object.entries(rules)) el.style.setProperty(name, value, "important");
};

/** Everything outside an open dialog can't be clicked, so what belongs to a field in one goes there too. */
function layerOf(input: HTMLInputElement): Element {
  for (let up = parentOf(input); up; up = parentOf(up)) if (up.matches("dialog:modal, :popover-open")) return up;
  return document.documentElement;
}

/** An element of no size in the top left corner. What it holds is out of reach for scripts of the page. */
function hostFor(input: HTMLInputElement, child: HTMLElement): HTMLElement {
  const host = document.createElement("div");
  style(host, { all: "initial", position: "fixed", left: "0", top: "0", width: "0", height: "0", "z-index": LAYER });
  host.attachShadow({ mode: "closed" }).append(child);
  layerOf(input).append(host);
  return host;
}

function drawLogo(canvas: HTMLCanvasElement) {
  canvas.width = canvas.height = 32;
  void createImageBitmap(new Blob([logo], { type: "image/png" })).then((image) => canvas.getContext("2d")?.drawImage(image, 0, 0));
}

function addMark(input: HTMLInputElement, kind: FieldKind): Mark {
  const button = document.createElement("div");
  button.title = "Badami";
  const picture = document.createElement("canvas");
  drawLogo(picture);
  style(picture, { width: "16px", height: "16px", display: "block" });
  style(button, {
    position: "absolute", width: `${SIZE}px`, height: `${SIZE}px`, display: "none", "align-items": "center", "justify-content": "center",
    "border-radius": "7px", cursor: "pointer", opacity: ".85", transition: "background-color .15s, opacity .15s",
  });
  button.append(picture);
  const mark: Mark = { input, kind, host: hostFor(input, button), button };
  const light = (on: boolean) => style(button, { "background-color": on ? "rgba(44,104,255,.16)" : "transparent", opacity: on ? "1" : ".85" });
  button.addEventListener("pointerenter", () => light(true));
  button.addEventListener("pointerleave", () => light(false));
  // The field keeps the focus, and the page does not take this for a click beside its dialog.
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
    button.addEventListener(type, (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
  }
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    if (event.isTrusted) void openMenu(mark);
  });
  return mark;
}

/** Puts the button at the end of the field, beside what the page itself has there. */
function placeMark(mark: Mark) {
  const { input, host, button } = mark;
  const box = input.getBoundingClientRect();
  const hovered = pointer && pointer.x >= box.left && pointer.x <= box.right && pointer.y >= box.top && pointer.y <= box.bottom;
  if (!hovered && menu?.mark !== mark) return style(button, { display: "none" });
  const y = box.top + box.height / 2;
  let x = box.right - GAP - SIZE;
  const root = input.getRootNode() as Document | ShadowRoot;
  style(button, { "pointer-events": "none" });
  const free = (at: number) => root.elementFromPoint(at + SIZE / 2, y) === input;
  const inView = y > 0 && y < innerHeight && box.right > 0 && x < innerWidth;
  let shown = inView && input.isConnected;
  if (shown && !free(x)) {
    const other = [1, 2, 3].map((step) => x - step * (SIZE + 4)).find((at) => at > box.left + box.width / 3 && free(at));
    if (other !== undefined) x = other;
    // A label can lie over a field. A field that is scrolled out of its box is not there at all.
    else shown = usable(input);
  }
  const start = host.getBoundingClientRect();
  style(button, {
    display: shown ? "flex" : "none", "pointer-events": "auto",
    left: `${x - start.left}px`, top: `${y - SIZE / 2 - start.top}px`,
  });
}

function placeMenu({ mark, host, frame, height }: Menu) {
  const box = mark.input.getBoundingClientRect();
  const start = host.getBoundingClientRect();
  const width = Math.min(Math.max(box.width, 280), 360, innerWidth - 2 * GAP);
  const left = Math.max(GAP, Math.min(box.left, innerWidth - width - GAP));
  const below = innerHeight - box.bottom;
  const above = below < height + 2 * GAP && box.top > below;
  style(frame, {
    width: `${width}px`, height: `${height}px`, left: `${left - start.left}px`,
    top: `${(above ? box.top - height - 6 : box.bottom + 6) - start.top}px`,
  });
}

function place() {
  marks.forEach(placeMark);
  if (menu) {
    if (menu.mark.input.isConnected) placeMenu(menu);
    else closeMenu();
  }
}

let placing = 0;
const placeSoon = () => {
  placing ||= requestAnimationFrame(() => {
    placing = 0;
    place();
  });
};

function scan() {
  scanTimer = undefined;
  if (document.hidden) return;
  const started = performance.now();
  const found = find(document, usable, focusedElement());
  const wanted = new Map<HTMLInputElement, FieldKind>();
  if (found.username) wanted.set(found.username, "login");
  if (found.current) wanted.set(found.current, "login");
  if (found.fresh[0]) wanted.set(found.fresh[0], "fresh");
  if (found.code.length === 1) wanted.set(found.code[0], "code");
  for (const input of [...wanted.keys()]) {
    const { width, height } = input.getBoundingClientRect();
    if (width < 80 || height < 18) wanted.delete(input);
  }
  marks = marks.filter((mark) => {
    const stays = (wanted.get(mark.input) === mark.kind || mark === menu?.mark) && mark.host.isConnected;
    if (stays) wanted.delete(mark.input);
    else mark.host.remove();
    return stays;
  });
  for (const [input, kind] of wanted) marks.push(addMark(input, kind));
  place();
  lastCost = performance.now() - started;
}

/** On pages that never stand still, looking takes a twentieth of the time at most. */
const scanSoon = () => {
  scanTimer ??= setTimeout(scan, Math.max(250, lastCost * 20));
};

async function openMenu(mark: Mark) {
  const same = menu?.mark === mark;
  closeMenu();
  if (same || opening) return;
  opening = true;
  try {
    const token: string | null = await chrome.runtime.sendMessage({ type: "menu", kind: mark.kind } satisfies ContentMessage);
    if (!token || !mark.input.isConnected) return;
    const frame = document.createElement("iframe");
    frame.title = "Badami";
    // The browser changes this address all the time, so that websites can't use it to look for Badami.
    frame.src = chrome.runtime.getURL("menu.html");
    style(frame, { position: "absolute", border: "0", margin: "0", "border-radius": "16px", "box-shadow": "0 12px 40px rgba(12,26,66,.28), 0 0 0 1px rgba(12,26,66,.1)" });
    // Only the frame hears this. The page has no way to it, so a copy of the menu in the page stays empty.
    frame.addEventListener("load", () => {
      frame.contentWindow?.postMessage(token, `chrome-extension://${chrome.runtime.id}`);
      frame.focus();
    }, { once: true });
    menu = { mark, host: hostFor(mark.input, frame), frame, height: 128 };
    place();
  } catch {
    // The extension was updated or removed. The next page load has a fresh script.
    stop();
  } finally {
    opening = false;
  }
}

function closeMenu() {
  if (!menu) return;
  menu.host.remove();
  menu = null;
  placeSoon();
}

function onMove(event: PointerEvent) {
  pointer = { x: event.clientX, y: event.clientY };
  if (marks.length) placeSoon();
}

/** The mouse left the page. */
function onOut(event: PointerEvent) {
  if (event.relatedTarget) return;
  pointer = null;
  placeSoon();
}

function onPointer(event: Event) {
  if (menu && !event.composedPath().includes(menu.host) && !event.composedPath().includes(menu.mark.host)) closeMenu();
}

function onKey(event: KeyboardEvent) {
  if (!menu || !event.isTrusted) return;
  // Escape closes the menu first, and the dialog of the page only after that.
  if (event.key === "Escape") event.stopImmediatePropagation();
  closeMenu();
}

function onMessage(message: MenuMessage | string) {
  if (message === STOP_FIELDS) return stop();
  if (typeof message !== "object" || !menu) return;
  if (message.type === "menuSize") {
    menu.height = Math.min(Math.max(message.height, 40), 420);
    placeMenu(menu);
  } else if (message.type === "menuClose") {
    const { input } = menu.mark;
    closeMenu();
    input.focus();
  }
}

const changes = new MutationObserver(() => {
  placeSoon();
  scanSoon();
});
const MOVES = ["scroll", "resize", "transitionend", "animationend", "load"];

function stop() {
  globalThis.badamiInline = undefined;
  clearTimeout(scanTimer);
  changes.disconnect();
  closeMenu();
  marks.forEach(({ host }) => host.remove());
  marks = [];
  MOVES.forEach((type) => removeEventListener(type, placeSoon, true));
  removeEventListener("focusin", scanSoon, true);
  removeEventListener("pointermove", onMove, true);
  removeEventListener("pointerout", onOut, true);
  removeEventListener("pointerdown", onPointer, true);
  removeEventListener("keydown", onKey, true);
  document.removeEventListener("visibilitychange", scanSoon);
  try {
    chrome.runtime.onMessage.removeListener(onMessage);
  } catch {
    // The extension is gone, and its listener with it.
  }
}

declare global {
  // eslint-disable-next-line no-var
  var badamiInline: { closeMenu(): void } | undefined;
}
if (!globalThis.badamiInline) {
  globalThis.badamiInline = { closeMenu };
  changes.observe(document, { childList: true, subtree: true, attributeFilter: ["class", "style", "hidden", "type", "disabled", "readonly", "open"] });
  MOVES.forEach((type) => addEventListener(type, placeSoon, { capture: true, passive: true }));
  addEventListener("focusin", scanSoon, true);
  addEventListener("pointermove", onMove, { capture: true, passive: true });
  addEventListener("pointerout", onOut, { capture: true, passive: true });
  addEventListener("pointerdown", onPointer, true);
  addEventListener("keydown", onKey, true);
  document.addEventListener("visibilitychange", scanSoon);
  chrome.runtime.onMessage.addListener(onMessage);
  scan();
}

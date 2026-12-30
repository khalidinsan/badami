import type { MenuRequest, MenuState, PopupReply } from "../protocol";
import { h, icon, type IconName } from "../popup/dom";

/**
 * The menu under a login field. It lives in a frame inside a website, and the website can move, cover, or
 * fade that frame. So a row only gives out a login after the browser has said that it can really be seen.
 */

const STEADY = 400;
/** The browser tells about a change up to 100 ms late. */
const LATE = 150;

const main = document.getElementById("menu")!;
let token = "";
let drawn = "";
/** Something was chosen, so the menu is about to close. */
let chosen = false;
/** Since when each row can be seen, without a break. */
const seenSince = new Map<Element, number>();

const watcher = new IntersectionObserver(
  (entries) => {
    for (const entry of entries as (IntersectionObserverEntry & { isVisible?: boolean })[]) {
      const seen = entry.isIntersecting && entry.intersectionRatio >= 0.5 && entry.isVisible === true;
      if (!seen) seenSince.delete(entry.target);
      else if (!seenSince.has(entry.target)) seenSince.set(entry.target, performance.now());
    }
  },
  { threshold: [0, 0.5, 1], trackVisibility: true, delay: 100 } as IntersectionObserverInit,
);

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function reallySeen(row: Element): Promise<boolean> {
  const since = seenSince.get(row);
  if (since === undefined) return false;
  await wait(Math.max(LATE, since + STEADY - performance.now()));
  return seenSince.get(row) === since;
}

async function send<T>(request: MenuRequest): Promise<T> {
  const reply = (await chrome.runtime.sendMessage(request)) as PopupReply<T>;
  if (!reply.ok) throw new Error(reply.message);
  return reply.value;
}

const tell = (request: MenuRequest) => void send(request).catch(() => {});

interface Row {
  title: string;
  sub: string;
  picture: IconName;
  /** Nothing to click without it. */
  request?: MenuRequest;
  /** Puts something secret into the page. */
  fills?: boolean;
}

function draw({ title, sub, picture, request, fills }: Row): HTMLElement {
  const inside = [h("span", { class: "tile" }, icon(picture)), h("span", { class: "names" }, h("span", { class: "name" }, title), h("span", { class: "sub" }, sub))];
  if (!request) return h("div", { class: "row", role: "status" }, ...inside);
  const row = h("button", { type: "button", class: "row" }, ...inside);
  row.addEventListener("click", async (event) => {
    if (!event.isTrusted || chosen) return;
    chosen = true;
    // The popup of the browser is out of reach for the page, so the user can choose there instead.
    tell(!fills || (await reallySeen(row)) ? request : { type: "menuBrowse", token });
  });
  return row;
}

const BROWSE = (): Row => ({ title: "Browse logins", sub: "Search everything in Badami", picture: "search", request: { type: "menuBrowse", token } });

function rowsFor(state: MenuState): { logins: Row[]; more: Row[] } {
  switch (state.connection) {
    case "locked":
      return {
        logins: [],
        more: state.unlocking
          ? [{ title: "Unlock Badami", sub: "Waiting for you in Badami", picture: "lock" }]
          : [{ title: "Unlock Badami", sub: "Your logins show up here after that", picture: "lock", request: { type: "menuUnlock", token } }],
      };
    case "not_running":
      return { logins: [], more: [{ title: "Badami is not open", sub: "Open it, and your logins show up here", picture: "open" }] };
    case "ready":
      return {
        logins: state.items.map((item) => ({
          title: item.name,
          sub: item.username || "No username",
          picture: state.kind === "code" ? "clock" : "globe",
          request: { type: "menuFill", token, itemId: item.id },
          fills: true,
        })),
        more: [
          ...(state.kind === "fresh"
            ? [{ title: "Make a strong password", sub: "Fills it in for you", picture: "sparkles", request: { type: "menuGenerate", token }, fills: true } satisfies Row]
            : []),
          { title: "Create a new login", sub: `For ${state.host}`, picture: "plus", request: { type: "menuNew", token } },
          BROWSE(),
        ],
      };
    default:
      return { logins: [], more: [{ title: "Connect to Badami", sub: "Set up this browser first", picture: "open", request: { type: "menuBrowse", token } }] };
  }
}

async function load() {
  const state = await send<MenuState>({ type: "menuState", token });
  // Drawing again would take a row away from under the mouse.
  if (JSON.stringify(state) === drawn) return state;
  drawn = JSON.stringify(state);
  chosen = false;
  const { logins, more } = rowsFor(state);
  watcher.disconnect();
  seenSince.clear();
  const list = logins.length && h("div", { class: "logins" }, ...logins.map(draw));
  main.replaceChildren(...(list ? [list] : []), h("div", { class: "more" }, ...more.map(draw)));
  for (const row of rows()) watcher.observe(row);
  rows()[0]?.focus({ preventScroll: true });
  return state;
}

const rows = () => [...main.querySelectorAll<HTMLButtonElement>("button.row")];

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") tell({ type: "menuClose", token });
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  const all = rows();
  const at = all.indexOf(document.activeElement as HTMLButtonElement);
  all[(at + (event.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
});

async function start() {
  try {
    await load();
  } catch {
    tell({ type: "menuClose", token });
    return;
  }
  new ResizeObserver(() => tell({ type: "menuSize", token, height: main.offsetHeight })).observe(main);
  chrome.runtime.connect({ name: "menu" }).onMessage.addListener(() => void load().catch(() => {}));
  // Badami can't say that it is back.
  setInterval(() => drawn.includes('"not_running"') && void load().catch(() => {}), 1500);
}

// Only the script of the extension in this page knows the word that opens the menu.
addEventListener("message", (event) => {
  if (token || event.source !== window.parent || typeof event.data !== "string") return;
  token = event.data;
  void start();
});

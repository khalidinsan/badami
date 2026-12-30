import { ask, listen, listenToOffer } from "./bridge";
import { closeMenu, dropMenus, menuOf, openMenu, tellPage } from "./menus";
import { fillFresh, fillLogin, look, loginsFor, onFrame, onSeen, onTake, placesOf, readForm, type Frame } from "./page";
import {
  BadamiError,
  STOP_FIELDS,
  STOP_WATCHING,
  type ContentMessage,
  type GeneratorOptions,
  type Item,
  type MenuRequest,
  type MenuState,
  type PopupReply,
  type PopupRequest,
  type PopupState,
} from "./protocol";
import * as saves from "./saves";
import { appOffersToSave, changeSettings, dropToken, getSettings, getToken, hasSiteAccess, offersToSave, setAppOffersToSave, setToken } from "./store";

const HOME = chrome.runtime.getURL("");
const MENU = `${HOME}menu.html`;
/** Set by the build. */
declare const FIREFOX: boolean;
const PICKED_FOR = 300_000;

const popups = new Set<chrome.runtime.Port>();
const menuPorts = new Set<chrome.runtime.Port>();
/** Tabs whose popup opens on the form for a new login. */
const startsWithNew = new Set<number>();
/** What to tell in the popup that opens next, per tab. */
const notices = new Map<number, string>();
/** The login the user chose in a tab, so the second step of a login needs no second choice. */
const picked = new Map<number, { itemId: string; until: number }>();
let pairing: { code: string } | null = null;
let unlocking = false;
let problem: { code: string; message: string } | null = null;

const refresh = () => [...popups, ...menuPorts].forEach((port) => port.postMessage("refresh"));
const wordsOf = (error: unknown) => (error instanceof Error ? error.message : "That did not work. Try again.");

function browserName(): string {
  const agent = navigator.userAgent;
  if (agent.includes("Firefox/")) return "Firefox";
  if (agent.includes("Edg/")) return "Edge";
  if (agent.includes("OPR/")) return "Opera";
  if (agent.includes("Vivaldi")) return "Vivaldi";
  const brands = (navigator as Navigator & { userAgentData?: { brands: { brand: string }[] } }).userAgentData?.brands ?? [];
  if (brands.some(({ brand }) => brand === "Brave")) return "Brave";
  return brands.some(({ brand }) => brand === "Google Chrome") ? "Chrome" : "Chromium";
}

// The mark on the toolbar icon

async function mark(tabId: number) {
  if (saves.isAsking(tabId)) {
    await paint(tabId, "+", "#8f4f16", "Save this login?");
    return;
  }
  let count = 0;
  const { showCount } = await getSettings();
  const url = showCount ? await tabAddress(tabId) : undefined;
  if (url && (await getToken())) count = (await loginsFor(url).catch(() => [])).length;
  if (saves.isAsking(tabId)) return;
  await paint(tabId, count ? String(Math.min(count, 99)) : "", "#1648d6", "Badami");
}

async function paint(tabId: number, text: string, color: string, title: string) {
  // The tab may be closed by now.
  await Promise.all([
    chrome.action.setBadgeText({ tabId, text }),
    chrome.action.setBadgeBackgroundColor({ tabId, color }),
    chrome.action.setBadgeTextColor({ tabId, color: "#ffffff" }),
    chrome.action.setTitle({ tabId, title }),
  ]).catch(() => {});
}

async function markActiveTabs() {
  for (const tab of await chrome.tabs.query({ active: true })) if (tab.id !== undefined) await mark(tab.id);
}

saves.onPendingChange((tabId) => {
  void mark(tabId);
  refresh();
});
chrome.tabs.onActivated.addListener(({ tabId }) => void mark(tabId));
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.status === "complete") saves.onLoaded(tabId);
  if (change.status === "loading") {
    notices.delete(tabId);
    startsWithNew.delete(tabId);
    dropMenus(tabId);
  }
  if (tab.active && (change.status === "complete" || change.url)) void mark(tabId);
});
chrome.tabs.onRemoved.addListener((tabId) => {
  saves.forgetTab(tabId);
  notices.delete(tabId);
  picked.delete(tabId);
  startsWithNew.delete(tabId);
  dropMenus(tabId);
});

listen((event) => {
  if (event === "unlocked" || event === "changed") void saves.recheck();
  if (event === "locked" || event === "unpaired") picked.clear();
  // Also the first words on a new line, and the switch may have changed while there was none.
  if (event === "locked" || event === "unlocked") askForOffer();
  void markActiveTabs();
  refresh();
});

// Scripts on every page, only while the user wants what they do

/** One after the other: registering twice is an error, and the last wish has to win. */
let applying: Promise<void> = Promise.resolve();
const applyScripts = () => (applying = applying.then(updateScripts).catch((error) => console.error(error)));

/** The button needs the browser to say if the menu can really be seen, and Firefox does not. */
const showsInFields = async () => !FIREFOX && (await getSettings()).showInFields;

async function updateScripts() {
  const access = await hasSiteAccess();
  const offered = await offersToSave();
  await updateScript("watch", offered && access, STOP_WATCHING, true);
  await updateScript("inline", (await showsInFields()) && access, STOP_FIELDS, false);
  if (!offered) saves.dropAll();
}

async function updateScript(id: "watch" | "inline", wanted: boolean, stop: string, allFrames: boolean) {
  const [there] = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
  if (wanted && !there) {
    await chrome.scripting.registerContentScripts([
      { id, js: [`${id}.js`], matches: ["https://*/*", "http://*/*"], allFrames, runAt: "document_idle" },
    ]);
  } else if (!wanted && there) await chrome.scripting.unregisterContentScripts({ ids: [id] });
  // Pages that are open keep their script otherwise.
  if (!wanted) for (const { id: tabId } of await chrome.tabs.query({})) if (tabId !== undefined) chrome.tabs.sendMessage(tabId, stop).catch(() => {});
}

listenToOffer(async (on) => {
  if (on === (await appOffersToSave())) return;
  await setAppOffersToSave(on);
  await applyScripts();
  refresh();
});

/** The answer goes to `listenToOffer`. Without one, the last answer stays. */
const askForOffer = () => void getToken().then((token) => token && ask("status")).catch(() => {});

chrome.permissions.onAdded.addListener(() => void applyScripts().then(markActiveTabs).then(refresh));
chrome.permissions.onRemoved.addListener(() => void applyScripts().then(refresh));

// Filling

const wantsLogin = ({ fields }: Frame) => fields.username || fields.current || fields.code;

async function sayInPopup(tabId: number, text: string) {
  notices.set(tabId, text);
  try {
    await chrome.action.openPopup();
  } catch {
    // Some browsers refuse without a click on the icon. The mark says that there is something to read.
    await paint(tabId, "…", "#8f4f16", text);
  }
}

/** From the keyboard or the page's own menu: fill if there is no doubt, otherwise let the user choose. */
async function fillNow(tabId: number, frameId?: number) {
  try {
    const { reachable, frames } = await look(tabId);
    if (!reachable) return await sayInPopup(tabId, "The browser does not let extensions fill on this page.");
    const wanting = frames.filter((frame) => wantsLogin(frame) && (frameId === undefined || frame.frameId === frameId));
    if (!wanting.length) return await sayInPopup(tabId, "No login fields found on this page.");
    const matches: { frame: Frame; item: Item }[] = [];
    for (const frame of wanting) {
      for (const item of await loginsFor(frame.url)) {
        if (!matches.some((other) => other.item.id === item.id)) matches.push({ frame, item });
      }
    }
    const last = picked.get(tabId);
    const again = last && last.until > Date.now() ? matches.find(({ item }) => item.id === last.itemId) : undefined;
    const only = again ?? (matches.length === 1 ? matches[0] : undefined);
    if (!only) {
      // The popup itself says it when there is no login.
      return await sayInPopup(tabId, matches.length ? "More than one login fits. Pick one." : "");
    }
    const top = frames.find((frame) => frame.frameId === 0);
    // The address bar shows another site, so the user has to read first where the login goes.
    if (only.frame.origin !== top?.origin) return await sayInPopup(tabId, `The login fields belong to ${only.frame.host}, not to this page.`);
    await fillLogin(only.frame, only.item);
  } catch (error) {
    const quiet = error instanceof BadamiError && ["locked", "not_paired", "not_running", "not_installed"].includes(error.code);
    await sayInPopup(tabId, quiet ? "" : wordsOf(error));
  }
}

const DEFAULT_PASSWORD: GeneratorOptions = { length: 20, uppercase: true, numbers: true, symbols: true };

const generate = async (options: GeneratorOptions) =>
  (await ask<{ password: string }>("generate", { options: { ...options, lowercase: true } })).password;

/** True when the page has it. */
async function generateNow(tabId: number, frameId: number): Promise<boolean> {
  try {
    const { frames } = await look(tabId);
    const frame = frames.find((f) => f.frameId === frameId);
    if (!frame?.fields.fresh) throw new BadamiError("not_found", "No field for a new password found here. Use Generate and copy it.");
    await fillFresh(frame, await generate(DEFAULT_PASSWORD));
    return true;
  } catch (error) {
    await sayInPopup(tabId, wordsOf(error));
    return false;
  }
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  const tabId = tab?.id ?? (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id;
  if (command === "fill" && tabId !== undefined) await fillNow(tabId);
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (tab?.id === undefined) return;
  if (info.menuItemId === "fill") void fillNow(tab.id, info.frameId ?? 0);
  if (info.menuItemId === "generate") void generateNow(tab.id, info.frameId ?? 0);
});

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({ id: "fill", title: "Fill login", contexts: ["editable"] });
  chrome.contextMenus.create({ id: "generate", title: "Fill a new password", contexts: ["editable"] });
  await applyScripts();
});

// The popup

async function stateFor(tabId: number): Promise<PopupState> {
  const settings = await getSettings();
  const state: PopupState = {
    connection: "ready",
    problem: null,
    appVersion: null,
    touchId: false,
    pairingCode: pairing?.code ?? null,
    unlocking,
    host: null,
    reachable: false,
    places: [],
    lockedFrames: [],
    pending: null,
    notice: notices.get(tabId) || null,
    startsWithNew: false,
    settings,
    appOffersToSave: true,
    siteAccess: await hasSiteAccess(),
  };
  const looking = look(tabId);
  try {
    const hello = await ask<{ appVersion: string; paired: boolean; locked: boolean; offerToSave?: boolean }>("hello", {
      version: chrome.runtime.getManifest().version,
      browser: browserName(),
    });
    state.appVersion = hello.appVersion;
    state.appOffersToSave = hello.offerToSave !== false;
    if (!hello.paired) {
      state.connection = "not_paired";
      state.problem = problem?.code === "pair" ? problem.message : null;
      return state;
    }
    if (hello.locked) {
      state.connection = "locked";
      state.touchId = (await ask<{ touchId: boolean }>("status")).touchId;
      state.problem = problem?.code === "unlock" ? problem.message : null;
      state.pending = saves.infoFor(tabId);
      return state;
    }
    const { reachable, frames, hints } = await looking;
    state.reachable = reachable;
    state.host = frames.find((frame) => frame.frameId === 0)?.host ?? null;
    state.places = await placesOf(frames);
    for (const origin of hints) {
      if (frames.some((frame) => frame.origin === origin)) continue;
      if ((await loginsFor(`${origin}/`)).length) state.lockedFrames.push({ origin, host: new URL(origin).host });
    }
    await saves.recheck();
    state.pending = saves.infoFor(tabId);
    state.startsWithNew = startsWithNew.delete(tabId);
  } catch (error) {
    const code = error instanceof BadamiError ? error.code : "failed";
    const known = ["not_installed", "not_running", "not_paired", "locked", "denied"] as const;
    state.connection = known.find((one) => one === code) ?? "failed";
    state.problem = wordsOf(error);
  }
  return state;
}

function startPairing() {
  if (pairing) return;
  const random = crypto.getRandomValues(new Uint32Array(6));
  pairing = { code: [...random].map((n) => n % 10).join("") };
  problem = null;
  void ask<{ token: string }>("pair", { browser: browserName(), code: pairing.code })
    .then(({ token }) => setToken(token))
    .catch((error) => (problem = { code: "pair", message: wordsOf(error) }))
    .finally(() => {
      pairing = null;
      refresh();
      void markActiveTabs();
    });
}

/** The address of a tab as far as we may see it, without the parts that can hold secrets. */
async function tabAddress(tabId: number): Promise<string | undefined> {
  const url = (await chrome.tabs.get(tabId).catch(() => undefined))?.url;
  if (!url || !/^https?:/.test(url)) return undefined;
  const { origin, pathname } = new URL(url);
  return origin + pathname;
}

function startUnlocking(tabId: number) {
  if (unlocking) return;
  unlocking = true;
  problem = null;
  void tabAddress(tabId)
    .then((url) => ask("unlock", url ? { url } : {}))
    .then(() => saves.recheck())
    .catch((error) => (problem = { code: "unlock", message: wordsOf(error) }))
    .finally(() => {
      unlocking = false;
      refresh();
      void markActiveTabs();
    });
}

async function frameWith(tabId: number, host: string, fits: (frame: Frame) => boolean): Promise<Frame> {
  const { frames } = await look(tabId);
  const there = frames.filter((frame) => frame.host === host);
  if (!there.length) throw new BadamiError("failed", `Nothing filled. This page is no longer ${host}.`);
  const frame = there.find(fits);
  if (!frame) throw new BadamiError("not_found", `No fields to fill on ${host}.`);
  return frame;
}

async function fillItem(tabId: number, host: string, itemId: string): Promise<string> {
  const frame = await frameWith(tabId, host, wantsLogin);
  const item = (await loginsFor(frame.url)).find(({ id }) => id === itemId);
  if (!item) throw new BadamiError("no_match", `This login does not belong to ${frame.host}.`);
  const said = await fillLogin(frame, item);
  picked.set(tabId, { itemId: item.id, until: Date.now() + PICKED_FOR });
  notices.delete(tabId);
  return said;
}

async function answer(request: PopupRequest): Promise<unknown> {
  switch (request.type) {
    case "state":
      return stateFor(request.tabId);
    case "alive":
      return ask<{ locked: boolean }>("status").then(({ locked }) => !locked, () => false);
    case "pair":
      return startPairing();
    case "unlock":
      return startUnlocking(request.tabId);
    case "search":
      return (await ask<{ items: Item[] }>("search", { query: request.query.slice(0, 200) })).items;
    case "fill":
      return fillItem(request.tabId, request.host, request.itemId);
    case "copy":
      return ask("copy", { itemId: request.itemId, field: request.field });
    case "copyValue":
      return ask("copy", { value: request.value });
    case "generate":
      return generate(request.options);
    case "fillGenerated":
      return fillFresh(await frameWith(request.tabId, request.host, ({ fields }) => fields.fresh), request.password);
    case "readForm": {
      const { frames } = await look(request.tabId);
      const frame = frames.find(({ fields }) => fields.current || fields.fresh) ?? frames.find(({ fields }) => fields.username) ?? frames[0];
      if (!frame) return { url: "", host: "", username: "", password: "" };
      return { url: frame.url, host: frame.host, ...(await readForm(frame)) };
    }
    case "saveNew":
      return ask("save", { name: request.name, username: request.username, password: request.password, url: request.url });
    case "savePending":
      return saves.save(request.tabId, request.itemId, request.name, request.username);
    case "skipPending":
      return saves.skip(request.tabId, request.never);
    case "allowSave":
      return changeSettings({ neverSave: (await getSettings()).neverSave.filter((host) => host !== request.host) });
    case "settings":
      await changeSettings({ offerToSave: request.offerToSave, showCount: request.showCount, showInFields: request.showInFields });
      await applyScripts();
      if (await hasSiteAccess()) {
        // The page that is open now was loaded before the scripts were registered.
        const { tabId } = request;
        if (await offersToSave()) await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ["watch.js"] }).catch(() => {});
        if (await showsInFields()) await chrome.scripting.executeScript({ target: { tabId }, files: ["inline.js"] }).catch(() => {});
      }
      return markActiveTabs();
    case "forget":
      await dropToken();
      return markActiveTabs();
    case "open":
      return ask("open", request.itemId ? { itemId: request.itemId } : {});
  }
}

// The menu under a login field

async function menuState(token: string, sender: chrome.runtime.MessageSender): Promise<MenuState> {
  const { origin, host, kind } = menuOf(token, sender);
  const state: MenuState = { connection: "ready", unlocking, host, kind, items: [] };
  try {
    const items = await loginsFor(`${origin}/`);
    // A login that exists has no use for a field that asks for a new password.
    if (kind !== "fresh") state.items = kind === "code" ? items.filter(({ hasTotp }) => hasTotp) : items;
  } catch (error) {
    const known = ["not_installed", "not_running", "not_paired", "locked"] as const;
    state.connection = known.find((one) => error instanceof BadamiError && one === error.code) ?? "failed";
  }
  return state;
}

async function answerMenu(request: MenuRequest, sender: chrome.runtime.MessageSender): Promise<unknown> {
  if (request.type === "menuState") return menuState(request.token, sender);
  const menu = menuOf(request.token, sender);
  if (request.type === "menuSize") return tellPage(menu, { type: "menuSize", height: request.height });
  if (request.type === "menuUnlock") {
    startUnlocking(menu.tabId);
    return refresh();
  }
  await closeMenu(menu);
  switch (request.type) {
    case "menuFill":
      return fillItem(menu.tabId, menu.host, request.itemId).catch((error) => sayInPopup(menu.tabId, wordsOf(error)));
    case "menuGenerate":
      // Without the question after signing up, a password that nobody has seen would be lost.
      if (!(await generateNow(menu.tabId, 0)) || (await offersToSave())) return;
      startsWithNew.add(menu.tabId);
      return sayInPopup(menu.tabId, "");
    case "menuNew":
      startsWithNew.add(menu.tabId);
      return sayInPopup(menu.tabId, "");
    case "menuBrowse":
      return sayInPopup(menu.tabId, "");
  }
}

const replyWith = (work: Promise<unknown>, reply: (answer: PopupReply) => void) =>
  void work.then(
    (value) => reply({ ok: true, value }),
    (error) => reply({ ok: false, code: error instanceof BadamiError ? error.code : "failed", message: wordsOf(error) }),
  );

chrome.runtime.onConnect.addListener((port) => {
  if (!port.sender?.url?.startsWith(HOME)) return port.disconnect();
  if (port.sender.url.startsWith(MENU)) {
    menuPorts.add(port);
    port.onDisconnect.addListener(() => menuPorts.delete(port));
    return;
  }
  popups.add(port);
  port.onDisconnect.addListener(() => {
    popups.delete(port);
    // What it said has been read now.
    for (const tabId of notices.keys()) void mark(tabId);
    notices.clear();
  });
});

chrome.runtime.onMessage.addListener((message: PopupRequest | MenuRequest | ContentMessage, sender, reply) => {
  // Only our own pages may use the commands of the popup. Everything else comes from inside web pages.
  if (sender.url?.startsWith(HOME)) {
    // The menu sits inside a web page, so it may do much less than the popup.
    const inPage = sender.url.startsWith(MENU);
    replyWith(inPage ? answerMenu(message as MenuRequest, sender) : answer(message as PopupRequest), reply);
    return true;
  }
  const content = message as ContentMessage;
  if (content.type === "take") {
    void onTake(content, sender).then(reply);
    return true;
  }
  if (content.type === "frame") {
    // The look ends when every frame has its answer, so answer after it is noted.
    void onFrame(content, sender).then(() => reply(null));
    return true;
  }
  if (content.type === "menu") {
    void openMenu(content.kind, sender).then(reply, () => reply(null));
    return true;
  }
  if (content.type === "seen") {
    onSeen(sender).then(reply, () => reply(false));
    return true;
  }
  void saves.onContent(content, sender);
  reply(null);
});

// Marks of an earlier life of this worker speak of logins that are gone.
void markActiveTabs();
// It may have slept while the switch in Badami changed.
void getSettings().then(({ offerToSave }) => offerToSave && askForOffer());

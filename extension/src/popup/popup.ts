import type { CopyField, GeneratorOptions, Item, Place, PopupReply, PopupRequest, PopupState } from "../protocol";
import { h, icon, type IconName } from "./dom";

const app = document.getElementById("app")!;
const status = document.getElementById("status")!;
/** Set by the build. */
declare const FIREFOX: boolean;
const EVERY_SITE = { origins: ["https://*/*", "http://*/*"] };

let tabId = -1;
let state: PopupState;
let view: "main" | "generate" | "new" | "settings" = "main";
let query = "";
let results: Item[] = [];
/** The login that is open in the list. */
let open: string | null = null;
let hideStatus: ReturnType<typeof setTimeout> | undefined;

async function send<T>(request: PopupRequest): Promise<T> {
  const reply = (await chrome.runtime.sendMessage(request)) as PopupReply<T>;
  if (!reply.ok) throw new Error(reply.message);
  return reply.value;
}

function say(text: string, wrong = false) {
  clearTimeout(hideStatus);
  status.textContent = text;
  status.classList.toggle("wrong", wrong);
  status.hidden = false;
  if (!wrong) hideStatus = setTimeout(() => (status.hidden = true), 4000);
}

/** Runs what a button does, and shows on the button that it runs. */
async function run(button: HTMLButtonElement | null, work: () => Promise<unknown>) {
  if (button?.disabled) return;
  if (button) button.disabled = true;
  status.hidden = true;
  try {
    await work();
  } catch (error) {
    say(error instanceof Error ? error.message : "That did not work. Try again.", true);
  } finally {
    if (button) button.disabled = false;
  }
}

type Look = "lead" | "soft" | "ghost" | "";
function button(label: string, look: Look, work: () => Promise<unknown> | void, picture?: IconName, only = false): HTMLButtonElement {
  const el = h("button", { type: "button", class: `${look}${only ? " icon" : ""}`, "aria-label": only && label, title: only && label }, picture && icon(picture), !only && label);
  el.addEventListener("click", () => void run(el, async () => work()));
  return el;
}

const logo = () => h("img", { src: "icons/128.png", alt: "" });
const spinner = () => h("span", { class: "spin", "aria-hidden": "true" });

function show(next: typeof view) {
  view = next;
  status.hidden = true;
  render();
}

async function load() {
  state = await send<PopupState>({ type: "state", tabId });
}

let loading = false;
let again = false;
async function reload() {
  if (loading) {
    again = true;
    return;
  }
  loading = true;
  try {
    do {
      again = false;
      const before = JSON.stringify(state);
      await load();
      // Drawing again would throw away what the user types in a form.
      const typing = view === "new" || view === "generate" || app.querySelector(".ask input:focus");
      if (JSON.stringify(state) !== before && !(typing && state.connection === "ready")) render();
    } while (again);
  } finally {
    loading = false;
  }
}

// Not connected

function stateView(): HTMLElement {
  const title = (text: string) => h("h1", {}, text);
  const text = (words: string) => h("p", { class: "quiet" }, words);
  const problem = state.problem && h("p", { class: "bad", role: "alert" }, state.problem);
  const box = (...children: Parameters<typeof h>[2][]) => h("div", { class: "state" }, logo(), ...children);
  const retry = () => button("Try again", "lead", reload);

  if (state.pairingCode) {
    return box(
      title("Check the number"),
      text("Badami shows a number now. Accept there if it is the same as this one."),
      h("p", { class: "digits", "aria-label": state.pairingCode.split("").join(" ") }, state.pairingCode),
      h("p", { class: "line quiet" }, spinner(), "Waiting for you in Badami"),
    );
  }
  switch (state.connection) {
    case "not_installed":
      return box(title("Set up Badami"), text("Open Badami on this computer, go to Settings, and turn on Browser extension."), retry());
    case "not_running":
      return box(title("Badami is not open"), text("Open Badami. This continues by itself."), retry());
    case "not_paired":
      return box(
        title("Connect to Badami"),
        text("Your logins stay in Badami. Connect this browser once, and confirm it in Badami."),
        problem,
        button("Connect", "lead", async () => {
          await send({ type: "pair" });
          await reload();
        }),
      );
    case "locked":
      return box(
        title("Badami is locked"),
        text(state.pending ? `Unlock to save the login for ${state.pending.host}.` : state.touchId ? "Unlock with Touch ID." : "Unlock with your master password in Badami."),
        problem,
        state.unlocking
          ? h("p", { class: "line quiet" }, spinner(), "Waiting for you in Badami")
          : button("Unlock", "lead", async () => {
              await send({ type: "unlock", tabId });
              await reload();
            }, "lock"),
      );
    case "denied":
      return box(title("Badami said no"), text(state.problem ?? "Check Browser extension in the settings of Badami."), retry());
    default:
      return box(title("Something went wrong"), text(state.problem ?? "Try again."), retry());
  }
}

// Logins

const placeOf = (item: Item): Place | undefined => state.places.find((place) => place.items.some(({ id }) => id === item.id));

async function fill(item: Item, place: Place) {
  const said = await send<string>({ type: "fill", tabId, itemId: item.id, host: place.host });
  say(said);
  setTimeout(() => window.close(), 1100);
}

const COPIED: Record<CopyField, string> = { username: "Username", password: "Password", totp: "Code" };
async function copy(item: Item, field: CopyField) {
  const { clearsInSeconds } = await send<{ clearsInSeconds: number }>({ type: "copy", itemId: item.id, field });
  say(`${COPIED[field]} copied. Clears in ${clearsInSeconds} seconds.`);
}

const websiteOf = (item: Item) => {
  if (!item.url) return null;
  try {
    const url = new URL(item.url.includes("://") ? item.url : `https://${item.url}`);
    return /^https?:$/.test(url.protocol) ? url : null;
  } catch {
    return null;
  }
};

function row(item: Item, place: Place | undefined): HTMLLIElement {
  const website = websiteOf(item);
  const primary = async () => {
    if (place) await fill(item, place);
    else if (website) {
      await chrome.tabs.create({ url: website.href });
      window.close();
    } else await send({ type: "open", itemId: item.id }).then(() => window.close());
  };
  const main = h(
    "button",
    { type: "button", class: "row", "data-id": item.id },
    h("span", { class: "tile" }, icon("globe")),
    h("span", { class: "names" }, h("span", { class: "name" }, item.name), h("span", { class: "sub" }, item.username || website?.host || "No username")),
    item.favorite && h("span", { class: "sr", title: "Favorite" }, star()),
    h("span", { class: "does" }, place ? "Fill" : website ? "Open website" : "Show"),
  );
  main.addEventListener("click", () => void run(main, primary));
  main.addEventListener("focus", () => select(item.id));
  return h(
    "li",
    { "data-row": item.id, class: open === item.id ? "on" : "" },
    main,
    h(
      "div",
      { class: "acts", hidden: open !== item.id },
      item.username && button("Username", "", () => copy(item, "username"), "copy"),
      button("Password", "", () => copy(item, "password"), "copy"),
      item.hasTotp && button("Code", "", () => copy(item, "totp"), "copy"),
      button("Show in Badami", "", async () => {
        await send({ type: "open", itemId: item.id });
        window.close();
      }, "open", true),
    ),
  );
}

function star() {
  const el = icon("star");
  el.classList.add("star");
  return el;
}

function select(id: string | null) {
  open = id;
  for (const li of app.querySelectorAll<HTMLElement>("[data-row]")) {
    const on = li.dataset.row === id;
    li.classList.toggle("on", on);
    li.querySelector<HTMLElement>(".acts")!.hidden = !on;
  }
}

function section(title: string, items: Item[], place?: Place): HTMLElement[] {
  return [h("h2", {}, title), h("ul", { class: "card list" }, ...items.map((item) => row(item, place ?? placeOf(item))))];
}

function savedQuestion(): HTMLElement | null {
  const { pending } = state;
  if (!pending || pending.result === "unknown") return null;
  const update = pending.result === "changed";
  const name = h("input", { value: pending.host.replace(/^www\./, ""), maxlength: 200 });
  const username = h("input", { value: pending.username, maxlength: 500, autocomplete: "off", spellcheck: "false" });
  let chosen: string | null = null;
  const save = async () => {
    await send({ type: "savePending", tabId, itemId: chosen, name: name.value, username: username.value });
    say(update || chosen ? "Password updated in Badami." : "Saved in Badami.");
    await reload();
  };
  const skip = (never: boolean) => async () => {
    await send({ type: "skipPending", tabId, never });
    await reload();
  };
  const choices = pending.choices.map((item) =>
    button(item.username || item.name, "soft", () => {
      chosen = item.id;
      return save();
    }),
  );
  return h(
    "section",
    { class: "ask", "aria-label": "Save login" },
    h("h1", {}, update ? "Update the password?" : "Save this login?"),
    h("p", {}, update ? `You used a new password for ${pending.name ?? pending.username} on ${pending.host}.` : `You used it on ${pending.host}.`),
    choices.length > 0 && h("p", {}, "Whose password is it?"),
    choices.length > 0 && h("div", { class: "line" }, ...choices),
    !update && h("label", { class: "field" }, "Name", name),
    !update && h("label", { class: "field" }, "Username", username),
    h("div", { class: "line" }, button(update ? "Update" : choices.length ? "Save as new" : "Save", "lead", save), button("Not now", "ghost", skip(false)), button("Never for this site", "ghost", skip(true))),
  );
}

function frameNotes(): HTMLElement[] {
  return state.lockedFrames.map(({ origin, host }) =>
    h(
      "div",
      { class: "note" },
      `Part of this page comes from ${host}, and you have a login for it.`,
      h("div", {}, button(`Allow on ${host}`, "soft", async () => {
        if (await chrome.permissions.request({ origins: [`${new URL(origin).protocol}//${new URL(origin).hostname}/*`] })) await reload();
      })),
    ),
  );
}

function listView(): HTMLElement[] {
  if (query) {
    if (results.length) return section(results.length === 1 ? "1 login" : `${results.length} logins`, results);
    return [h("div", { class: "card empty" }, h("p", { class: "quiet" }, `Nothing found for "${query}".`))];
  }
  const parts: (HTMLElement | null)[] = [savedQuestion()];
  if (state.notice) parts.push(h("p", { class: "note", role: "alert" }, state.notice));
  parts.push(...frameNotes());
  const filled = state.places.filter((place) => place.items.length);
  for (const place of filled) parts.push(...section(place.framed ? `In a frame from ${place.host}` : `For ${place.host}`, place.items, place));
  if (!filled.length && !parts[0]) {
    parts.push(
      state.reachable && state.host
        ? h(
            "div",
            { class: "card empty" },
            h("p", {}, `No login for ${state.host} yet`),
            h("p", { class: "quiet" }, "Search for another one, or save the one you use here."),
            button("New login", "soft", () => show("new"), "plus"),
          )
        : h("div", { class: "card empty" }, h("p", {}, "Nothing to fill on this page"), h("p", { class: "quiet" }, "You can still search and copy.")),
    );
  }
  return parts.filter((part) => part !== null);
}

let list: HTMLElement;
function drawList() {
  const shown = query ? results : state.places.flatMap((place) => place.items);
  if (!shown.some(({ id }) => id === open)) open = shown[0]?.id ?? null;
  list.replaceChildren(...listView());
}

let searchTimer: ReturnType<typeof setTimeout> | undefined;
let searchRun = 0;
function onSearch(input: HTMLInputElement) {
  clearTimeout(searchTimer);
  const mine = ++searchRun;
  const text = input.value.trim();
  searchTimer = setTimeout(
    () =>
      void run(null, async () => {
        const found = text ? await send<Item[]>({ type: "search", query: text }) : [];
        if (mine !== searchRun) return;
        query = text;
        results = found;
        open = null;
        drawList();
      }),
    text ? 120 : 0,
  );
}

const rows = () => [...app.querySelectorAll<HTMLButtonElement>(".row")];

function onKeys(event: KeyboardEvent, input: HTMLInputElement) {
  const all = rows();
  const at = all.findIndex((el) => el.dataset.id === open);
  const inRow = document.activeElement?.closest("[data-row]");
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    if (!all.length || (document.activeElement !== input && !inRow)) return;
    event.preventDefault();
    const next = at + (event.key === "ArrowDown" ? 1 : -1);
    if (next < 0) input.focus();
    else (all[next] ?? all[all.length - 1]).focus();
  } else if (event.key === "Enter" && document.activeElement === input && !event.isComposing) {
    event.preventDefault();
    // The list may still show the logins of an older search.
    if (input.value.trim() === query) all[Math.max(at, 0)]?.click();
  }
}

function mainView(): HTMLElement[] {
  const input = h("input", { type: "search", placeholder: "Search all logins", "aria-label": "Search all logins", value: query, maxlength: 200, autocomplete: "off", spellcheck: "false" });
  input.addEventListener("input", () => onSearch(input));
  app.onkeydown = (event) => onKeys(event, input);
  list = h("div", { class: "scroll" });
  drawList();
  const place = state.places.find((one) => one.items.length) ?? state.places[0];
  const where = !state.host
    ? h("p", { class: "where" }, "No website open")
    : h("p", { class: "where" }, "Fills on ", h("b", {}, place?.host ?? state.host), place && !place.secure && ", not encrypted");
  return [
    h("header", { class: "top" }, logo(), h("div", { class: "grow" }, h("h1", {}, "Badami"), where), button("Settings", "ghost", () => show("settings"), "settings", true)),
    h("div", { class: "search" }, icon("search"), input),
    list,
    h(
      "nav",
      { class: "bar", "aria-label": "More" },
      button("Generate", "ghost", () => show("generate"), "sparkles"),
      button("New login", "ghost", () => show("new"), "plus"),
      button("Open Badami", "ghost", async () => {
        await send({ type: "open" });
        window.close();
      }, "open"),
    ),
  ];
}

const page = (title: string, ...children: HTMLElement[]) => [
  h("header", { class: "top" }, button("Back", "ghost", () => show("main"), "back", true), h("h1", { class: "grow" }, title)),
  h("div", { class: "scroll" }, ...children),
];

// Generator

const options: GeneratorOptions = { length: 20, uppercase: true, numbers: true, symbols: true };

function toggle(label: string, on: boolean, change: (on: boolean) => Promise<unknown> | void, detail?: string): HTMLElement {
  const input = h("input", { type: "checkbox", role: "switch", checked: on });
  input.addEventListener("change", () => void run(null, async () => change(input.checked)));
  return h("label", { class: "switch" }, h("span", {}, label, detail && h("small", {}, detail)), input);
}

function generateView(): HTMLElement[] {
  let password = "";
  const made = h("output", { class: "made", "aria-label": "New password" });
  const make = () =>
    run(null, async () => {
      password = await send<string>({ type: "generate", options });
      made.textContent = password;
    });
  const length = h("output", {}, String(options.length));
  const range = h("input", { type: "range", min: 8, max: 64, "aria-label": "Length", value: String(options.length) });
  range.addEventListener("input", () => {
    options.length = Number(range.value);
    length.textContent = range.value;
  });
  range.addEventListener("change", () => void make());
  const place = state.places.find(({ fields }) => fields.fresh);
  void make();
  return page(
    "New password",
    h(
      "div",
      { class: "card form" },
      made,
      h(
        "div",
        { class: "line" },
        place
          ? button(`Fill on ${place.host}`, "lead", async () => {
              say(await send<string>({ type: "fillGenerated", tabId, password, host: place.host }));
            })
          : false,
        button("Copy", place ? "soft" : "lead", async () => {
          const { clearsInSeconds } = await send<{ clearsInSeconds: number }>({ type: "copyValue", value: password });
          say(`Password copied. Clears in ${clearsInSeconds} seconds.`);
        }, "copy"),
        button("Another one", "ghost", make, "refresh"),
      ),
      h("label", { class: "switch" }, "Length", range, length),
      toggle("Capital letters", options.uppercase, (on) => ((options.uppercase = on), make())),
      toggle("Numbers", options.numbers, (on) => ((options.numbers = on), make())),
      toggle("Symbols", options.symbols, (on) => ((options.symbols = on), make())),
    ),
  );
}

// New login

function newView(): HTMLElement[] {
  const name = h("input", { maxlength: 200, value: (state.host ?? "").replace(/^www\./, "") });
  const username = h("input", { maxlength: 500, autocomplete: "off", spellcheck: "false" });
  const password = h("input", { type: "password", maxlength: 4096, autocomplete: "off" });
  const where = h("p", { class: "quiet" });
  let url = "";
  const form = h(
    "form",
    { class: "card form" },
    h("label", { class: "field" }, "Name", name),
    h("label", { class: "field" }, "Username", username),
    h(
      "div",
      { class: "field" },
      h("label", { for: "password" }, "Password"),
      h(
        "div",
        { class: "with" },
        password,
        button("Show or hide the password", "ghost", () => void (password.type = password.type === "password" ? "text" : "password"), "eye", true),
        button("Make a new password", "ghost", async () => {
          password.value = await send<string>({ type: "generate", options });
          password.type = "text";
        }, "sparkles", true),
      ),
    ),
    where,
    h("button", { type: "submit", class: "lead" }, "Save in Badami"),
  );
  password.id = "password";
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void run(form.querySelector<HTMLButtonElement>(".lead"), async () => {
      if (!password.value) throw new Error("Enter a password first.");
      if (!url) throw new Error("Open the website first, then save its login.");
      await send({ type: "saveNew", name: name.value.trim() || new URL(url).host, username: username.value.trim(), password: password.value, url });
      await load();
      show("main");
      say("Saved in Badami.");
    });
  });
  void run(null, async () => {
    const typed = await send<{ url: string; host: string; username: string; password: string }>({ type: "readForm", tabId });
    url = typed.url;
    where.textContent = url ? `For ${typed.host}` : "Open the website first, then save its login.";
    username.value ||= typed.username;
    password.value ||= typed.password;
  });
  return page("New login", form);
}

// Settings

function settingsView(): HTMLElement[] {
  const { settings } = state;
  type Switches = Pick<typeof settings, "offerToSave" | "showCount" | "showInFields">;
  const change = async (next: Partial<Switches>) => {
    const { offerToSave, showCount, showInFields } = settings;
    const wanted: Switches = { offerToSave, showCount, showInFields, ...next };
    if (Object.values(next).includes(true) && !state.siteAccess) {
      // Asked first, because Firefox wants it right after the click. The browser may close this
      // window for its question, so the wish is stored without waiting for the answer.
      const asked = chrome.permissions.request(EVERY_SITE);
      await send({ type: "settings", tabId, ...wanted });
      if (!(await asked)) {
        await send({ type: "settings", tabId, offerToSave: false, showCount: false, showInFields: false });
        await load();
        render();
        return say("Stays off. The browser needs your permission for this.", true);
      }
    }
    await send({ type: "settings", tabId, ...wanted });
    if (!Object.values(wanted).includes(true)) await chrome.permissions.remove(EVERY_SITE);
    await load();
    render();
  };
  const access = state.siteAccess ? "" : " The browser asks for access to all websites.";
  const cards: HTMLElement[] = [
    h(
      "div",
      { class: "card form" },
      !FIREFOX &&
        toggle(
          "Show Badami in login fields",
          settings.showInFields && state.siteAccess,
          (showInFields) => change({ showInFields }),
          `A small button there opens a menu with your logins.${access}`,
        ),
      toggle(
        "Offer to save logins",
        settings.offerToSave && state.siteAccess,
        (offerToSave) => change({ offerToSave }),
        state.appOffersToSave ? `Asks here after you log in.${access}` : "Turned off in the settings of Badami.",
      ),
      toggle("Number on the icon", settings.showCount && state.siteAccess, (showCount) => change({ showCount }), `How many logins fit the page.${access}`),
    ),
  ];
  if (settings.neverSave.length) {
    cards.push(
      h("h2", {}, "Never asks on"),
      h(
        "ul",
        { class: "card form never" },
        ...settings.neverSave.map((host) =>
          h("li", {}, host, button(`Ask again on ${host}`, "ghost", async () => {
            await send({ type: "allowSave", host });
            await load();
            render();
          }, "x", true)),
        ),
      ),
    );
  }
  const shortcut = h("p", { class: "quiet" });
  void chrome.commands.getAll().then((all) => {
    const keys = all.find(({ name }) => name === "fill")?.shortcut;
    shortcut.textContent = keys ? `${keys} fills the login for a page.` : "No shortcut is set. You can choose one in the browser's extension settings.";
  });
  cards.push(
    h(
      "div",
      { class: "card form" },
      shortcut,
      h("p", { class: "quiet" }, `Connected to Badami ${state.appVersion ?? ""}`),
      h("div", {}, button("Disconnect this browser", "soft", async () => {
        await send({ type: "forget" });
        view = "main";
        await load();
        render();
      })),
    ),
  );
  return page("Settings", ...cards);
}

function render() {
  app.onkeydown = null;
  if (state.connection !== "ready") {
    view = "main";
    query = "";
    results = [];
    app.replaceChildren(stateView());
    app.querySelector<HTMLElement>(".lead")?.focus();
    return;
  }
  const views = { main: mainView, generate: generateView, new: newView, settings: settingsView };
  app.replaceChildren(...views[view]());
  const first = view === "main" ? ".search input" : view === "new" ? "form input" : ".scroll button, .scroll input";
  app.querySelector<HTMLElement>(first)?.focus();
}

document.addEventListener("keydown", (event) => {
  // Escape closes the popup in the browser. Inside a page of it, it goes back first.
  if (event.key !== "Escape" || state?.connection !== "ready") return;
  if (view !== "main") {
    event.preventDefault();
    show("main");
  } else if (query) {
    event.preventDefault();
    query = "";
    render();
  }
});

async function start() {
  const waiting = setTimeout(() => app.replaceChildren(h("div", { class: "state" }, logo(), h("p", { class: "line quiet" }, spinner(), "Asking Badami"))), 200);
  tabId = (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id ?? -1;
  await load().finally(() => clearTimeout(waiting));
  if (state.startsWithNew) view = "new";
  render();
  chrome.runtime.connect({ name: "popup" }).onMessage.addListener(() => void reload());
  // Badami can't say that it closes or that it is back, so ask while this window is open.
  setInterval(async () => {
    if (state.connection === "not_running" || state.connection === "not_installed") await reload();
    else if (state.connection === "ready" && !(await send<boolean>({ type: "alive" }))) await reload();
  }, 1500);
}
void start();

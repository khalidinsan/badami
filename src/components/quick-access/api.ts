import { invoke } from "@tauri-apps/api/core";
import { isMacOS } from "@/lib/platform";
import type { CredentialType } from "@/types/credential";

export type EnterAction = "fill" | "password" | "copyPassword";
/** Whether Badami may type into other apps */
export type Typing = "ready" | "permission" | "unsupported";

export type Action =
  | "fill"
  | "typePassword"
  | "copyUsername"
  | "copyPassword"
  | "copyCode"
  | "openWebsite"
  | "openItem";

/** An item without its secrets, as Rust lists it */
export interface Hit {
  id: string;
  type: CredentialType;
  name: string;
  username: string | null;
  url: string | null;
  urls: { url: string }[];
  serviceName: string | null;
  hasPassword: boolean;
  hasTotp: boolean;
  favorite: boolean;
  group: "app" | "favorite" | "recent" | "other";
}

export interface View {
  visible: boolean;
  app: string | null;
  typing: Typing;
  enter: EnterAction;
  passwordHint: string | null;
  notice: string | null;
}

export interface Status {
  enabled: boolean;
  shortcut: string;
  enter: EnterAction;
  problem: string | null;
  typing: Typing;
  sample: string;
}

export const quickAccess = {
  view: () => invoke<View>("quick_access_view"),
  search: (query: string) =>
    invoke<{ items: Hit[]; total: number }>("quick_access_search", { query }),
  run: (id: string, action: Action) => invoke<void>("quick_access_run", { id, action }),
  hide: () => invoke<void>("quick_access_hide"),
  hold: (on: boolean) => invoke<void>("quick_access_hold", { on }),
  typing: () => invoke<Typing>("quick_access_typing_status"),
  requestPermission: () => invoke<void>("quick_access_request_permission"),
  status: () => invoke<Status>("quick_access_status"),
  setEnabled: (on: boolean) => invoke<Status>("quick_access_set_enabled", { on }),
  setEnter: (action: EnterAction) => invoke<Status>("quick_access_set_enter", { action }),
  setShortcut: (shortcut: string) => invoke<Status>("quick_access_set_shortcut", { shortcut }),
  pauseShortcut: (paused: boolean) => invoke<void>("quick_access_pause_shortcut", { paused }),
  test: () => invoke<void>("quick_access_test"),
};

/** What can be done with an item, in the order of the menu. */
export function actionsFor(item: Hit, typing: Typing): Action[] {
  const canType = typing !== "unsupported";
  const actions: [Action, boolean][] = [
    ["fill", canType && (item.hasPassword || !!item.username)],
    // Without a username, "fill" types only the password too
    ["typePassword", canType && item.hasPassword && !!item.username],
    ["copyUsername", !!item.username],
    ["copyPassword", item.hasPassword],
    ["copyCode", item.hasTotp],
    ["openWebsite", !!item.url || item.urls.length > 0],
    ["openItem", true],
  ];
  return actions.filter(([, possible]) => possible).map(([action]) => action);
}

/** What Enter does: the chosen action, or the nearest one that the item has. */
export function enterActionFor(item: Hit, enter: EnterAction, typing: Typing): Action {
  const possible = actionsFor(item, typing);
  const wanted: Action[] = {
    fill: ["fill", "copyPassword"] as Action[],
    password: ["typePassword", "fill", "copyPassword"] as Action[],
    copyPassword: ["copyPassword"] as Action[],
  }[enter];
  return wanted.find((action) => possible.includes(action)) ?? "openItem";
}

export function actionLabel(action: Action, item: Hit): string {
  switch (action) {
    case "fill":
      if (!item.hasPassword) return "Type username";
      return item.username ? "Type username and password" : "Type password";
    case "typePassword":
      return "Type password only";
    case "copyUsername":
      return "Copy username";
    case "copyPassword":
      return "Copy password";
    case "copyCode":
      return "Copy one-time code";
    case "openWebsite":
      return "Open website";
    case "openItem":
      return "Open in Badami";
  }
}

// ── Shortcuts ───────────────────────────────────────────────────────

const MODIFIER_CODES = /^(Meta|Control|Alt|Shift|OS|CapsLock|Fn)/;

type Keys = Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "code">;

function modifiersOf(keys: Omit<Keys, "code">): string[] {
  return [
    keys.metaKey && (isMacOS() ? "Command" : "Super"),
    keys.ctrlKey && "Control",
    keys.altKey && "Alt",
    keys.shiftKey && "Shift",
  ].filter((name) => name !== false);
}

/** The pressed combination, such as `Command+Shift+Space`. Unfinished ones end in "+". */
export function shortcutFromKeys(keys: Keys): { text: string; finished: boolean } {
  const modifiers = modifiersOf(keys);
  const finished = !!keys.code && !MODIFIER_CODES.test(keys.code);
  return {
    text: finished ? [...modifiers, keys.code].join("+") : modifiers.map((m) => `${m}+`).join(""),
    finished,
  };
}

const KEY_NAMES: Record<string, string> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Backquote: "`",
  Backslash: "\\",
  BracketLeft: "[",
  BracketRight: "]",
  Comma: ",",
  Equal: "=",
  Minus: "-",
  Period: ".",
  Quote: "'",
  Semicolon: ";",
  Slash: "/",
};
const MAC_MODIFIERS: Record<string, string> = { Control: "⌃", Alt: "⌥", Shift: "⇧", Command: "⌘" };
const OTHER_MODIFIERS: Record<string, string> = { Control: "Ctrl", Super: "Win" };

/** The keys of a stored shortcut, as they are printed on the keyboard. */
export function shortcutKeys(shortcut: string): string[] {
  const names = isMacOS() ? MAC_MODIFIERS : OTHER_MODIFIERS;
  const parts = shortcut.split("+").filter(Boolean);
  const order = isMacOS() ? Object.keys(MAC_MODIFIERS) : [];
  return parts
    .sort((a, b) => {
      const [first, second] = [order.indexOf(a), order.indexOf(b)];
      return first < 0 || second < 0 ? 0 : first - second;
    })
    .map((part) => names[part] ?? KEY_NAMES[part] ?? part.replace(/^(Key|Digit)/, ""));
}

/** What Badami answers, and what the parts of the extension say to each other. */

export type ErrorCode =
  | "not_installed"
  | "not_running"
  | "not_paired"
  | "locked"
  | "denied"
  | "not_found"
  | "no_match"
  | "bad_request"
  | "failed";

export class BadamiError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface Item {
  id: string;
  name: string;
  username: string | null;
  url: string | null;
  hasTotp: boolean;
  favorite: boolean;
}

export interface GeneratorOptions {
  length: number;
  uppercase: boolean;
  numbers: boolean;
  symbols: boolean;
}

export interface Settings {
  offerToSave: boolean;
  showCount: boolean;
  /** The button in login fields, with the menu under it. */
  showInFields: boolean;
  neverSave: string[];
}

/** What a frame has to fill. Facts only, no text from the page. */
export interface Fields {
  kind: "login" | "username" | "change" | "signup" | "code" | "none";
  username: boolean;
  current: boolean;
  fresh: boolean;
  code: boolean;
  /** The form shows an error about what was sent. */
  refused: boolean;
  /** The document has no origin of its own, for example a sandboxed frame. */
  opaque: boolean;
}

export interface Secrets {
  username?: string;
  password?: string;
  fresh?: string;
  code?: string;
}

export type FillReason = "hidden" | "insecure" | "moved" | "none";
export interface FillResult {
  filled: (keyof Secrets)[];
  reason?: FillReason;
}

/** One host on the page that logins can go to. */
export interface Place {
  frameId: number;
  host: string;
  secure: boolean;
  /** The top page itself, or a frame of another site inside it. */
  framed: boolean;
  fields: Fields;
  items: Item[];
}

export interface PendingInfo {
  host: string;
  username: string;
  result: "new" | "changed" | "unknown";
  name: string | null;
  choices: Item[];
}

export type Connection = "not_installed" | "not_running" | "not_paired" | "locked" | "ready" | "denied" | "failed";

export interface PopupState {
  connection: Connection;
  /** Badami's own words when the connection is "denied" or "failed". */
  problem: string | null;
  appVersion: string | null;
  touchId: boolean;
  pairingCode: string | null;
  unlocking: boolean;
  host: string | null;
  /** False on pages the browser keeps closed for extensions. */
  reachable: boolean;
  places: Place[];
  /** Hosts of frames that hold logins but can't be read without the user's permission. */
  lockedFrames: { origin: string; host: string }[];
  pending: PendingInfo | null;
  notice: string | null;
  /** Opens the popup at once on the form for a new login. */
  startsWithNew: boolean;
  settings: Settings;
  /** The switch in Badami's own settings. */
  appOffersToSave: boolean;
  siteAccess: boolean;
}

export type CopyField = "username" | "password" | "totp";

export type PopupRequest =
  | { type: "state"; tabId: number }
  | { type: "alive" }
  | { type: "pair" }
  | { type: "unlock"; tabId: number }
  | { type: "search"; query: string }
  | { type: "fill"; tabId: number; itemId: string; host: string }
  | { type: "copy"; itemId: string; field: CopyField }
  | { type: "copyValue"; value: string }
  | { type: "generate"; options: GeneratorOptions }
  | { type: "fillGenerated"; tabId: number; password: string; host: string }
  | { type: "readForm"; tabId: number }
  | { type: "saveNew"; name: string; username: string; password: string; url: string }
  | { type: "savePending"; tabId: number; itemId: string | null; name: string; username: string }
  | { type: "skipPending"; tabId: number; never: boolean }
  | { type: "allowSave"; host: string }
  | { type: "settings"; tabId: number; offerToSave: boolean; showCount: boolean; showInFields: boolean }
  | { type: "forget" }
  | { type: "open"; itemId?: string };

export type PopupReply<T = unknown> = { ok: true; value: T } | { ok: false; code: ErrorCode; message: string };

/** To the watching script: offering to save was turned off. */
export const STOP_WATCHING = "stop";
/** To the script with the button in login fields: that was turned off. */
export const STOP_FIELDS = "stop fields";

/** What the field with the button is for. */
export type FieldKind = "login" | "fresh" | "code";

export interface MenuState {
  connection: Connection;
  unlocking: boolean;
  host: string;
  kind: FieldKind;
  items: Item[];
}

/** From the menu under a field. The token says which page the menu belongs to. */
export type MenuRequest = { token: string } & (
  | { type: "menuState" }
  | { type: "menuFill"; itemId: string }
  | { type: "menuGenerate" }
  | { type: "menuNew" }
  | { type: "menuBrowse" }
  | { type: "menuUnlock" }
  | { type: "menuSize"; height: number }
  | { type: "menuClose" }
);

/** To the script in the page that holds the menu. */
export type MenuMessage = { type: "menuSize"; height: number } | { type: "menuClose" };

export type ContentMessage =
  // `address` is only compared with itself, to notice a page that changes its address in place.
  | { type: "frame"; run: string; address: string; fields: Fields; frames: string[] }
  | { type: "take"; ticket: string; address: string }
  | { type: "seen" }
  | { type: "menu"; kind: FieldKind }
  | { type: "stepped"; username: string }
  | { type: "submitted"; kind: "login" | "signup" | "change"; username: string; password: string }
  | { type: "left" }
  | { type: "rejected" };

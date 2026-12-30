import type { Fields } from "../protocol";

/** Finds what a page wants filled. Reads only; `usable` says which inputs a person can really see. */

export interface Found {
  kind: Fields["kind"];
  username?: HTMLInputElement;
  current?: HTMLInputElement;
  /** A new password, and the field that repeats it. */
  fresh: HTMLInputElement[];
  /** One field, or one per digit. */
  code: HTMLInputElement[];
}

/** Set by the build. */
declare const FIREFOX: boolean;

function shadowOf(el: Element): ShadowRoot | null {
  if (el.shadowRoot) return el.shadowRoot;
  // Only custom elements hide a closed root in practice, and asking for every element is slow.
  if (!el.localName.includes("-")) return null;
  if (FIREFOX) return (el as Element & { openOrClosedShadowRoot?: ShadowRoot | null }).openOrClosedShadowRoot ?? null;
  return chrome.dom.openOrClosedShadowRoot(el as HTMLElement);
}

/** Every element of a kind in reading order, also those inside web components. */
export function all<T extends Element>(kind: new () => T, root: Document | ShadowRoot = document): T[] {
  const found: T[] = [];
  for (const el of root.querySelectorAll("*")) {
    if (el instanceof kind) found.push(el);
    else {
      const shadow = shadowOf(el);
      if (shadow) found.push(...all(kind, shadow));
    }
  }
  return found;
}

/** The parent as the page draws it, through slots and out of web components. */
export function parentOf(el: Element): Element | null {
  if (el.assignedSlot) return el.assignedSlot;
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

export function focusedElement(): Element | null {
  let el = document.activeElement;
  while (el) {
    const inner: Element | null | undefined = shadowOf(el)?.activeElement;
    if (!inner) return el;
    el = inner;
  }
  return null;
}

export function formOf(el: HTMLInputElement): HTMLFormElement | null {
  if (el.form) return el.form;
  for (let up = parentOf(el); up; up = parentOf(up)) if (up instanceof HTMLFormElement) return up;
  return null;
}

const words = (text: string) =>
  text
    .replace(/([a-z])([A-Z0-9])/g, "$1 $2")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .toLowerCase()
    .trim();

/** Everything that names a field, for people or for code, as plain words. */
function nameOf(input: HTMLInputElement): string {
  const root = input.getRootNode() as Document | ShadowRoot;
  const labelled = (input.getAttribute("aria-labelledby") ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => root.getElementById(id)?.textContent ?? "");
  const labels = [...(input.labels ?? [])].map((label) => label.textContent ?? "");
  return words(
    [
      input.getAttribute("name"),
      input.getAttribute("id"),
      input.getAttribute("placeholder"),
      input.getAttribute("aria-label"),
      input.getAttribute("title"),
      ...labelled,
      ...labels,
    ]
      .filter((part): part is string => !!part)
      .map((part) => part.slice(0, 200))
      .join(" "),
  );
}

const any = (...list: string[]) => new RegExp(`(^| )(${list.join("|")})( |$)`);

const CARD = any(
  "cc", "ccn", "cvv\\d?", "cvc\\d?", "csc", "card", "credit card", "debit card", "cardnumber", "cardholder",
  "kartu", "iban", "expiry", "expiration", "expdate", "exp month", "exp year",
);
const SEARCH = any("search", "searchbox", "search\\w+", "query", "q", "keywords?", "cari", "pencarian", "suche", "buscar", "recherche", "filter");
const CODE = any(
  "otp", "totp", "otp code", "2fa", "2 fa", "mfa", "tfa", "two factor", "2 factor", "two step", "2 step", "one time", "onetime", "one time code",
  "verification code", "verify code", "authentication code", "authenticator", "auth code", "login code", "security code", "passcode", "sms code",
  "6 digit", "six digit", "kode verifikasi", "kode otp", "kode keamanan", "kode autentikasi",
);
const CODE_MAYBE = any("code", "token", "pin", "kode", "digit", "verification");
const NOT_CODE = any(
  "zip", "zipcode", "postal", "postcode", "post", "promo", "coupon", "voucher", "discount", "gift", "country", "area", "referral", "invite",
  "invitation", "region", "pos", "captcha", "sort", "backup", "recovery", "product", "color",
);
const USERNAME = any(
  "user", "username", "user name", "user id", "userid", "login", "login id", "loginid", "signin", "email", "e mail", "mail", "surel",
  "account", "identifier", "handle", "uid", "nama pengguna", "pengguna", "akun", "nip", "nik", "npwp", "member id", "customer id",
  "benutzer", "benutzername", "utilisateur", "identifiant", "usuario", "correo", "phone", "mobile", "telepon", "hp",
);
const NOT_USERNAME = any(
  "first name", "last name", "full name", "firstname", "lastname", "fullname", "surname", "given name", "family name", "middle name", "nama lengkap",
  "nama depan", "nama belakang", "company", "organi[sz]ation", "address line", "address 1", "street", "city", "captcha", "birthday", "website", "subject", "message", "amount",
);
const CURRENT = any("current", "old", "existing", "present", "lama", "saat ini", "sekarang", "aktuelles", "altes", "actuel", "ancien", "actual");
const FRESH = any("new", "newpassword", "create", "choose", "set", "baru", "buat", "neues", "nouveau", "nueva", "nuevo", "registration", "register", "reg", "signup", "sign up");
const REPEAT = any(
  "confirm", "confirmed", "confirmation", "repeat", "repeated", "again", "retype", "re type", "reenter", "re enter", "verify", "ulangi", "konfirmasi", "wiederholen",
  "confirmer", "repetir", "confirmar", "(password|passwd|pass|pwd) ?(2|bis|check)",
);
const SIGNUP = any(
  "sign up", "signup", "register", "registration", "registrasi", "create account", "create an account", "create your account", "create my account", "join", "daftar", "pendaftaran", "buat akun",
  "registrieren", "s inscrire", "registrarse",
);
const LOGIN = any(
  "log in", "login", "log on", "logon", "sign in", "signin", "sign on", "continue", "next", "account", "masuk", "lanjut", "lanjutkan", "berikutnya", "sso",
  "anmelden", "connexion", "iniciar sesion", "welcome back",
);
const NEWSLETTER = any("newsletter", "subscribe", "subscription", "berlangganan", "mailing list", "contact", "contact us", "updates", "waitlist", "notify me");

const TEXT_TYPES = new Set(["text", "email", "tel", "number"]);

const complete = (input: HTMLInputElement) => (input.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/);

/** Search boxes and card fields never get anything. */
function forbidden(input: HTMLInputElement, name: string): boolean {
  if (complete(input).some((token) => token.startsWith("cc-"))) return true;
  if (input.type === "search" || input.getAttribute("role") === "searchbox") return true;
  if (input.closest('[role="search"], search')) return true;
  return CARD.test(name) || SEARCH.test(name);
}

const digitsOnly = (input: HTMLInputElement) =>
  input.inputMode === "numeric" ||
  input.type === "number" ||
  input.type === "tel" ||
  /\\d|\[0-9\]/.test(input.getAttribute("pattern") ?? "") ||
  (input.maxLength >= 4 && input.maxLength <= 8);

function isCode(input: HTMLInputElement, name: string): boolean {
  const tokens = complete(input);
  if (tokens.includes("one-time-code")) return true;
  if (tokens.some((token) => /^(username|email|current-password|new-password)$/.test(token))) return false;
  if (NOT_CODE.test(name)) return false;
  if (input.maxLength > 0 && input.maxLength < 4) return false;
  return CODE.test(name) || (CODE_MAYBE.test(name) && input.type !== "password" && digitsOnly(input));
}

/** Rows of one-character boxes, 4 to 8 of them side by side. */
function splitCode(inputs: HTMLInputElement[], names: Map<HTMLInputElement, string>): HTMLInputElement[] {
  let run: HTMLInputElement[] = [];
  const runs: HTMLInputElement[][] = [];
  for (const input of inputs) {
    const single = input.maxLength === 1 && (TEXT_TYPES.has(input.type) || input.type === "password") && !CARD.test(names.get(input)!);
    if (!single) {
      runs.push(run);
      run = [];
    } else run.push(input);
  }
  runs.push(run);
  return runs.find((r) => r.length >= 4 && r.length <= 8 && !r.some((i) => NOT_CODE.test(names.get(i)!))) ?? [];
}

const contains = (group: Element, el: Element) => {
  for (let up: Element | null = el; up; up = parentOf(up)) if (up === group) return true;
  return false;
};

/** What a form says about itself: its names, headings, and buttons. */
function formWords(group: Element): string {
  const parts = [group.getAttribute("id"), group.getAttribute("name"), group.getAttribute("class"), group.getAttribute("action"), group.getAttribute("aria-label")];
  for (const el of group.querySelectorAll('button, input[type="submit"], [role="button"], h1, h2, h3, legend')) {
    parts.push((el instanceof HTMLInputElement ? el.value : el.textContent)?.slice(0, 80) ?? "");
  }
  return words(parts.filter(Boolean).join(" "));
}

/** How sure we are that this names the account. 0 is a field that says it is something else. */
function usernameScore(input: HTMLInputElement, name: string): number {
  const tokens = complete(input);
  if (tokens.includes("username")) return 100;
  if (NOT_USERNAME.test(name)) return 0;
  if (tokens.includes("email")) return 80;
  if (input.type === "email") return 70;
  if (USERNAME.test(name)) return 60;
  return 10;
}

export function find(root: Document, usable: (input: HTMLInputElement) => boolean, focused: Element | null = null): Found {
  const names = new Map<HTMLInputElement, string>();
  const inputs = all(HTMLInputElement, root).filter((input) => {
    if (!TEXT_TYPES.has(input.type) && input.type !== "password") return false;
    const name = nameOf(input);
    if (forbidden(input, name) || !usable(input)) return false;
    names.set(input, name);
    return true;
  });

  const split = splitCode(inputs, names);
  const single = split.length ? undefined : inputs.find((input) => isCode(input, names.get(input)!));
  const code = split.length ? split : single ? [single] : [];

  const passwords = inputs.filter((input) => input.type === "password" && !code.includes(input));
  const texts = inputs.filter((input) => input.type !== "password" && !code.includes(input) && usernameScore(input, names.get(input)!) > 0);

  const bestUsername = (group: Element, password: HTMLInputElement, least: number) => {
    const at = inputs.indexOf(password);
    let best: HTMLInputElement | undefined;
    let score = least - 1;
    for (const input of texts) {
      if (!contains(group, input)) continue;
      const own = usernameScore(input, names.get(input)!);
      if (inputs.indexOf(input) > at && own < 100) continue;
      if (own >= score) [best, score] = [input, own];
    }
    return best;
  };

  let best: Found | undefined;
  let bestScore = -1;
  const seen = new Set<HTMLInputElement>();
  for (const password of passwords) {
    if (seen.has(password)) continue;
    let group: Element | null = formOf(password);
    let username: HTMLInputElement | undefined;
    if (group) username = bestUsername(group, password, 10);
    else {
      // Without a form, the group is the smallest part of the page that also holds a name for the account.
      for (let up = parentOf(password); up; up = parentOf(up)) {
        group = up;
        username = bestUsername(up, password, 60);
        if (username) break;
      }
    }
    if (!group) continue;
    const own = passwords.filter((other) => (formOf(password) ? formOf(other) === group : !formOf(other) && contains(group, other)));
    own.forEach((other) => seen.add(other));

    const found: Found = { kind: "login", username, fresh: [], code: code.filter((input) => contains(group, input)) };
    const has = (input: HTMLInputElement, token: string, pattern: RegExp) => complete(input).includes(token) || pattern.test(names.get(input)!);
    const isOld = (input: HTMLInputElement) => has(input, "current-password", CURRENT);
    const isNew = (input: HTMLInputElement) => !isOld(input) && (has(input, "new-password", FRESH) || REPEAT.test(names.get(input)!));
    const signup = SIGNUP.test(formWords(group));

    if (own.length === 1) {
      const [only] = own;
      // Many login forms say "new-password" only to keep password managers away.
      const fresh = isNew(only) && (FRESH.test(names.get(only)!) || signup) && only !== focused;
      if (fresh) found.fresh = own;
      else found.current = only;
    } else {
      const old = own.find(isOld) ?? (own.length > 2 ? own.find((input) => !isNew(input)) : undefined);
      const rest = own.filter((input) => input !== old);
      if (old) {
        found.current = old;
        found.fresh = rest.slice(0, 2);
      } else if (own.some(isNew) || signup) found.fresh = own.slice(0, 2);
      else found.current = own[0];
    }
    found.kind = found.fresh.length ? (found.current ? "change" : "signup") : "login";

    let score = found.kind === "login" ? 30 : found.kind === "change" ? 20 : 0;
    if (found.current && complete(found.current).includes("current-password")) score += 10;
    if (username) score += 5;
    if (focused && contains(group, focused)) score += 100;
    if (score > bestScore) [best, bestScore] = [found, score];
  }
  if (best) return best;
  if (code.length) return { kind: "code", fresh: [], code };

  let username: HTMLInputElement | undefined;
  let score = 59;
  for (const input of texts) {
    const own = usernameScore(input, names.get(input)!);
    if (own <= score) continue;
    const form = formOf(input);
    if (own < 100) {
      const about = form ? formWords(form) : words(root.title);
      if (NEWSLETTER.test(about) || NEWSLETTER.test(names.get(input)!) || !LOGIN.test(about)) continue;
      if (form && texts.filter((other) => formOf(other) === form).length > 2) continue;
    }
    [username, score] = [input, own];
  }
  return username ? { kind: "username", username, fresh: [], code: [] } : { kind: "none", fresh: [], code: [] };
}

const REFUSAL =
  /incorrect|invalid|wrong|not match|doesn.?t match|try again|failed|unknown (user|account)|salah|tidak (cocok|sesuai|valid)|gagal|coba lagi/i;

/** The form shows an error, so the password that was sent is not the right one. */
export function showsRefusal(found: Found): boolean {
  const field = found.current ?? found.fresh[0];
  if (!field) return false;
  if ([found.username, field].some((input) => input?.getAttribute("aria-invalid") === "true")) return true;
  const area = formOf(field)?.parentElement ?? document.body;
  return [...area.querySelectorAll('[role="alert"], [aria-live], [class*="error" i], [class*="invalid" i], [class*="alert" i], [id*="error" i]')].some(
    (el) => el.checkVisibility() && REFUSAL.test(el.textContent?.slice(0, 300) ?? ""),
  );
}

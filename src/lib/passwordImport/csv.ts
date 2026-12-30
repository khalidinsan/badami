import Papa from "papaparse";
import { buildItem, importedUrl, ImportNotes, type ExtraField, type ParsedFile } from "./build";

/** The names that programs give to a column. Compared in lower case. */
const COLUMNS = {
  name: ["name", "title", "account"],
  url: ["url", "login_uri", "website", "web site", "urls"],
  username: ["username", "login_username", "login name", "user name"],
  password: ["password", "login_password"],
  notes: ["notes", "note", "comments"],
  totp: ["login_totp", "otpauth", "totp", "one-time password"],
  favorite: ["favorite", "favourite"],
  folder: ["folder", "group", "grouping"],
  tags: ["tags"],
  type: ["type"],
  fields: ["fields"],
};
type Column = keyof typeof COLUMNS;

/** Columns that say nothing about the account */
const IGNORED = new Set([
  "reprompt", "archived", "archiveddate", "httprealm", "formactionorigin", "guid", "icon",
  "timecreated", "timelastused", "timepasswordchanged", "last modified", "created", "uuid",
]);

function sourceOf(has: (name: string) => boolean): string | null {
  if (has("login_password")) return "Bitwarden";
  if (has("formactionorigin") || has("httprealm")) return "Firefox";
  if (has("login name") && has("web site")) return "KeePass";
  if (has("title") && has("password")) {
    if (has("group")) return "KeePass";
    if (has("favorite") || has("tags") || has("website")) return "1Password";
    if (has("otpauth") || (has("url") && has("notes"))) return "Safari or Apple Passwords";
  }
  if (has("name") && has("url") && has("username") && has("password")) return "Chrome, Edge, or Brave";
  return has("password") ? "a CSV file" : null;
}

/** The header has no values in it, so the most common separator there is the right one. */
function separatorOf(text: string): string {
  const header = text.slice(0, text.search(/[\r\n]|$/));
  const count = (c: string) => header.split(c).length;
  return [",", ";", "\t"].reduce((best, c) => (count(c) > count(best) ? c : best));
}

/** A comma can also be part of an address, so only one before a new address separates. */
const splitUrls = (text: string) => text.split(/[,\n](?=\s*[a-z][\w+.-]*:\/\/)/i).map((u) => u.trim());

/** Bitwarden puts custom fields in one cell, as "name: value" lines. A value can have several lines. */
function splitFields(text: string): ExtraField[] {
  const found: ExtraField[] = [];
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf(": ");
    // It isn't known which ones are secret, so all of them are kept hidden
    if (at > 0) found.push({ label: line.slice(0, at), value: line.slice(at + 2), sensitive: true });
    else if (found.length > 0) found[found.length - 1].value += `\n${line}`;
    else if (line.trim()) found.push({ label: "Field", value: line, sensitive: true });
  }
  return found;
}

export function parseCsv(input: string): ParsedFile {
  let text = input.replace(/^\uFEFF/, "").trimStart();
  // Excel writes the separator in a line of its own
  const declared = /^sep=(.)\r?\n/i.exec(text);
  if (declared) text = text.slice(declared[0].length);
  // KeePass 1 writes \" and \\ where others write "" and \
  if (/^"?account"?.*"?login name"?/i.test(text)) {
    text = text.replace(/\\(["\\])/g, (_, c) => (c === '"' ? '""' : "\\"));
  }
  const { data, errors } = Papa.parse<string[]>(text, {
    delimiter: declared?.[1] ?? separatorOf(text),
    skipEmptyLines: "greedy",
  });
  const [header = [], ...rows] = data;
  const names = header.map((h) => h.trim().toLowerCase());
  const source = sourceOf((name) => names.includes(name));
  if (!source) {
    throw new Error(
      "This file has no password column that Badami knows. Export it again as CSV from your browser or password manager, and don't change the first line.",
    );
  }
  if (errors.some((e) => e.code === "MissingQuotes")) {
    throw new Error("The file ends in the middle of a value, so a part is missing. Export it again.");
  }

  const at = Object.fromEntries(
    Object.entries(COLUMNS).map(([key, known]) => [key, names.findIndex((n) => known.includes(n))]),
  ) as Record<Column, number>;
  const used = new Set(Object.values(at));
  const others = names.flatMap((name, i) => (used.has(i) || IGNORED.has(name) || !name ? [] : [i]));

  const notes = new ImportNotes();
  const items: ParsedFile["items"] = [];
  for (const row of rows) {
    // A value would be in the wrong column, such as a password in the notes
    if (row.length > names.length || row.length <= at.password) {
      notes.add("A line has the wrong number of values and was left out. Add it yourself");
      continue;
    }
    const get = (column: Column) => row[at[column]] ?? "";
    const isNote = get("type").toLowerCase() === "note" && !get("password");
    const urls = splitUrls(get("url")).filter(Boolean).map((u) => importedUrl(u));
    const username = get("username");
    if (!username && !get("password") && !get("notes") && !get("totp") && !get("name")) continue;
    if (urls[0]?.url.startsWith("chrome://")) {
      notes.add("Firefox's own sign-in was left out, because it isn't a website");
      continue;
    }
    items.push(
      buildItem(
        {
          type: isNote ? "secure_note" : "web_login",
          // Browsers often use the address as the name
          name: /^https?:\/\//.test(get("name")) ? "" : get("name"),
          values: isNote ? { content: get("notes") } : { username, password: get("password") },
          notes: isNote ? null : get("notes"),
          urls,
          totp: get("totp"),
          favorite: /^(?:1|true|yes)$/i.test(get("favorite")),
          tags: [
            // The root group of KeePass is there in every line
            ...get("folder").split("/").filter((g) => !/^(?:root|passwords)$/i.test(g.trim())),
            ...get("tags").split(/[;,]/),
          ],
          extra: [
            ...splitFields(get("fields")),
            ...others.map((i) => ({ label: header[i].trim(), value: row[i] ?? "", sensitive: true })),
          ],
        },
        notes,
      ),
    );
  }
  return { source, items, notes: notes.list() };
}

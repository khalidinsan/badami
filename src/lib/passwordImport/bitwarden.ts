import type { CredentialType, UrlMatch } from "@/types/credential";
import { buildItem, importedUrl, ImportNotes, type ExtraField, type ParsedFile } from "./build";

interface BitwardenItem {
  type: number;
  name?: string | null;
  notes?: string | null;
  favorite?: boolean;
  folderId?: string | null;
  fields?: { name?: string | null; value?: string | null; type: number }[] | null;
  login?: {
    username?: string | null;
    password?: string | null;
    totp?: string | null;
    uris?: { uri?: string | null; match?: number | null }[] | null;
    fido2Credentials?: unknown[] | null;
  } | null;
  card?: Record<string, string | null> | null;
  identity?: Record<string, string | null> | null;
  sshKey?: Record<string, string | null> | null;
  passwordHistory?: unknown[] | null;
}

export interface BitwardenFile {
  encrypted?: boolean;
  folders?: { id: string; name: string }[];
  items: BitwardenItem[];
}

export const isBitwarden = (data: unknown): data is BitwardenFile =>
  typeof data === "object" && data !== null && ("encrypted" in data || "folders" in data);

/** Domain, host, starts with, exact, regular expression, never */
const MATCHES: UrlMatch[] = ["domain", "host", "host", "exact", "never", "never"];

const SECRET_PARTS = /^(?:number|code|ssn|passportNumber|licenseNumber|privateKey)$/;
/** "expMonth" becomes "Exp month" */
const words = (key: string) => {
  const text = key.replace(/([A-Z])/g, (c) => ` ${c.toLowerCase()}`);
  return text[0].toUpperCase() + text.slice(1);
};
const parts = (record: Record<string, string | null> | null | undefined): ExtraField[] =>
  Object.entries(record ?? {}).map(([key, value]) => ({
    label: words(key),
    value: value ? String(value) : "",
    sensitive: SECRET_PARTS.test(key),
  }));

export function parseBitwarden(file: BitwardenFile): ParsedFile {
  if (file.encrypted) {
    throw new Error(
      "This Bitwarden export is encrypted. Export again and choose the format .json, without encryption. Badami offers to delete the file afterwards.",
    );
  }
  const folders = new Map(file.folders?.map((f) => [f.id, f.name]));
  const notes = new ImportNotes();
  const items = (file.items ?? []).map((item) => {
    const { login } = item;
    if (login?.fido2Credentials?.length) notes.add("A passkey can't be taken over. Keep the other app until you made a new one");
    if (item.passwordHistory?.length) notes.add("Older passwords stay behind, only the present one is imported");
    const extra: ExtraField[] = (item.fields ?? [])
      // 3 only points to another value of the same item
      .filter((f) => f.type !== 3)
      .map((f) => ({ label: f.name ?? "", value: f.value ?? "", sensitive: f.type === 1 }));
    const urls = (login?.uris ?? []).flatMap(({ uri, match }) => {
      if (!uri) return [];
      if (match === 4) notes.add("An address with a regular expression is kept, but never fills");
      return [importedUrl(uri, MATCHES[match ?? 0] ?? "domain")];
    });
    const type: CredentialType = item.type === 1 ? "web_login" : "secure_note";
    return buildItem(
      {
        type,
        name: item.name ?? "",
        values:
          type === "web_login"
            ? { username: login?.username, password: login?.password }
            : { content: item.notes },
        notes: type === "web_login" ? item.notes : null,
        urls,
        totp: login?.totp,
        favorite: item.favorite,
        tags: item.folderId ? [folders.get(item.folderId)] : [],
        extra: [...parts(item.card), ...parts(item.identity), ...parts(item.sshKey), ...extra],
      },
      notes,
    );
  });
  return { source: "Bitwarden", items, notes: notes.list() };
}

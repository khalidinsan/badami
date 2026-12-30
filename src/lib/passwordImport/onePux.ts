import type { CredentialType } from "@/types/credential";
import { buildItem, importedUrl, ImportNotes, type ExtraField, type ParsedFile } from "./build";
import { readZipEntry } from "./zip";

interface OnePuxItem {
  favIndex?: number;
  state?: string;
  categoryUuid?: string;
  overview?: { title?: string; url?: string; urls?: { url?: string }[] | null; tags?: string[] | null };
  details?: {
    loginFields?: { value?: string; name?: string; designation?: string; fieldType?: string }[] | null;
    notesPlain?: string | null;
    password?: string | null;
    sections?: { title?: string; fields?: { title?: string; id?: string; value?: Record<string, unknown> }[] | null }[] | null;
    passwordHistory?: unknown[] | null;
    documentAttributes?: unknown;
  };
}

interface OnePuxFile {
  accounts?: { vaults?: { attrs?: { name?: string }; items?: OnePuxItem[] }[] }[];
}

/** Categories of 1Password with a type of their own. The others become notes with fields. */
const TYPES: Record<string, CredentialType> = {
  "001": "web_login",
  "005": "web_login",
  "102": "database",
  "110": "server_access",
  "111": "email",
  "112": "api_key",
  "100": "license",
};
/** Their fields that Badami knows by another name */
const FIELD_KEYS: Partial<Record<CredentialType, Record<string, string>>> = {
  database: { hostname: "host", port: "port", database: "database_name", username: "username", password: "password" },
  server_access: { url: "host", username: "username", password: "password" },
  email: { pop_username: "email_address", pop_password: "password", smtp_server: "smtp_host", smtp_port: "smtp_port", pop_server: "imap_host" },
  api_key: { credential: "value" },
  license: { reg_code: "license_key", reg_name: "registered_to" },
};
const HIDDEN = new Set(["concealed", "creditCardNumber", "sshKey"]);

function textOf(kind: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  if (kind === "date") return new Date(Number(value) * 1000).toISOString().slice(0, 10);
  if (kind === "monthYear") return String(value).replace(/^(\d{4})(\d{2})$/, "$1-$2");
  if (kind === "email" && typeof value === "object") {
    return String((value as { email_address?: string }).email_address ?? "");
  }
  if (kind === "sshKey" && typeof value === "object") {
    return String((value as { privateKey?: string }).privateKey ?? "");
  }
  if (typeof value === "object") {
    return Object.values(value).filter((v) => typeof v === "string" && v).join(", ");
  }
  return String(value);
}

export async function parseOnePux(bytes: Uint8Array): Promise<ParsedFile> {
  const text = await readZipEntry(bytes, "export.data");
  if (text === null) throw new Error("This isn't a 1Password export: the part with the items is missing.");
  return parseOnePuxData(JSON.parse(text) as OnePuxFile);
}

export function parseOnePuxData(file: OnePuxFile): ParsedFile {
  const notes = new ImportNotes();
  const vaults = (file.accounts ?? []).flatMap((a) => a.vaults ?? []);
  const items = vaults.flatMap((vault) =>
    (vault.items ?? []).map((item) => {
      const { overview = {}, details = {} } = item;
      const type = TYPES[item.categoryUuid ?? ""] ?? "secure_note";
      if (details.documentAttributes) notes.add("An attached file stays behind. Save it from 1Password yourself");
      if (details.passwordHistory?.length) notes.add("Older passwords stay behind, only the present one is imported");

      const values: Record<string, string> = {};
      const extra: ExtraField[] = [];
      let totp = "";
      for (const field of details.loginFields ?? []) {
        if (field.designation === "username" || field.designation === "password") {
          values[field.designation] ||= field.value ?? "";
        } else if (field.value && !/^(?:C|B|S|I)$/.test(field.fieldType ?? "")) {
          extra.push({ label: field.name ?? "", value: field.value, sensitive: field.fieldType === "P" });
        }
      }
      if (details.password) values.password ||= details.password;
      for (const section of details.sections ?? []) {
        for (const { id = "", title = "", value = {} } of section.fields ?? []) {
          const [kind, raw] = Object.entries(value)[0] ?? [];
          const shown = kind ? textOf(kind, raw) : "";
          if (!kind || !shown) continue;
          const known = FIELD_KEYS[type]?.[id];
          if (kind === "totp" && !totp) totp = shown;
          else if (kind === "file") notes.add("An attached file stays behind. Save it from 1Password yourself");
          else if (known && !values[known]) values[known] = shown;
          else {
            extra.push({ label: title || section.title || id, value: shown, sensitive: HIDDEN.has(kind) || kind === "totp" });
          }
        }
      }
      if (type === "secure_note") values.content = details.notesPlain ?? "";
      const urls = [overview.url, ...(overview.urls ?? []).map((u) => u.url)]
        .filter((u): u is string => !!u)
        .map((u) => importedUrl(u));
      return buildItem(
        {
          type,
          name: overview.title ?? "",
          values,
          notes: type === "secure_note" ? null : details.notesPlain,
          urls,
          totp,
          favorite: !!item.favIndex,
          tags: [
            ...(overview.tags ?? []),
            vaults.length > 1 ? vault.attrs?.name : null,
            item.state === "archived" ? "Archived" : null,
          ],
          extra,
        },
        notes,
      );
    }),
  );
  return { source: "1Password", items, notes: notes.list() };
}

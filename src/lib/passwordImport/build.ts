import { CREDENTIAL_FIELD_SCHEMAS, customFieldKey, mappedColumns } from "@/lib/credentialTypes";
import { parseTotp } from "@/lib/credentialTotp";
import type { CredentialInput } from "@/stores/credentialStore";
import type { CredentialType, ItemUrl } from "@/types/credential";

/** What a file holds, before it is compared with the vault. */
export interface ParsedFile {
  /** Where the file is from, such as "Chrome, Edge, or Brave" */
  source: string;
  items: CredentialInput[];
  /** What couldn't be taken over. Never holds a value from the file. */
  notes: string[];
}

export interface ExtraField {
  label: string;
  value: string;
  sensitive?: boolean;
}

interface Draft {
  type?: CredentialType;
  name: string;
  /** Values by the field keys of the type */
  values?: Record<string, string | null | undefined>;
  urls?: ItemUrl[];
  /** A setup key or an otpauth:// link */
  totp?: string | null;
  notes?: string | null;
  favorite?: boolean;
  tags?: (string | null | undefined)[];
  expiresAt?: string | null;
  extra?: ExtraField[];
}

/** Collects what couldn't be taken over, said once with a count. */
export class ImportNotes {
  private counts = new Map<string, number>();
  add(text: string) {
    this.counts.set(text, (this.counts.get(text) ?? 0) + 1);
  }
  list(): string[] {
    return [...this.counts].map(([text, count]) => (count === 1 ? text : `${text} (${count} items)`));
  }
}

/** The host of an address without "www.", or null */
export function hostOf(url: string): string | null {
  try {
    const { host } = new URL(/^[a-z][\w+.-]*:\/\//i.test(url) ? url : `https://${url}`);
    return host.replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

/** App ids such as androidapp://com.example can't be a web page */
export const importedUrl = (url: string, match: ItemUrl["match"] = "domain"): ItemUrl => ({
  url: url.trim(),
  match: /^(?:https?:\/\/|[^:/]+(?::\d+)?(?:\/|$))/i.test(url.trim()) ? match : "never",
});

/** The input of `credential_import` for one item. Everything that has a value ends up in it. */
export function buildItem(draft: Draft, notes: ImportNotes): CredentialInput {
  const type = draft.type ?? "web_login";
  const schema = CREDENTIAL_FIELD_SCHEMAS[type];
  const urls = (draft.urls ?? []).filter(
    (u, i, all) => u.url && all.findIndex((o) => o.url === u.url) === i,
  );
  const values: Record<string, string> = {};
  const extra = [...(draft.extra ?? [])];
  const urlKey = schema.find((f) => f.mapTo === "url")?.key;
  for (const [key, value] of Object.entries(draft.values ?? {})) {
    if (!value) continue;
    if (schema.some((f) => f.key === key)) values[key] = value;
    else extra.push({ label: key[0].toUpperCase() + key.slice(1), value, sensitive: key === "password" });
  }
  if (urlKey && urls[0]) values[urlKey] = urls[0].url;

  let totp: CredentialInput["totp"];
  if (draft.totp?.trim()) {
    try {
      totp = parseTotp(draft.totp);
    } catch {
      extra.push({ label: "One-time code key", value: draft.totp.trim(), sensitive: true });
      notes.add("A one-time code uses a kind that Badami can't make. Its key is kept as a hidden field");
    }
  }

  const fields: CredentialInput["fields"] = schema.map(({ key, label, sensitive }) => ({
    key,
    label,
    sensitive,
    value: values[key] ?? "",
  }));
  for (const { label, value, sensitive } of extra) {
    if (!value) continue;
    const key = customFieldKey(label, fields.map((f) => f.key));
    fields.push({ key, label: label.trim() || "Field", sensitive: !!sensitive, value });
  }

  return {
    id: null,
    project_id: null,
    type,
    name:
      draft.name.trim() ||
      (urls[0] && hostOf(urls[0].url)) ||
      draft.values?.username ||
      "Item without a name",
    ...mappedColumns(type, values),
    urls,
    favorite: draft.favorite ?? false,
    environment: "none",
    tags: [...new Set((draft.tags ?? []).map((t) => t?.trim()).filter((t): t is string => !!t))],
    expires_at: draft.expiresAt ?? null,
    notes: draft.notes?.trim() ? draft.notes : null,
    fields,
    env_vars: [],
    removed_env_vars: [],
    ...(totp && { totp }),
  };
}

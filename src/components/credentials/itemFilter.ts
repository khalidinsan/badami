import { ENVIRONMENT_LABELS, type CredentialEnvironment, type CredentialType } from "@/types/credential";
import type { CredentialRow } from "@/types/db";
import type { HealthItem } from "./useVaultHealth";
import { TYPE_META } from "./credentialMeta";

/** Older passwords are listed as old. Changing one that is strong and only used once has little use. */
export const OLD_DAYS = 365;

export const STATES = {
  all: "Everything",
  favorite: "Favorites",
  weak: "Weak password",
  reused: "Reused password",
  old: "Old password",
  no_totp: "No one-time code",
  trash: "In the trash",
} as const;
export type ItemState = keyof typeof STATES;
export const needsHealth = (state: ItemState) => state === "weak" || state === "reused" || state === "old";

export type SortKey = "name" | "type" | "created" | "updated" | "used" | "expiry";

export interface ItemFilter {
  search: string;
  type: string;
  state: ItemState;
  environment: string;
  /** Project id, "all", or "none" */
  project: string;
}

/** The name to show. Without the right key it isn't known. */
export const itemName = (c: Pick<CredentialRow, "name" | "damaged">) =>
  c.damaged ? c.name || "Damaged item" : c.name;

export const itemTags = (c: CredentialRow): string[] => (c.tags ? (JSON.parse(c.tags) as string[]) : []);

function searchText(c: CredentialRow, projectName?: string): string {
  const environment = (c.environment ?? "none") as CredentialEnvironment;
  return [
    itemName(c),
    c.username,
    c.url,
    ...c.urls.map((u) => u.url),
    c.service_name,
    c.notes,
    ...itemTags(c),
    TYPE_META[c.type as CredentialType].name,
    environment !== "none" && ENVIRONMENT_LABELS[environment],
    projectName,
  ]
    .filter(Boolean)
    .join("\n")
    .toLowerCase();
}

/** The items that fit, each with all words of the search. `list` is the trash for that state. */
export function filterItems(
  list: CredentialRow[],
  filter: ItemFilter,
  health: Map<string, HealthItem>,
  projectName: (c: CredentialRow) => string | undefined,
): CredentialRow[] {
  const words = filter.search.toLowerCase().split(/\s+/).filter(Boolean);
  const inState = (c: CredentialRow) => {
    const found = health.get(c.id);
    switch (filter.state) {
      case "favorite":
        return c.favorite === 1;
      case "weak":
        return !!found?.weak;
      case "reused":
        return !!found && found.reusedWith.length > 0;
      case "old":
        return !!found && found.oldDays >= OLD_DAYS;
      case "no_totp":
        return c.type === "web_login" && c.has_totp !== 1;
      default:
        return true;
    }
  };
  return list.filter((c) => {
    if (filter.type !== "all" && c.type !== filter.type) return false;
    if (filter.environment !== "all" && (c.environment ?? "none") !== filter.environment) return false;
    if (filter.project !== "all" && (c.project_id ?? "none") !== filter.project) return false;
    if (!inState(c)) return false;
    const text = words.length > 0 ? searchText(c, projectName(c)) : "";
    return words.every((word) => text.includes(word));
  });
}

export function sortItems(list: CredentialRow[], key: SortKey): CredentialRow[] {
  const newest = (a: string | null, b: string | null) => (b ?? "").localeCompare(a ?? "");
  const byName = (a: CredentialRow, b: CredentialRow) =>
    itemName(a).localeCompare(itemName(b), undefined, { sensitivity: "base", numeric: true });
  const compare: Record<SortKey, (a: CredentialRow, b: CredentialRow) => number> = {
    name: byName,
    type: (a, b) => a.type.localeCompare(b.type),
    created: (a, b) => newest(a.created_at, b.created_at),
    updated: (a, b) => newest(a.updated_at, b.updated_at),
    used: (a, b) => newest(a.last_used_at, b.last_used_at),
    expiry: (a, b) => (a.expires_at ?? "9999").localeCompare(b.expires_at ?? "9999"),
  };
  return [...list].sort((a, b) => compare[key](a, b) || byName(a, b));
}

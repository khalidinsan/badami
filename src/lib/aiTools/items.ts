import { invoke } from "@tauri-apps/api/core";
import { getCollectionById, getRequestById } from "@/db/queries/api";
import { getConnectionById } from "@/db/queries/dbClient";
import { getPageById } from "@/db/queries/pages";
import { getProjectById } from "@/db/queries/projects";
import { getServerById } from "@/db/queries/servers";
import { getTaskById } from "@/db/queries/tasks";
import { openTarget } from "@/lib/openTarget";
import { isVaultLocked, readCredential } from "@/lib/vaultItems";
import { useDbStore } from "@/stores/dbStore";
import type { ListSitesResult } from "@/types/localDev";
import { describeTarget, readGrant } from "./databaseShared";
import { ITEM_KINDS, type Approval, type ItemKind, type ItemRef } from "./types";

/** Kinds that have a place to be shown. The chat links to `ItemKind`s only. */
export type OpenableKind = ItemKind | "api_collection";

/** Link the model can use in its answers. The chat opens it with `openItem`. */
export const itemUrl = ({ kind, id }: Pick<ItemRef, "kind" | "id">) =>
  `badami://${kind}/${encodeURIComponent(id)}`;

export function parseItemUrl(url: string): Pick<ItemRef, "kind" | "id"> | null {
  const match = /^badami:\/\/([a-z_]+)\/([^/?#\s]+)$/.exec(url);
  const kind = ITEM_KINDS.find((k) => k === match?.[1]);
  if (!match || !kind) return null;
  try {
    return { kind, id: decodeURIComponent(match[2]) };
  } catch {
    return null;
  }
}

interface Target {
  title: string;
  path: string;
}

const selected = (page: string, id: string) => `/${page}?selected=${encodeURIComponent(id)}`;
const inProject = (path: string, name: string) => `${path}?title=${encodeURIComponent(name)}`;

const named =
  (page: string, load: (id: string) => Promise<{ name: string } | undefined>) =>
  async (id: string): Promise<Target | undefined> => {
    const row = await load(id);
    return row && { title: row.name, path: selected(page, id) };
  };

const TARGETS: Record<OpenableKind, (id: string) => Promise<Target | undefined>> = {
  project: async (id) => {
    const project = await getProjectById(id);
    return project && { title: project.name, path: inProject(`/projects/${id}`, project.name) };
  },
  page: async (id) => {
    const page = await getPageById(id);
    const project = page && (await getProjectById(page.project_id));
    return (
      project && {
        title: page.title,
        path: inProject(`/projects/${project.id}/pages/${id}`, project.name),
      }
    );
  },
  task: async (id) => {
    const task = await getTaskById(id);
    return task && { title: task.title, path: selected("tasks", id) };
  },
  server: named("servers", getServerById),
  credential: async (id) => {
    const path = selected("credentials", id);
    try {
      const item = await readCredential(id);
      return item ? { title: item.credential.name, path } : undefined;
    } catch (err) {
      // The page asks to unlock, and shows the item after that
      if (isVaultLocked(err)) return { title: "Credentials", path };
      throw err;
    }
  },
  api_request: named("api", getRequestById),
  api_collection: named("api", getCollectionById),
  db_connection: named("database", getConnectionById),
  local_site: named("local-dev", async (name) =>
    (await invoke<ListSitesResult>("ld_list_sites")).sites.find((site) => site.name === name),
  ),
};

/**
 * What to ask before opening an item. Showing a database connection connects to
 * it, so the question names where it really goes. Null when nothing is needed.
 */
export async function openApproval(kind: OpenableKind, id: string): Promise<Approval | null> {
  if (kind !== "db_connection" || useDbStore.getState().activePoolIds.has(id)) return null;
  const connection = await getConnectionById(id);
  if (!connection) return null;
  return {
    title: `Open and connect to “${connection.name}”?`,
    description: await describeTarget(connection),
    confirmLabel: "Connect",
    remember: await readGrant(connection),
  };
}

/** Show an item in its own page and return its title. Rejects when it no longer exists. */
export async function openRecord(kind: OpenableKind, id: string): Promise<string> {
  const target = await TARGETS[kind](id);
  if (!target) throw new Error(`This ${kind.replace("_", " ")} no longer exists.`);
  openTarget(target.path);
  return target.title;
}

/** Show an item in its own page. Rejects when it no longer exists. */
export async function openItem({ kind, id }: Pick<ItemRef, "kind" | "id">): Promise<void> {
  await openRecord(kind, id);
}

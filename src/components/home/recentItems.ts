import { db } from "@/db/client";
import type { TileName } from "@/components/ui/app-tile";
import { getHistory } from "@/db/queries/api";
import { getConnections } from "@/db/queries/dbClient";
import { getAllServers } from "@/db/queries/servers";

export interface RecentItem {
  id: string;
  tile: TileName;
  title: string;
  detail: string;
  at: string;
  /** Opened with `openTarget` */
  route: string;
}

const SHOWN = 4;
/** So that one busy place doesn't push out the others */
const PER_KIND = 2;

async function recentPages(): Promise<RecentItem[]> {
  const pages = await db
    .selectFrom("pages")
    .innerJoin("projects", "projects.id", "pages.project_id")
    .select(["pages.id", "pages.title", "pages.updated_at", "pages.project_id", "projects.name as project"])
    .orderBy("pages.updated_at", "desc")
    .limit(PER_KIND)
    .execute();
  return pages.map((p) => ({
    id: `page:${p.id}`,
    tile: "projects",
    title: p.title || "Untitled",
    detail: `Page in ${p.project}`,
    at: p.updated_at,
    route: `/projects/${p.project_id}/pages/${p.id}?title=${encodeURIComponent(p.project)}`,
  }));
}

async function recentRequests(): Promise<RecentItem[]> {
  const seen = new Set<string>();
  const items: RecentItem[] = [];
  for (const entry of await getHistory(null, 20)) {
    if (!entry.request_id || seen.has(entry.request_id)) continue;
    seen.add(entry.request_id);
    // Without the host, and without the query, which can hold keys
    const path = entry.url.replace(/^[a-z]+:\/\/[^/?#]+/i, "").replace(/[?#].*$/s, "") || "/";
    const time = entry.elapsed_ms === null ? "" : ` in ${Math.round(entry.elapsed_ms)} ms`;
    items.push({
      id: `api:${entry.request_id}`,
      tile: "api",
      title: `${entry.method} ${path}`,
      detail: entry.status_code === null ? "No response" : `Answered ${entry.status_code}${time}`,
      at: entry.sent_at,
      route: `/api?selected=${encodeURIComponent(entry.request_id)}`,
    });
    if (items.length === PER_KIND) break;
  }
  return items;
}

/** Newest first */
const byLastConnected = <T extends { last_connected_at: string | null }>(rows: T[]) =>
  rows
    .flatMap((row) => (row.last_connected_at ? [{ row, at: row.last_connected_at }] : []))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, PER_KIND);

async function recentServers(): Promise<RecentItem[]> {
  return byLastConnected(await getAllServers()).map(({ row, at }) => ({
    id: `server:${row.id}`,
    tile: "servers",
    title: row.name,
    detail: `${row.username}@${row.host}`,
    at,
    route: `/servers?selected=${encodeURIComponent(row.id)}`,
  }));
}

async function recentDatabases(): Promise<RecentItem[]> {
  return byLastConnected(await getConnections()).map(({ row, at }) => ({
    id: `db:${row.id}`,
    tile: "database",
    title: row.name,
    detail: row.host ? `Database on ${row.host}` : "Database file",
    at,
    route: `/database?selected=${encodeURIComponent(row.id)}`,
  }));
}

/** What the user worked on last, from every place that keeps track of it. */
export async function loadRecentItems(): Promise<RecentItem[]> {
  const results = await Promise.allSettled([
    recentPages(),
    recentRequests(),
    recentServers(),
    recentDatabases(),
  ]);
  return results
    .flatMap((result) => {
      if (result.status === "fulfilled") return result.value;
      console.error("Couldn't load recent items", result.reason);
      return [];
    })
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, SHOWN);
}

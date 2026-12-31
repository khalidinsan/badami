import about from "@/assets/tiles/about.webp";
import ai from "@/assets/tiles/ai.webp";
import api from "@/assets/tiles/api.webp";
import credentials from "@/assets/tiles/credentials.webp";
import database from "@/assets/tiles/database.webp";
import home from "@/assets/tiles/home.webp";
import localdev from "@/assets/tiles/localdev.webp";
import planning from "@/assets/tiles/planning.webp";
import projects from "@/assets/tiles/projects.webp";
import servers from "@/assets/tiles/servers.webp";
import settings from "@/assets/tiles/settings.webp";
import shelf from "@/assets/tiles/shelf.webp";
import stats from "@/assets/tiles/stats.webp";
import sync from "@/assets/tiles/sync.webp";
import tasks from "@/assets/tiles/tasks.webp";
import today from "@/assets/tiles/today.webp";
import { cn } from "@/lib/utils";

const TILES = { about, ai, api, credentials, database, home, localdev, planning, projects, servers, settings, shelf, stats, sync, tasks, today };
export type TileName = keyof typeof TILES;

/** The glass icon of a module. Set the size with a class, such as `size-6`. */
export function AppTile({ name, className }: { name: TileName; className?: string }) {
  return (
    <img
      src={TILES[name]}
      alt=""
      draggable={false}
      className={cn("size-6 max-w-none shrink-0 object-contain select-none", className)}
    />
  );
}

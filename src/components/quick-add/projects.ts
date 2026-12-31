import { useCallback, useEffect, useState } from "react";
import dayjs from "dayjs";
import { sql } from "kysely";
import { db } from "@/db/client";
import { toastError } from "@/lib/errors";

export interface QuickProject {
  id: string;
  name: string;
  color: string | null;
  /** The last change of the project, its tasks, or its pages */
  usedAt: string;
}

/** The projects that are active, the last used first */
export async function loadQuickProjects(): Promise<QuickProject[]> {
  return await db
    .selectFrom("projects")
    .select((eb) => [
      "id",
      "name",
      "color",
      sql<string>`max(${eb.ref("projects.updated_at")}, ${eb.fn.coalesce(
        eb
          .selectFrom("tasks")
          .select((t) => t.fn.max("tasks.updated_at").as("at"))
          .whereRef("tasks.project_id", "=", "projects.id"),
        sql.lit(""),
      )}, ${eb.fn.coalesce(
        eb
          .selectFrom("pages")
          .select((p) => p.fn.max("pages.updated_at").as("at"))
          .whereRef("pages.project_id", "=", "projects.id"),
        sql.lit(""),
      )})`.as("usedAt"),
    ])
    .where("status", "=", "active")
    .orderBy("usedAt", "desc")
    .execute();
}

/** Loaded once. `reload` keeps the old ones until the new ones are there. */
export function useQuickProjects() {
  const [projects, setProjects] = useState<QuickProject[]>([]);
  const reload = useCallback(() => {
    loadQuickProjects().then(setProjects, (err) => toastError("Couldn't load your projects", err));
  }, []);
  useEffect(reload, [reload]);
  return { projects, reload };
}

export function lastUsed({ usedAt }: QuickProject): string {
  const days = dayjs().startOf("day").diff(dayjs(usedAt).startOf("day"), "day");
  if (days <= 0) return "Last used today";
  if (days === 1) return "Last used yesterday";
  if (days < 30) return `Last used ${days} days ago`;
  return `Last used ${dayjs(usedAt).format("MMM D, YYYY")}`;
}

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** "eof" finds "E-Office". Names that start with the text come first. */
export function matchProjects<T extends { name: string }>(projects: T[], query: string): T[] {
  const wanted = plain(query);
  if (!wanted) return query.trim() ? [] : projects;
  const found = projects
    .map((project) => ({ project, at: plain(project.name).indexOf(wanted) }))
    .filter(({ at }) => at !== -1);
  return found.sort((a, b) => Number(a.at > 0) - Number(b.at > 0)).map(({ project }) => project);
}

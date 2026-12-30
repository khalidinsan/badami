import { useCallback, useEffect, useRef, useState } from "react";
import { sql } from "kysely";
import { useTabActive } from "@/components/layout/TabActive";
import { db } from "@/db/client";
import { useDataChanged } from "@/lib/dataEvents";

export interface ProjectSummary {
  /** Newest change to the project or one of its pages */
  editedAt: string;
  /** Top-level tasks, without cancelled ones */
  tasks: number;
  tasksDone: number;
  /** What is linked, such as "2 servers" */
  links: string[];
}

const LINKS = [
  { table: "server_credentials", one: "server", many: "servers" },
  { table: "db_connections", one: "database", many: "databases" },
  { table: "api_collections", one: "API", many: "APIs" },
  { table: "credentials", one: "credential", many: "credentials" },
  { table: "local_dev_sites", one: "local site", many: "local sites" },
] as const;

/** One grouped query per table, whatever the number of projects. */
async function loadSummaries(): Promise<Map<string, ProjectSummary>> {
  const [projects, pages, tasks, ...links] = await Promise.all([
    db.selectFrom("projects").select(["id", "updated_at"]).execute(),
    db
      .selectFrom("pages")
      .select("project_id")
      .select(db.fn.max("updated_at").as("updated_at"))
      .groupBy("project_id")
      .execute(),
    db
      .selectFrom("tasks")
      .select("project_id")
      .select(db.fn.countAll<number>().as("count"))
      .select(sql<number>`SUM(status = 'done')`.as("done"))
      .where("project_id", "is not", null)
      .where("parent_id", "is", null)
      .where("status", "!=", "cancelled")
      .groupBy("project_id")
      .execute(),
    ...LINKS.map(({ table }) =>
      db
        .selectFrom(table)
        .select("project_id")
        .select(db.fn.countAll<number>().as("count"))
        .where("project_id", "is not", null)
        .$if(table === "credentials", (qb) => qb.where(sql<boolean>`deleted_at IS NULL`))
        .groupBy("project_id")
        .execute(),
    ),
  ]);

  const summaries = new Map<string, ProjectSummary>(
    projects.map((p) => [p.id, { editedAt: p.updated_at, tasks: 0, tasksDone: 0, links: [] }]),
  );
  for (const { project_id, updated_at } of pages) {
    const summary = summaries.get(project_id);
    if (summary && updated_at > summary.editedAt) summary.editedAt = updated_at;
  }
  for (const { project_id, count, done } of tasks) {
    const summary = summaries.get(project_id!);
    if (summary) Object.assign(summary, { tasks: Number(count), tasksDone: Number(done) });
  }
  links.forEach((rows, i) => {
    for (const { project_id, count } of rows) {
      const n = Number(count);
      summaries.get(project_id!)?.links.push(`${n} ${n === 1 ? LINKS[i].one : LINKS[i].many}`);
    }
  });
  return summaries;
}

/** Progress and links of every project. Null until loaded: the cards do without it. */
export function useProjectSummaries() {
  const { isActive } = useTabActive();
  const [summaries, setSummaries] = useState<Map<string, ProjectSummary> | null>(null);
  const run = useRef(0);

  const reload = useCallback(async () => {
    const current = ++run.current;
    try {
      const loaded = await loadSummaries();
      if (current === run.current) setSummaries(loaded);
    } catch (err) {
      console.error("Failed to load project summaries", err);
    }
  }, []);

  // The page stays mounted while hidden, so it catches up when it is shown again.
  useEffect(() => {
    if (isActive) void reload();
    return () => {
      run.current++;
    };
  }, [isActive, reload]);
  useDataChanged(["projects", "pages", "tasks", "servers", "credentials", "connections", "api"], () => {
    if (isActive) void reload();
  });

  return summaries;
}

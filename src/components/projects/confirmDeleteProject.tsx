import { CircleCheck, Trash2 } from "lucide-react";
import { getProjectUsage, type ProjectUsage } from "@/db/queries/projects";
import { confirmAction } from "@/lib/confirm";
import { toastError } from "@/lib/errors";
import { useProjectStore } from "@/stores/projectStore";
import type { ProjectRow } from "@/types/db";

const count = (n: number, one: string, many = `${one}s`) => (n ? [`${n} ${n === 1 ? one : many}`] : []);

const goneWith = ({ pages, commands }: ProjectUsage) => [...count(pages, "page"), ...count(commands, "saved command")];
const keptFrom = (usage: ProjectUsage) => [
  ...count(usage.tasks, "task"),
  ...count(usage.servers, "server"),
  ...count(usage.credentials, "credential"),
  ...count(usage.connections, "database connection"),
  ...count(usage.collections, "API collection"),
  ...count(usage.sites, "local site"),
];

/** What deleting a project takes with it, and what it only unlinks, in sentences for the assistant. */
export function describeLoss(usage: ProjectUsage): string {
  const linked = keptFrom(usage);
  const deleted = ["notes", ...goneWith(usage)];
  const last = deleted.length > 1 ? ` and ${deleted.pop()}` : "";
  const lost = `The project's ${deleted.join(", ")}${last} will be permanently deleted.`;
  if (linked.length === 0) return `${lost} This can't be undone.`;
  return `${lost} You keep its ${linked.join(", ")}, but no longer linked to a project. This can't be undone.`;
}

function Losses({ usage }: { usage: ProjectUsage }) {
  const kept = keptFrom(usage);
  const column = "min-w-0 flex-1 rounded-2xl bg-well px-3.5 py-3 text-[13px] leading-5 text-ink-2";
  const head = "mb-1 flex items-center gap-1.5 font-semibold [&_svg]:size-4";
  return (
    <div className="flex gap-2.5">
      <div className={column}>
        <p className={`${head} text-danger-ink`}>
          <Trash2 />
          Gone for good
        </p>
        <ul>
          <li>The notes</li>
          {goneWith(usage).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </div>
      {kept.length > 0 && (
        <div className={column}>
          <p className={`${head} text-success-ink`}>
            <CircleCheck />
            Stays, without a project
          </p>
          <ul>
            {kept.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Ask, naming what is lost, then delete. True when the project was deleted. */
export async function confirmDeleteProject(project: Pick<ProjectRow, "id" | "name" | "status">): Promise<boolean> {
  let usage: ProjectUsage;
  try {
    usage = await getProjectUsage(project.id);
  } catch (err) {
    toastError("Couldn't delete the project", err);
    return false;
  }
  return confirmAction({
    title: `Delete the project “${project.name}”?`,
    description:
      project.status === "archived"
        ? "This can't be undone."
        : "This can't be undone. Archive it instead to keep everything.",
    body: <Losses usage={usage} />,
    confirmLabel: "Delete project",
    destructive: true,
    run: () => useProjectStore.getState().deleteProject(project.id),
    runningLabel: "Deleting",
    failedTitle: "Couldn't delete the project",
  });
}

import { getProjectUsage, type ProjectUsage } from "@/db/queries/projects";
import { confirmAction } from "@/lib/confirm";
import { toastError } from "@/lib/errors";
import { useProjectStore } from "@/stores/projectStore";

const count = (n: number, one: string, many = `${one}s`) => (n ? [`${n} ${n === 1 ? one : many}`] : []);

/** What deleting a project takes with it, and what it only unlinks. */
export function describeLoss({ pages, commands, ...kept }: ProjectUsage): string {
  const linked = [
    ...count(kept.tasks, "task"),
    ...count(kept.servers, "server"),
    ...count(kept.credentials, "credential"),
    ...count(kept.connections, "database connection"),
    ...count(kept.collections, "API collection"),
    ...count(kept.sites, "local site"),
  ];
  const deleted = ["notes", ...count(pages, "page"), ...count(commands, "saved command")];
  const last = deleted.length > 1 ? ` and ${deleted.pop()}` : "";
  const lost = `The project's ${deleted.join(", ")}${last} will be permanently deleted.`;
  if (linked.length === 0) return `${lost} This can't be undone.`;
  return `${lost} You keep its ${linked.join(", ")}, but no longer linked to a project. This can't be undone.`;
}

/** Ask, naming what is lost, then delete. True when the project was deleted. */
export async function confirmDeleteProject(project: { id: string; name: string }): Promise<boolean> {
  try {
    const confirmed = await confirmAction({
      title: `Delete "${project.name}"?`,
      description: describeLoss(await getProjectUsage(project.id)),
      confirmLabel: "Delete project",
      destructive: true,
    });
    if (!confirmed) return false;
    await useProjectStore.getState().deleteProject(project.id);
    return true;
  } catch (err) {
    toastError("Couldn't delete project", err);
    return false;
  }
}

import * as pageQueries from "@/db/queries/pages";
import { cancelAutosave, flushAutosave, hasPendingAutosave } from "@/lib/autosave";
import { pageContentKey, pageTitleKey } from "@/lib/contentDrafts";
import { emitDataChanged } from "@/lib/dataEvents";
import { useAppTabStore } from "@/stores/appTabStore";
import type { PageRow } from "@/types/db";

/** Rename a page, or change its category or project. Rejects on failure. */
export async function changePage(
  { id, project_id }: Pick<PageRow, "id" | "project_id">,
  data: Partial<Pick<PageRow, "title" | "category" | "project_id" | "sort_order">>,
) {
  // Otherwise an older title that is still being saved could win.
  if (data.title !== undefined) {
    await flushAutosave(pageTitleKey(id));
    if (hasPendingAutosave(pageTitleKey(id))) {
      throw new Error("The page title has an edit that could not be saved yet. Nothing was changed.");
    }
  }
  await pageQueries.updatePage(id, data);
  if (data.project_id && data.project_id !== project_id) {
    useAppTabStore.getState().leavePage(project_id, id);
  }
  emitDataChanged("pages", id);
}

/** Deletes the page and leaves it where it is open. Rejects on failure. */
export async function deletePage({ id, project_id }: Pick<PageRow, "id" | "project_id">) {
  const autosaves = [pageContentKey(id), pageTitleKey(id)];
  // Let a running save finish, so it doesn't fail on a page that is gone.
  await Promise.all(autosaves.map(flushAutosave));
  await pageQueries.deletePage(id);
  autosaves.forEach(cancelAutosave);
  useAppTabStore.getState().leavePage(project_id, id);
  emitDataChanged("pages", id);
}

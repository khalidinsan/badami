import { useMemo } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { FolderPlus } from "lucide-react";
import { toast } from "sonner";
import { confirmAction } from "@/lib/confirm";
import { toastError } from "@/lib/errors";
import { exportPostman } from "@/lib/postmanImporter";
import { findRequest, saveDrafts, useApiStore } from "@/stores/apiStore";
import { useProjectStore } from "@/stores/projectStore";
import type { ApiCollectionRow, ApiFolderRow, ApiRequestRow } from "@/types/db";
import type { NameRequest } from "./NameDialog";

interface Dialogs {
  askName: (request: NameRequest) => void;
  editVariables: (collectionId: string) => void;
  /** A collection is being written to a file */
  setExporting: (exporting: boolean) => void;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

const upperFirst = (text: string) => text[0].toUpperCase() + text.slice(1);

/** "A", "A and B", "A, B, and C" */
function list(items: string[]): string {
  if (items.length < 3) return items.join(" and ");
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

const quoted = (name: string) => `“${name}”`;

/** Actions in progress, so that a second click doesn't repeat them */
const running = new Set<string>();

/** True when it worked */
async function run(key: string, failure: string, action: () => Promise<unknown>): Promise<boolean> {
  if (running.has(key)) return false;
  running.add(key);
  try {
    await action();
    return true;
  } catch (err) {
    toastError(failure, err);
    return false;
  } finally {
    running.delete(key);
  }
}

/** What the menus of the sidebar do. Pass stable callbacks. */
export function useApiTreeActions({ askName, editVariables, setExporting }: Dialogs) {
  return useMemo(() => {
    const store = useApiStore.getState;

    return {
      addRequest: (collectionId: string, folderId: string | null) =>
        run(`add:${collectionId}`, "Couldn't create the request", async () => {
          const id = await store().createRequest({
            collection_id: collectionId,
            folder_id: folderId,
            name: "New request",
          });
          store().selectRequest(id);
        }),

      addFolder: (collection: ApiCollectionRow) =>
        askName({
          title: "New folder",
          description: `In ${collection.name}.`,
          icon: FolderPlus,
          placeholder: "Orders",
          confirmLabel: "Create folder",
          onSubmit: (name) => store().createFolder(collection.id, name),
        }),

      renameCollection: (collection: ApiCollectionRow, name: string) =>
        run(`rename:${collection.id}`, "Couldn't rename the collection", () =>
          store().updateCollection(collection.id, { name }),
        ),
      renameFolder: (folder: ApiFolderRow, name: string) =>
        run(`rename:${folder.id}`, "Couldn't rename the folder", () => store().renameFolder(folder, name)),
      renameRequest: (request: ApiRequestRow, name: string) =>
        run(`rename:${request.id}`, "Couldn't rename the request", () =>
          store().updateRequest(request.id, { name }),
        ),

      duplicateCollection: (collection: ApiCollectionRow) =>
        run(`copy:${collection.id}`, "Couldn't duplicate the collection", async () => {
          store().reveal(await store().duplicateCollection(collection.id));
        }),
      duplicateRequest: (request: ApiRequestRow) =>
        run(`copy:${request.id}`, "Couldn't duplicate the request", async () => {
          store().selectRequest(await store().duplicateRequest(request.id));
          toast.success(`${quoted(request.name)} duplicated`, { description: "The copy is open now" });
        }),

      moveRequest: (requestId: string, folderId: string | null) =>
        run(`move:${requestId}`, "Couldn't move the request", async () => {
          const { requests, folders, updateRequest } = store();
          const before = findRequest(requests, requestId);
          if (!before || before.folder_id === folderId) return;
          await updateRequest(requestId, { folder_id: folderId });
          const folder = folders[before.collection_id]?.find((f) => f.id === folderId);
          toast.success(folder ? `Moved to ${folder.name}` : "Moved out of the folder");
        }),

      assignToProject: (collection: ApiCollectionRow, projectId: string | null) => {
        const { id, project_id: before } = collection;
        if (projectId === before) return;
        const assign = (to: string | null) =>
          run(`assign:${id}`, "Couldn't move the collection", () =>
            store().updateCollection(id, { project_id: to }),
          );
        return assign(projectId).then((moved) => {
          if (!moved) return;
          const project = useProjectStore.getState().projects.find((p) => p.id === projectId);
          toast.success(project ? `Moved to ${project.name}` : `${quoted(collection.name)} has no project now`, {
            action: { label: "Undo", onClick: () => void assign(before) },
          });
        });
      },

      deleteCollection: async (collection: ApiCollectionRow) => {
        const { requests, folders, environments } = store();
        const contents = [
          [requests[collection.id]?.length ?? 0, "request"],
          [folders[collection.id]?.length ?? 0, "folder"],
          [environments[collection.id]?.length ?? 0, "environment"],
        ] as const;
        const lost = contents.filter(([n]) => n > 0).map(([n, noun]) => count(n, noun));
        await confirmAction({
          title: `Delete ${quoted(collection.name)}?`,
          description: `${upperFirst(list([...lost, "all of its variables"]))} go with it. This can't be undone.`,
          confirmLabel: "Delete collection",
          destructive: true,
          run: () => store().deleteCollection(collection.id),
          runningLabel: "Deleting",
          failedTitle: "Couldn't delete the collection",
        });
      },
      deleteFolder: async (folder: ApiFolderRow) => {
        const inside = (store().requests[folder.collection_id] ?? []).filter(
          (r) => r.folder_id === folder.id,
        ).length;
        await confirmAction({
          title: `Delete the folder ${quoted(folder.name)}?`,
          description:
            inside > 0
              ? `No request is deleted. Its ${count(inside, "request")} ${inside === 1 ? "moves" : "move"} to the top of the collection.`
              : "The folder is empty.",
          confirmLabel: "Delete folder",
          destructive: true,
          run: () => store().deleteFolder(folder),
          runningLabel: "Deleting",
          failedTitle: "Couldn't delete the folder",
        });
      },
      deleteRequest: async (request: ApiRequestRow) => {
        const deleted = await confirmAction({
          title: `Delete ${quoted(request.name)}?`,
          description: "Its address, headers, body, and auth settings go. What you sent stays in History.",
          confirmLabel: "Delete request",
          destructive: true,
          run: () => store().deleteRequest(request.id),
          runningLabel: "Deleting",
          failedTitle: "Couldn't delete the request",
        });
        if (deleted) toast.success("Request deleted");
      },

      exportCollection: (collection: ApiCollectionRow) =>
        run(`export:${collection.id}`, "Couldn't export the collection", async () => {
          setExporting(true);
          await saveDrafts(collection.id);
          const { json, notes } = await exportPostman(collection.id);
          const path = await save({
            defaultPath: `${collection.name.replace(/[^\p{L}\p{N}-]+/gu, "_")}.postman_collection.json`,
            filters: [{ name: "JSON", extensions: ["json"] }],
          });
          if (!path) return;
          await writeTextFile(path, json);
          toast.success("Collection exported", {
            description: [path.split(/[\\/]/).pop(), ...notes].join(". "),
          });
        }).finally(() => setExporting(false)),

      editVariables: (collection: ApiCollectionRow) => editVariables(collection.id),
    };
  }, [askName, editVariables, setExporting]);
}

export type ApiTreeActions = ReturnType<typeof useApiTreeActions>;

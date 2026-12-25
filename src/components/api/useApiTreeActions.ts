import { useMemo } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { toast } from "sonner";
import { confirmAction } from "@/lib/confirm";
import { toastError } from "@/lib/errors";
import { exportPostman } from "@/lib/postmanImporter";
import { saveDrafts, useApiStore } from "@/stores/apiStore";
import type { ApiCollectionRow, ApiFolderRow, ApiRequestRow } from "@/types/db";
import type { NameRequest } from "./NameDialog";

interface Dialogs {
  askName: (request: NameRequest) => void;
  editVariables: (collectionId: string) => void;
  assignToProject: (collectionId: string) => void;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** "A", "A and B", "A, B, and C" */
function list(items: string[]): string {
  if (items.length < 3) return items.join(" and ");
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

/** Actions in progress, so that a second click doesn't repeat them */
const running = new Set<string>();

async function run(key: string, failure: string, action: () => Promise<unknown>) {
  if (running.has(key)) return;
  running.add(key);
  try {
    await action();
  } catch (err) {
    toastError(failure, err);
  } finally {
    running.delete(key);
  }
}

/** What the menus of the sidebar do. Pass stable callbacks. */
export function useApiTreeActions({ askName, editVariables, assignToProject }: Dialogs) {
  return useMemo(() => {
    const store = useApiStore.getState;

    return {
      addRequest: (collectionId: string, folderId: string | null) =>
        run(`add:${collectionId}`, "Couldn't create the request", async () => {
          const id = await store().createRequest({
            collection_id: collectionId,
            folder_id: folderId,
            name: "New Request",
          });
          store().selectRequest(id);
        }),

      addFolder: (collection: ApiCollectionRow) =>
        askName({
          title: "New Folder",
          confirmLabel: "Create",
          onSubmit: (name) => store().createFolder(collection.id, name),
        }),

      renameCollection: (collection: ApiCollectionRow) =>
        askName({
          title: "Rename Collection",
          confirmLabel: "Rename",
          initial: collection.name,
          onSubmit: (name) => store().updateCollection(collection.id, { name }),
        }),
      renameFolder: (folder: ApiFolderRow) =>
        askName({
          title: "Rename Folder",
          confirmLabel: "Rename",
          initial: folder.name,
          onSubmit: (name) => store().renameFolder(folder, name),
        }),
      renameRequest: (request: ApiRequestRow) =>
        askName({
          title: "Rename Request",
          confirmLabel: "Rename",
          initial: request.name,
          onSubmit: (name) => store().updateRequest(request.id, { name }),
        }),

      duplicateCollection: (collection: ApiCollectionRow) =>
        run(`copy:${collection.id}`, "Couldn't duplicate the collection", async () => {
          await store().duplicateCollection(collection.id);
          toast.success(`"${collection.name}" duplicated`);
        }),
      duplicateRequest: (request: ApiRequestRow) =>
        run(`copy:${request.id}`, "Couldn't duplicate the request", async () => {
          store().selectRequest(await store().duplicateRequest(request.id));
        }),

      moveRequest: (requestId: string, folderId: string | null) =>
        run(`move:${requestId}`, "Couldn't move the request", () =>
          store().updateRequest(requestId, { folder_id: folderId }),
        ),

      deleteCollection: async (collection: ApiCollectionRow) => {
        const { requests, folders, environments } = store();
        const contents = [
          [requests[collection.id]?.length ?? 0, "request"],
          [folders[collection.id]?.length ?? 0, "folder"],
          [environments[collection.id]?.length ?? 0, "environment"],
        ] as const;
        const lost = contents.filter(([n]) => n > 0).map(([n, noun]) => count(n, noun));
        const confirmed = await confirmAction({
          title: `Delete "${collection.name}"?`,
          description: `The collection is deleted with ${list([...lost, "all of its variables"])}. This can't be undone.`,
          confirmLabel: "Delete collection",
          destructive: true,
        });
        if (!confirmed) return;
        await run(`delete:${collection.id}`, "Couldn't delete the collection", async () => {
          await store().deleteCollection(collection.id);
          toast.success(`"${collection.name}" deleted`);
        });
      },
      deleteFolder: async (folder: ApiFolderRow) => {
        const inside = (store().requests[folder.collection_id] ?? []).filter(
          (r) => r.folder_id === folder.id,
        ).length;
        const confirmed = await confirmAction({
          title: `Delete the folder "${folder.name}"?`,
          description:
            inside > 0
              ? `Its ${count(inside, "request")} ${inside === 1 ? "moves" : "move"} to the top level of the collection. No request is deleted.`
              : "The folder is empty.",
          confirmLabel: "Delete folder",
          destructive: true,
        });
        if (!confirmed) return;
        await run(`delete:${folder.id}`, "Couldn't delete the folder", () =>
          store().deleteFolder(folder),
        );
      },
      deleteRequest: async (request: ApiRequestRow) => {
        const confirmed = await confirmAction({
          title: `Delete "${request.name}"?`,
          description:
            "Its URL, parameters, headers, body, and auth settings are lost. What you sent stays in History.",
          confirmLabel: "Delete request",
          destructive: true,
        });
        if (!confirmed) return;
        await run(`delete:${request.id}`, "Couldn't delete the request", () =>
          store().deleteRequest(request.id),
        );
      },

      exportCollection: (collection: ApiCollectionRow) =>
        run(`export:${collection.id}`, "Couldn't export the collection", async () => {
          await saveDrafts(collection.id);
          const { json, notes } = await exportPostman(collection.id);
          const path = await save({
            defaultPath: `${collection.name.replace(/[^\p{L}\p{N}-]+/gu, "_")}.postman_collection.json`,
            filters: [{ name: "JSON", extensions: ["json"] }],
          });
          if (!path) return;
          await writeTextFile(path, json);
          toast.success("Collection exported", { description: notes.join(" ") || undefined });
        }),

      editVariables: (collection: ApiCollectionRow) => editVariables(collection.id),
      assignToProject: (collection: ApiCollectionRow) => assignToProject(collection.id),
    };
  }, [askName, editVariables, assignToProject]);
}

export type ApiTreeActions = ReturnType<typeof useApiTreeActions>;

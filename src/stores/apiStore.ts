import { create } from "zustand";
import { toast } from "sonner";
import * as apiQueries from "@/db/queries/api";
import type { RequestPatch, VariableOwner } from "@/db/queries/api";
import {
  isFormBody,
  isFormContent,
  parseAuth,
  parseBodyType,
  type SendOptions,
} from "@/lib/apiRequest";
import { cancelAutosave, flushAutosave, scheduleAutosave } from "@/lib/autosave";
import { emitDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import { useActivityStore } from "@/stores/activityStore";
import type {
  ApiCollectionRow,
  ApiFolderRow,
  ApiRequestRow,
  ApiEnvironmentRow,
} from "@/types/db";
import type { AuthConfig, AuthType, BodyType, SendRequestResponse } from "@/types/api";

/** Rows by the id of their collection */
type ByCollection<T> = Record<string, T[]>;

export interface RunProblem {
  /** "blocked" means that nothing was sent */
  kind: "blocked" | "failed" | "cancelled";
  message: string;
  /** Where to fix a blocked request */
  fix?: "variables" | "auth";
}

/** The latest send of a request */
export interface ApiRun {
  runId: string;
  sending: boolean;
  startedAt: number;
  /** Set once everything is filled in and the request is on its way */
  sent?: { at: number; host: string; timeoutSeconds: number };
  response: SendRequestResponse | null;
  problem: RunProblem | null;
}

/** Bodies and auth settings of the types a request was switched away from */
interface ParkedFields {
  text?: string;
  form?: string;
  auth: Partial<Record<AuthType, AuthConfig>>;
}

interface ApiState {
  // Saved data. All collections are loaded; project views filter them.
  status: "idle" | "loading" | "ready" | "error";
  error: unknown;
  collections: ApiCollectionRow[];
  folders: ByCollection<ApiFolderRow>;
  requests: ByCollection<ApiRequestRow>;
  environments: ByCollection<ApiEnvironmentRow>;
  /** Goes up when variables change, so that views read them again */
  variablesVersion: number;

  // Per request, by request id
  /** Edits that are not saved yet */
  drafts: Record<string, RequestPatch>;
  runs: Record<string, ApiRun>;
  /** Kept until the app closes */
  sendOptions: Record<string, SendOptions>;

  // UI state
  selectedRequestId: string | null;
  activeTab: "params" | "headers" | "body" | "auth";
  responseTab: "body" | "headers" | "cookies";
  showHistory: boolean;
  /** Collections and folders that are folded in the sidebar */
  collapsed: Record<string, boolean>;
  /** A collection or request the sidebar has to bring into view */
  revealId: string | null;

  /** Load everything, or refresh it quietly. Never rejects; see `status`. */
  load: () => Promise<void>;

  // Changes. All of them reject when nothing was saved.
  createCollection: (data: {
    name: string;
    project_id: string | null;
    description?: string | null;
  }) => Promise<string>;
  updateCollection: (
    id: string,
    data: { name?: string; project_id?: string | null; description?: string | null },
  ) => Promise<void>;
  deleteCollection: (id: string) => Promise<void>;
  duplicateCollection: (id: string) => Promise<string>;
  /** Add a collection that was read from a file, and bring it into view */
  importCollection: (tree: apiQueries.CollectionTree) => Promise<void>;
  createFolder: (collectionId: string, name: string) => Promise<string>;
  renameFolder: (folder: ApiFolderRow, name: string) => Promise<void>;
  deleteFolder: (folder: ApiFolderRow) => Promise<void>;
  createRequest: (data: Parameters<typeof apiQueries.createRequest>[0]) => Promise<string>;
  duplicateRequest: (id: string) => Promise<string>;
  /** Change something that is not edited in the builder, such as the name */
  updateRequest: (id: string, patch: RequestPatch) => Promise<void>;
  deleteRequest: (id: string) => Promise<void>;
  createEnvironment: (collectionId: string, name: string) => Promise<string>;
  renameEnvironment: (environment: ApiEnvironmentRow, name: string) => Promise<void>;
  deleteEnvironment: (environment: ApiEnvironmentRow) => Promise<void>;
  setActiveEnvironment: (collectionId: string, id: string | null) => Promise<void>;
  saveVariables: (
    owner: VariableOwner,
    changed: apiQueries.ApiVariable[],
    removedIds: string[],
  ) => Promise<void>;

  // Edits in the builder. Shown at once and saved shortly after.
  editRequest: (id: string, patch: RequestPatch) => void;
  setBodyType: (id: string, type: BodyType) => void;
  setAuthType: (id: string, type: AuthType) => void;
  /** Keep a fetched token, even when the user moved on to another request */
  setOAuthToken: (id: string, token: string, expiresAt: string | undefined) => void;
  setSendOptions: (id: string, options: Partial<SendOptions>) => void;

  // UI setters
  selectRequest: (id: string) => void;
  reveal: (id: string | null) => void;
  toggleCollapsed: (id: string) => void;
  setActiveTab: (tab: ApiState["activeTab"]) => void;
  setResponseTab: (tab: ApiState["responseTab"]) => void;
  setShowHistory: (show: boolean) => void;
}

const DEFAULT_SEND_OPTIONS: SendOptions = { disableSslVerify: false, timeoutSeconds: 30 };

export const requestSaveKey = (id: string) => `api-request:${id}`;

const parked = new Map<string, ParkedFields>();
function park(id: string): ParkedFields {
  let fields = parked.get(id);
  if (!fields) parked.set(id, (fields = { auth: {} }));
  return fields;
}

/** Whether auth settings come back when the type of a request is switched. */
export const hasParkedAuth = (id: string) => Object.keys(parked.get(id)?.auth ?? {}).length > 0;

/** The saved row of a request. */
export function findRequest(
  requests: ByCollection<ApiRequestRow>,
  id: string | null,
): ApiRequestRow | undefined {
  if (!id) return undefined;
  for (const rows of Object.values(requests)) {
    const found = rows.find((r) => r.id === id);
    if (found) return found;
  }
  return undefined;
}

/** A request as it is on screen, with the edits that are not saved yet. */
export function currentRequest(id: string): ApiRequestRow | undefined {
  const { requests, drafts } = useApiStore.getState();
  const row = findRequest(requests, id);
  return row && { ...row, ...drafts[id] };
}

export const sendOptionsOf = (state: ApiState, id: string) =>
  state.sendOptions[id] ?? DEFAULT_SEND_OPTIONS;

export function setRun(id: string, run: ApiRun) {
  useApiStore.setState((s) => ({ runs: { ...s.runs, [id]: run } }));
}

/** The Island's id for the latest send of a request */
export const requestActivityId = (id: string) => `api:${id}`;

/** How many visible pages show a request */
const shownRequests = new Map<string, number>();
export const isRequestShown = (id: string) => shownRequests.has(id);

/** Call it while a visible page shows a request. Returns how to end that. */
export function markRequestShown(id: string): () => void {
  shownRequests.set(id, (shownRequests.get(id) ?? 0) + 1);
  // The page itself says what went wrong.
  const { activities, dismissActivity } = useActivityStore.getState();
  const activityId = requestActivityId(id);
  if (activities.some((a) => a.id === activityId && a.state === "failed")) {
    dismissActivity(activityId);
  }
  return () => {
    const left = (shownRequests.get(id) ?? 1) - 1;
    if (left > 0) shownRequests.set(id, left);
    else shownRequests.delete(id);
  };
}

/** Save the latest edits of a collection before its saved rows are read. */
export async function saveDrafts(collectionId: string) {
  const ids = (useApiStore.getState().requests[collectionId] ?? []).map((r) => r.id);
  await Promise.all(ids.map((id) => flushAutosave(requestSaveKey(id))));
  if (ids.some((id) => useApiStore.getState().drafts[id])) {
    throw new Error("Your latest edits couldn't be saved.");
  }
}

function groupByCollection<T extends { collection_id: string }>(rows: T[]): ByCollection<T> {
  const groups: ByCollection<T> = {};
  for (const row of rows) (groups[row.collection_id] ??= []).push(row);
  return groups;
}

interface Row {
  id: string;
  collection_id: string;
}

function upsert<T extends { id: string }>(rows: T[] | undefined, row: T): T[] {
  if (!rows) return [row];
  return rows.some((r) => r.id === row.id)
    ? rows.map((r) => (r.id === row.id ? row : r))
    : [...rows, row];
}

function patchRow<T extends Row>(
  groups: ByCollection<T>,
  row: Row,
  patch: NoInfer<Partial<T>>,
): ByCollection<T> {
  return {
    ...groups,
    [row.collection_id]: (groups[row.collection_id] ?? []).map((r) =>
      r.id === row.id ? { ...r, ...patch } : r,
    ),
  };
}

function removeRow<T extends Row>(
  groups: ByCollection<T>,
  row: Row,
): ByCollection<T> {
  return {
    ...groups,
    [row.collection_id]: (groups[row.collection_id] ?? []).filter((r) => r.id !== row.id),
  };
}

function without<T>(record: Record<string, T>, ids: string[]): Record<string, T> {
  const next = { ...record };
  for (const id of ids) delete next[id];
  return next;
}

/** Counts changes made here, so a load that overlapped with one is repeated. */
let writes = 0;
let latestLoad = 0;

export const useApiStore = create<ApiState>((set, get) => {
  /** Show a change that has been saved, and tell the other windows. */
  function saved(update: (state: ApiState) => Partial<ApiState>, id?: string) {
    writes++;
    set(update);
    emitDataChanged("api", id);
  }

  /** Forget everything about requests that are gone. */
  function dropRequests(state: ApiState, ids: string[]): Partial<ApiState> {
    for (const id of ids) {
      cancelAutosave(requestSaveKey(id));
      parked.delete(id);
      useActivityStore.getState().dismissActivity(requestActivityId(id));
    }
    return {
      drafts: without(state.drafts, ids),
      runs: without(state.runs, ids),
      sendOptions: without(state.sendOptions, ids),
      selectedRequestId:
        state.selectedRequestId && ids.includes(state.selectedRequestId)
          ? null
          : state.selectedRequestId,
    };
  }

  async function saveDraft(id: string, patch: RequestPatch) {
    try {
      await apiQueries.updateRequest(id, patch);
    } catch (err) {
      // Deleted while it was being saved
      if (!findRequest(get().requests, id)) return;
      // The builder shows the failure, but only of the request that is open.
      if (get().selectedRequestId !== id) {
        toastError(`Couldn't save "${findRequest(get().requests, id)?.name}"`, err, () =>
          void flushAutosave(requestSaveKey(id)),
        );
      }
      throw err;
    }
    saved((s) => {
      const row = findRequest(s.requests, id);
      if (!row) return {};
      // Keep what was edited while saving
      const newer = Object.entries(s.drafts[id] ?? {}).filter(
        ([key, value]) => value !== patch[key as keyof RequestPatch],
      );
      return {
        requests: patchRow(s.requests, row, patch),
        drafts:
          newer.length > 0
            ? { ...s.drafts, [id]: Object.fromEntries(newer) }
            : without(s.drafts, [id]),
      };
    }, id);
  }

  return {
    status: "idle",
    error: null,
    collections: [],
    folders: {},
    requests: {},
    environments: {},
    variablesVersion: 0,
    drafts: {},
    runs: {},
    sendOptions: {},
    selectedRequestId: null,
    activeTab: "params",
    responseTab: "body",
    showHistory: false,
    collapsed: {},
    revealId: null,

    load: async () => {
      const load = ++latestLoad;
      if (get().status !== "ready") set({ status: "loading", error: null });
      try {
        let seenWrites: number;
        let rows: [ApiCollectionRow[], ApiFolderRow[], ApiRequestRow[], ApiEnvironmentRow[]];
        do {
          seenWrites = writes;
          rows = await Promise.all([
            apiQueries.getAllCollections(),
            apiQueries.getAllFolders(),
            apiQueries.getAllRequests(),
            apiQueries.getAllEnvironments(),
          ]);
          if (load !== latestLoad) return;
        } while (seenWrites !== writes);
        const [collections, folders, requests, environments] = rows;
        const kept = new Set(requests.map((r) => r.id));
        const { selectedRequestId } = get();
        if (selectedRequestId && !kept.has(selectedRequestId)) {
          const name = findRequest(get().requests, selectedRequestId)?.name;
          if (name) toast.info(`"${name}" was deleted in another window or on another device`);
        }
        set((s) => {
          const known = [...Object.keys(s.drafts), ...Object.keys(s.runs)];
          if (s.selectedRequestId) known.push(s.selectedRequestId);
          return {
            ...dropRequests(
              s,
              known.filter((id) => !kept.has(id)),
            ),
            status: "ready",
            error: null,
            collections,
            folders: groupByCollection(folders),
            requests: groupByCollection(requests),
            environments: groupByCollection(environments),
            variablesVersion: s.variablesVersion + 1,
          };
        });
      } catch (err) {
        if (load !== latestLoad) return;
        console.error("Couldn't load API collections", err);
        // A failed refresh keeps what is on screen.
        if (get().status !== "ready") set({ status: "error", error: err });
      }
    },

    createCollection: async (data) => {
      const collection = await apiQueries.createCollection(data);
      saved((s) => ({
        collections: [collection, ...s.collections.filter((c) => c.id !== collection.id)],
      }));
      return collection.id;
    },

    updateCollection: async (id, data) => {
      await apiQueries.updateCollection(id, data);
      saved((s) => ({
        collections: s.collections.map((c) => (c.id === id ? { ...c, ...data } : c)),
      }));
    },

    deleteCollection: async (id) => {
      await apiQueries.deleteCollection(id);
      saved((s) => ({
        ...dropRequests(
          s,
          (s.requests[id] ?? []).map((r) => r.id),
        ),
        collections: s.collections.filter((c) => c.id !== id),
        folders: without(s.folders, [id]),
        requests: without(s.requests, [id]),
        environments: without(s.environments, [id]),
      }));
    },

    duplicateCollection: async (id) => {
      await saveDrafts(id);
      const copyId = await apiQueries.duplicateCollection(id);
      saved(() => ({}));
      await get().load();
      return copyId;
    },

    importCollection: async (tree) => {
      await apiQueries.insertCollectionTree(tree);
      saved(() => ({}));
      await get().load();
      get().reveal(tree.collection.id);
    },

    createFolder: async (collectionId, name) => {
      const folder = await apiQueries.createFolder({ collection_id: collectionId, name });
      saved((s) => ({
        folders: { ...s.folders, [collectionId]: upsert(s.folders[collectionId], folder) },
      }));
      return folder.id;
    },

    renameFolder: async (folder, name) => {
      await apiQueries.updateFolder(folder.id, { name });
      saved((s) => ({ folders: patchRow(s.folders, folder, { name }) }));
    },

    deleteFolder: async (folder) => {
      await apiQueries.deleteFolder(folder.id);
      saved((s) => ({
        folders: removeRow(s.folders, folder),
        // The database moves them to the top level of the collection.
        requests: {
          ...s.requests,
          [folder.collection_id]: (s.requests[folder.collection_id] ?? []).map((r) =>
            r.folder_id === folder.id ? { ...r, folder_id: null } : r,
          ),
        },
      }));
    },

    createRequest: async (data) => {
      const request = await apiQueries.createRequest(data);
      saved((s) => ({
        requests: {
          ...s.requests,
          [request.collection_id]: upsert(s.requests[request.collection_id], request),
        },
      }));
      return request.id;
    },

    duplicateRequest: async (id) => {
      const request = currentRequest(id);
      if (!request) throw new Error("This request no longer exists.");
      return get().createRequest({ ...request, name: `${request.name} (Copy)` });
    },

    updateRequest: async (id, patch) => {
      await apiQueries.updateRequest(id, patch);
      saved((s) => {
        const row = findRequest(s.requests, id);
        return row ? { requests: patchRow(s.requests, row, patch) } : {};
      }, id);
    },

    deleteRequest: async (id) => {
      await apiQueries.deleteRequest(id);
      saved((s) => {
        const row = findRequest(s.requests, id);
        return {
          ...dropRequests(s, [id]),
          ...(row && { requests: removeRow(s.requests, row) }),
        };
      }, id);
    },

    createEnvironment: async (collectionId, name) => {
      const environment = await apiQueries.createEnvironment({
        collection_id: collectionId,
        name,
      });
      saved((s) => ({
        environments: {
          ...s.environments,
          [collectionId]: upsert(s.environments[collectionId], environment),
        },
      }));
      return environment.id;
    },

    renameEnvironment: async (environment, name) => {
      await apiQueries.updateEnvironment(environment.id, { name });
      saved((s) => ({ environments: patchRow(s.environments, environment, { name }) }));
    },

    deleteEnvironment: async (environment) => {
      await apiQueries.deleteEnvironment(environment.id);
      saved((s) => ({
        environments: removeRow(s.environments, environment),
        variablesVersion: s.variablesVersion + 1,
      }));
    },

    setActiveEnvironment: async (collectionId, id) => {
      const activate = (activeId: string | null) => (s: ApiState) => ({
        environments: {
          ...s.environments,
          [collectionId]: (s.environments[collectionId] ?? []).map((e) => ({
            ...e,
            is_active: e.id === activeId ? 1 : 0,
          })),
        },
      });
      const previous =
        get().environments[collectionId]?.find((e) => e.is_active === 1)?.id ?? null;
      // Shown first: a request sent right away has to use it.
      set(activate(id));
      try {
        await apiQueries.setActiveEnvironment(collectionId, id);
      } catch (err) {
        const active = get().environments[collectionId]?.find((e) => e.is_active === 1)?.id;
        if ((active ?? null) === id) set(activate(previous));
        throw err;
      }
      saved(() => ({}));
    },

    saveVariables: async (owner, changed, removedIds) => {
      await apiQueries.saveVariables(owner, changed, removedIds);
      saved((s) => ({ variablesVersion: s.variablesVersion + 1 }));
    },

    editRequest: (id, patch) => {
      set((s) => ({ drafts: { ...s.drafts, [id]: { ...s.drafts[id], ...patch } } }));
      scheduleAutosave(
        requestSaveKey(id),
        () => get().drafts[id] ?? {},
        (draft) => saveDraft(id, draft),
      );
    },

    setBodyType: (id, type) => {
      const request = currentRequest(id);
      if (!request) return;
      const content = request.body_content ?? "";
      const current = parseBodyType(request.body_type);
      const fields = park(id);
      // Without a type, only the content tells what it is.
      if (current !== "none") fields[isFormBody(current) ? "form" : "text"] = content;
      else if (content) fields[isFormContent(content) ? "form" : "text"] = content;
      get().editRequest(id, {
        body_type: type,
        // With "none" the body stays saved, so choosing it loses nothing.
        ...(type !== "none" && {
          body_content: fields[isFormBody(type) ? "form" : "text"] || null,
        }),
      });
    },

    setAuthType: (id, type) => {
      const request = currentRequest(id);
      if (!request) return;
      const { auth } = park(id);
      const current = parseAuth(request);
      if (current) auth[current.type] = current;
      // With "none" the settings stay saved, so choosing it loses nothing.
      const config = auth[type] ?? parseAuth({ ...request, auth_type: type });
      get().editRequest(id, {
        auth_type: type,
        ...(config && { auth_config: JSON.stringify(config) }),
      });
    },

    setOAuthToken: (id, token, expiresAt) => {
      const request = currentRequest(id);
      if (!request) return;
      const values = { cached_token: token, token_expires_at: expiresAt };
      const config = parseAuth(request);
      if (config?.type === "oauth2") {
        get().editRequest(id, { auth_config: JSON.stringify({ ...config, ...values }) });
        return;
      }
      const { auth } = park(id);
      if (auth.oauth2) auth.oauth2 = { ...auth.oauth2, ...values } as AuthConfig;
    },

    setSendOptions: (id, options) =>
      set((s) => ({
        sendOptions: { ...s.sendOptions, [id]: { ...sendOptionsOf(s, id), ...options } },
      })),

    selectRequest: (id) => {
      const request = findRequest(get().requests, id);
      set((s) => ({
        selectedRequestId: id,
        showHistory: false,
        collapsed: request
          ? without(s.collapsed, [request.collection_id, request.folder_id ?? ""])
          : s.collapsed,
      }));
    },
    reveal: (id) =>
      set((s) => ({ revealId: id, collapsed: id ? without(s.collapsed, [id]) : s.collapsed })),
    toggleCollapsed: (id) =>
      set((s) => ({ collapsed: { ...s.collapsed, [id]: !s.collapsed[id] } })),
    setActiveTab: (tab) => set({ activeTab: tab }),
    setResponseTab: (tab) => set({ responseTab: tab }),
    setShowHistory: (show) => set({ showHistory: show }),
  };
});

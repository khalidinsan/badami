import { useCallback, useEffect, useRef, useState } from "react";
import * as apiQueries from "@/db/queries/api";
import type { CurlRequest } from "@/lib/curlExporter";
import { emitDataChanged, useDataChanged } from "@/lib/dataEvents";
import { currentRequest, useApiStore } from "@/stores/apiStore";
import type { ApiHistoryRow } from "@/types/db";

/** Newest entries shown. Older ones stay saved. */
export const HISTORY_LIMIT = 200;

/**
 * Sent requests, newest first.
 * Pass `projectId` to only get those of the project's collections.
 */
export function useApiHistory(projectId?: string) {
  const collections = useApiStore((s) => s.collections);
  // Until then it is not known which collections the project has.
  const ready = useApiStore((s) => !projectId || s.status === "ready");
  const collectionIds = projectId
    ? collections.filter((c) => c.project_id === projectId).map((c) => c.id)
    : null;
  const idsKey = collectionIds?.join();
  const idsRef = useRef(collectionIds);
  idsRef.current = collectionIds;

  const [entries, setEntries] = useState<apiQueries.ApiHistorySummary[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    const load = ++latest.current;
    setError(null);
    try {
      const rows = await apiQueries.getHistory(idsRef.current, HISTORY_LIMIT);
      if (load === latest.current) setEntries(rows);
    } catch (err) {
      if (load === latest.current) setError(err);
    }
  }, []);

  useEffect(() => {
    if (ready) void reload();
    return () => {
      latest.current++;
    };
  }, [reload, ready, idsKey]);
  useDataChanged(["api"], () => {
    if (ready) void reload();
  });

  const remove = useCallback(async (id: string) => {
    await apiQueries.deleteHistoryEntry(id);
    emitDataChanged("api");
  }, []);

  const clear = useCallback(async () => {
    await apiQueries.clearHistory(idsRef.current);
    emitDataChanged("api");
  }, []);

  return { entries, error, reload, remove, clear };
}

/** The request of an entry. History keeps the type of auth, but not its settings. */
export function requestOfEntry(entry: ApiHistoryRow): CurlRequest {
  const original = entry.request_id ? currentRequest(entry.request_id) : undefined;
  return {
    method: entry.method,
    url: entry.url,
    headers: entry.request_headers,
    params: entry.params,
    // Older entries don't have the type.
    body_type: entry.request_body
      ? (entry.body_type ?? original?.body_type ?? "raw")
      : "none",
    body_content: entry.request_body,
    auth_type: entry.auth_type ?? "none",
    auth_config: null,
  };
}

const RESTORED_COLLECTION = "Restored requests";

/**
 * Add a history entry as a new request and select it.
 * Resolves to false when its auth settings have to be entered again, because
 * the original request no longer has them.
 */
export async function restoreFromHistory(entry: ApiHistoryRow): Promise<boolean> {
  const store = useApiStore.getState();
  // Its collection can be deleted.
  const collectionId =
    entry.collection_id ??
    store.collections.find((c) => c.name === RESTORED_COLLECTION && !c.project_id)?.id ??
    (await store.createCollection({ name: RESTORED_COLLECTION, project_id: null }));
  const request = requestOfEntry(entry);
  const original = entry.request_id ? currentRequest(entry.request_id) : undefined;
  const sameAuth = original?.auth_type === request.auth_type;

  const id = await store.createRequest({
    ...request,
    auth_config: sameAuth ? original.auth_config : null,
    collection_id: collectionId,
    name: `${entry.method} ${entry.url}`.slice(0, 60),
  });
  store.selectRequest(id);
  return sameAuth || request.auth_type === "none";
}

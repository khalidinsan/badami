import { useEffect, useRef } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** Kinds of data that more than one screen or window shows. */
export type DataKind =
  | "tasks"
  | "projects"
  | "pages"
  | "servers"
  | "credentials"
  | "connections"
  | "api"
  | "notifications"
  | "shelf";

export interface DataChange {
  /** "all" after a sync brought in changes from another device */
  kind: DataKind | "all";
  /** Id of the changed row, when it is a single one */
  id?: string;
  /** True when this window made the change */
  local: boolean;
}

const EVENT = "data-changed";
const handlers = new Set<(change: DataChange) => void>();
const windowLabel = () => getCurrentWindow().label;

function dispatch(change: DataChange) {
  for (const handler of [...handlers]) handler(change);
}

/** Call after every successful write, so other screens and windows refresh. */
export function emitDataChanged(kind: DataChange["kind"], id?: string) {
  dispatch({ kind, id, local: true });
  emit(EVENT, { kind, id, source: windowLabel() }).catch(() => {});
}

let listening = false;
function listenToOtherWindows() {
  if (listening) return;
  listening = true;
  listen<{ kind: DataChange["kind"]; id?: string; source: string }>(EVENT, ({ payload }) => {
    if (payload.source === windowLabel()) return;
    dispatch({ kind: payload.kind, id: payload.id, local: false });
  }).catch(() => {
    listening = false;
  });
}

/** React to changes outside React. Returns the unsubscribe function. */
export function onDataChanged(kinds: DataKind[], handler: (change: DataChange) => void) {
  listenToOtherWindows();
  const filtered = (change: DataChange) => {
    if (change.kind === "all" || kinds.includes(change.kind)) handler(change);
  };
  handlers.add(filtered);
  return () => {
    handlers.delete(filtered);
  };
}

/**
 * Run `handler` when one of these kinds of data changes. Refetch quietly in it:
 * no loading state, and never overwrite what the user is typing.
 */
export function useDataChanged(kinds: DataKind[], handler: (change: DataChange) => void) {
  const latest = useRef(handler);
  latest.current = handler;
  const key = kinds.join();
  useEffect(
    () => onDataChanged(key.split(",") as DataKind[], (change) => latest.current(change)),
    [key],
  );
}

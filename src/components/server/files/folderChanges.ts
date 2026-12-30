type Listener = (serverId: string, folders: string[]) => void;
const listeners = new Set<Listener>();

/** Tell every file session of this server that something in these folders changed. */
export function announceFolderChanges(serverId: string, folders: string[]) {
  for (const listener of listeners) listener(serverId, folders);
}

export function onFolderChanges(listener: Listener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

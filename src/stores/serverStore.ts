import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";
import type { ServerCredentialRow, PemKeyRow } from "@/types/db";
import * as serverQueries from "@/db/queries/servers";
import { now as nowISO } from "@/lib/dateUtils";
import { emitDataChanged, onDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";

interface ServerState {
  /** Every server. Project views filter by `project_id`. */
  servers: ServerCredentialRow[];
  serversLoaded: boolean;
  /** Why the last load failed, or null */
  serversError: unknown;
  pemKeys: PemKeyRow[];
  pemKeysLoaded: boolean;
  /** Why the last load failed, or null */
  pemKeysError: unknown;

  /** Load all servers. Never rejects: see `serversError`. */
  loadServers: () => Promise<void>;
  /** Rejects on failure. The caller reports it. */
  createServer: (data: Parameters<typeof serverQueries.createServer>[0]) => Promise<ServerCredentialRow>;
  /** Rejects on failure. The caller reports it. */
  updateServer: (id: string, data: Parameters<typeof serverQueries.updateServer>[1]) => Promise<void>;
  /** Delete a server with its saved secrets. Rejects on failure. The caller reports it. */
  removeServer: (id: string) => Promise<void>;
  /** Like `removeServer`, but reports the result itself. */
  deleteServer: (id: string) => Promise<void>;
  /** Update last_connected_at optimistically (no full reload). */
  touchServerConnected: (id: string) => Promise<void>;

  /** Never rejects: see `pemKeysError`. */
  loadPemKeys: () => Promise<void>;
  deletePemKey: (id: string) => Promise<void>;
}

let latestServerLoad = 0;
let latestPemKeyLoad = 0;

export const useServerStore = create<ServerState>((set, get) => ({
  servers: [],
  serversLoaded: false,
  serversError: null,
  pemKeys: [],
  pemKeysLoaded: false,
  pemKeysError: null,

  loadServers: async () => {
    const load = ++latestServerLoad;
    set({ serversError: null });
    try {
      const servers = await serverQueries.getAllServers();
      if (load === latestServerLoad) set({ servers, serversLoaded: true });
    } catch (err) {
      console.error("Failed to load servers", err);
      if (load !== latestServerLoad) return;
      set({ serversError: err });
      if (get().serversLoaded) {
        toastError("Couldn't refresh the servers", err, () => void get().loadServers());
      }
    }
  },

  createServer: async (data) => {
    const server = await serverQueries.createServer(data);
    latestServerLoad++;
    set((state) => ({ servers: [server, ...state.servers] }));
    emitDataChanged("servers", server.id);
    return server;
  },

  updateServer: async (id, data) => {
    const updated = await serverQueries.updateServer(id, data);
    if (!updated) throw new Error("This server no longer exists.");
    latestServerLoad++;
    set((state) => ({ servers: state.servers.map((s) => (s.id === id ? updated : s)) }));
    emitDataChanged("servers", id);
  },

  removeServer: async (id) => {
    const prevServers = get().servers;
    // Optimistic
    latestServerLoad++;
    set((state) => ({
      servers: state.servers.filter((s) => s.id !== id),
    }));
    try {
      await serverQueries.deleteServer(id);
    } catch (err) {
      set({ servers: prevServers });
      throw err;
    }
    emitDataChanged("servers", id);
    // Last, so a failed delete keeps the secrets. They may not exist.
    await Promise.allSettled([
      invoke("delete_server_password", { serverId: id }),
      invoke("delete_server_passphrase", { serverId: id }),
    ]);
  },

  deleteServer: async (id) => {
    try {
      await get().removeServer(id);
      toast.success("Server deleted");
    } catch (err) {
      toastError("Couldn't delete the server", err);
    }
  },

  touchServerConnected: async (id) => {
    // Optimistic update — no full reload to avoid duplicates
    const timestamp = nowISO();
    set((state) => ({
      servers: state.servers.map((s) =>
        s.id === id ? { ...s, last_connected_at: timestamp, updated_at: timestamp } : s,
      ),
    }));
    try {
      await serverQueries.touchServerConnected(id);
    } catch (err) {
      console.error("Failed to update last_connected_at", err);
    }
  },

  loadPemKeys: async () => {
    const load = ++latestPemKeyLoad;
    set({ pemKeysError: null });
    try {
      const pemKeys = await serverQueries.getPemKeys();
      if (load === latestPemKeyLoad) set({ pemKeys, pemKeysLoaded: true });
    } catch (err) {
      console.error("Failed to load PEM keys", err);
      if (load === latestPemKeyLoad) set({ pemKeysError: err });
    }
  },

  deletePemKey: async (id) => {
    const prevKeys = get().pemKeys;
    // Optimistic
    latestPemKeyLoad++;
    set((state) => ({
      pemKeys: state.pemKeys.filter((k) => k.id !== id),
    }));
    try {
      await serverQueries.deletePemKey(id);
      toast.success("PEM key deleted");
      emitDataChanged("servers");
    } catch (err) {
      set({ pemKeys: prevKeys });
      toastError("Couldn't delete the PEM key", err);
    }
  },
}));

// Deleting a project changes its servers too
onDataChanged(["servers", "projects"], () => {
  const { serversLoaded, loadServers, pemKeysLoaded, loadPemKeys } = useServerStore.getState();
  if (serversLoaded) void loadServers();
  if (pemKeysLoaded) void loadPemKeys();
});

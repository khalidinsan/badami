import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { toast } from "sonner";
import { useDbStore } from "@/stores/dbStore";
import { countSavedQueries } from "@/db/queries/dbClient";
import { confirmAction } from "@/lib/confirm";
import { resolveCredentialField } from "@/lib/credentialSecret";
import { useDataChanged } from "@/lib/dataEvents";
import type { ConnectionLost } from "@/lib/dbApi";
import { errorText, toastError } from "@/lib/errors";
import { resolveSshTunnel } from "@/lib/sshTunnel";
import { forgetSchema } from "@/hooks/useDbSchema";
import { notifyTableChanged } from "@/hooks/useTableData";
import type { DbConnectionRow } from "@/types/db";

export interface PasswordRequest {
  connection: DbConnectionRow;
  /** Why the previous password was refused */
  error: string | null;
}

/** Passwords typed for open connections, so a reconnect doesn't ask again. */
const sessionPasswords = new Map<string, string>();

const WRONG_PASSWORD =
  /access denied for user (?!.*to database)|password authentication failed|no password supplied|empty password returned|28P01/i;

let listening = false;
function listenForLostConnections() {
  if (listening) return;
  listening = true;
  listen<ConnectionLost>("dbc-connection-lost", ({ payload }) => {
    useDbStore.getState().markPoolLost(payload.pool_id, payload.error);
  }).catch((err) => {
    listening = false;
    console.error(err);
  });
}

async function connectPool(conn: DbConnectionRow, password: string | null) {
  const store = useDbStore.getState();
  store.setPoolActivity(conn.id, "connecting");
  try {
    const remote = conn.engine !== "sqlite";
    const params = {
      connection_id: conn.id,
      engine: conn.engine,
      host: conn.host,
      port: conn.port,
      database_name: conn.database_name,
      username: conn.username,
      password:
        remote && conn.credential_id
          ? await resolveCredentialField(conn.credential_id, conn.credential_field ?? "password")
          : password,
      sqlite_file_path: conn.sqlite_file_path,
      use_ssl: conn.use_ssl === 1,
      ssl_mode: conn.ssl_mode,
      ssl_ca_path: conn.ssl_ca_path,
      ssl_cert_path: conn.ssl_cert_path,
      ssl_key_path: conn.ssl_key_path,
      ssh_tunnel:
        remote && conn.use_ssh_tunnel === 1
          ? await resolveSshTunnel(conn.ssh_server_id, conn.ssh_local_port)
          : null,
    };
    await invoke<string>("dbc_connect", { params });
    store.markPoolConnected(conn.id);
    store.touchConnected(conn.id);
  } finally {
    store.setPoolActivity(conn.id, null);
  }
}

/** Load open tables again after a reconnect. */
function refreshOpenTables(poolId: string) {
  const databases = new Set(
    useDbStore
      .getState()
      .tabs.filter((t) => t.connectionId === poolId)
      .map((t) => t.database ?? null),
  );
  for (const database of databases) notifyTableChanged({ poolId, database, table: null });
}

/** Close a pool. Its query tabs stay for the next time, everything else closes. */
async function closePool(poolId: string) {
  const store = useDbStore.getState();
  store.setPoolActivity(poolId, "disconnecting");
  store.closeTabs(
    store.tabs.filter((t) => t.connectionId === poolId && t.type !== "query").map((t) => t.id),
  );
  store.markPoolDisconnected(poolId);
  if (useDbStore.getState().activeConnectionId === poolId) {
    store.setActiveConnection(null);
    store.setViewMode("connections");
  }
  forgetSchema(poolId);
  sessionPasswords.delete(poolId);
  try {
    await invoke("dbc_disconnect", { poolId });
  } finally {
    store.setPoolActivity(poolId, null);
  }
}

/** The connection the user asked for last. A slower one must not take over the view. */
let latestOpen = "";

/**
 * Opening, closing, and deleting connections, with the questions that come with
 * it. Render `PasswordDialog` with `passwordRequest`.
 */
export function useDbConnection(onOpened?: () => void) {
  const [passwordRequest, setPasswordRequest] = useState<PasswordRequest | null>(null);
  const onOpenedRef = useRef(onOpened);
  onOpenedRef.current = onOpened;

  useEffect(() => {
    listenForLostConnections();
    void useDbStore.getState().loadConnections();
  }, []);
  // Deleting a project changes its connections too
  useDataChanged(["connections", "projects"], () => {
    void useDbStore.getState().loadConnections();
  });

  const show = useCallback((connectionId: string) => {
    if (latestOpen !== connectionId) return;
    useDbStore.getState().openWorkspace(connectionId);
    onOpenedRef.current?.();
  }, []);

  /** Open the workspace, connecting first when needed. */
  const open = useCallback(
    async (conn: DbConnectionRow) => {
      const { activePoolIds, poolActivity } = useDbStore.getState();
      latestOpen = conn.id;
      if (activePoolIds.has(conn.id)) return show(conn.id);
      if (poolActivity[conn.id]) return;

      const usesPassword = conn.engine !== "sqlite" && !conn.credential_id;
      const password = !usesPassword
        ? null
        : (sessionPasswords.get(conn.id) ??
          (await invoke<string>("get_db_password", { connectionId: conn.id }).catch(() => null)));
      if (usesPassword && password === null) {
        setPasswordRequest({ connection: conn, error: null });
        return;
      }
      // The keychain may have asked the user, who may have clicked again
      if (useDbStore.getState().poolActivity[conn.id]) return;
      try {
        await connectPool(conn, password);
      } catch (err) {
        const reason = errorText(err);
        if (usesPassword && WRONG_PASSWORD.test(reason)) {
          sessionPasswords.delete(conn.id);
          setPasswordRequest({ connection: conn, error: reason });
        } else {
          toastError(`Couldn't connect to ${conn.name}`, err, () => void open(conn));
        }
        return;
      }
      show(conn.id);
      refreshOpenTables(conn.id);
    },
    [show],
  );

  /** Answer a password request. The dialog stays open while it fails. */
  const submitPassword = useCallback(
    async (password: string, saveToKeychain: boolean) => {
      const conn = passwordRequest?.connection;
      if (!conn || useDbStore.getState().poolActivity[conn.id]) return;
      latestOpen = conn.id;
      try {
        await connectPool(conn, password);
      } catch (err) {
        // Null when the dialog was closed in the meantime
        setPasswordRequest((r) => r && { ...r, error: errorText(err) });
        return;
      }
      sessionPasswords.set(conn.id, password);
      setPasswordRequest(null);
      show(conn.id);
      refreshOpenTables(conn.id);
      if (saveToKeychain) {
        invoke("save_db_password", { connectionId: conn.id, password }).catch((err) =>
          toastError("Connected, but the password wasn't saved to the keychain", err),
        );
      }
    },
    [passwordRequest, show],
  );

  const cancelPassword = useCallback(() => {
    latestOpen = "";
    setPasswordRequest(null);
  }, []);

  const disconnect = useCallback(async (conn: DbConnectionRow) => {
    const { tabs, confirmLoss, poolActivity } = useDbStore.getState();
    if (poolActivity[conn.id]) return;
    const own = tabs.filter((t) => t.connectionId === conn.id).map((t) => t.id);
    if (!(await confirmLoss(own, `Disconnect from ${conn.name}?`))) return;
    try {
      await closePool(conn.id);
    } catch (err) {
      toastError(`${conn.name} didn't disconnect cleanly`, err);
    }
  }, []);

  const remove = useCallback(async (conn: DbConnectionRow) => {
    if (useDbStore.getState().poolActivity[conn.id]) return;
    let savedQueries: number;
    try {
      savedQueries = await countSavedQueries(conn.id);
    } catch (err) {
      toastError("Couldn't delete the connection", err);
      return;
    }
    const { tabs, dirtyTabIds, activePoolIds } = useDbStore.getState();
    const own = tabs.filter((t) => t.connectionId === conn.id);
    const openQueries = own.filter((t) => t.type === "query" && t.sqlContent?.trim()).length;
    const confirmed = await confirmAction({
      title: `Delete connection "${conn.name}"?`,
      description: [
        "Its settings and saved password are removed from Badami. The database itself is not touched.",
        savedQueries > 0 &&
          `${savedQueries} saved ${savedQueries === 1 ? "query is" : "queries are"} kept and shown with your other connections.`,
        openQueries > 0 &&
          `${openQueries} open query ${openQueries === 1 ? "tab closes" : "tabs close"} and its unsaved SQL is lost.`,
        own.some((t) => dirtyTabIds.has(t.id)) &&
          "Changes that are not applied yet are lost and running queries are stopped.",
      ]
        .filter(Boolean)
        .join("\n"),
      confirmLabel: "Delete connection",
      destructive: true,
    });
    if (!confirmed) return;

    if (activePoolIds.has(conn.id)) await closePool(conn.id).catch(console.error);
    try {
      await useDbStore.getState().deleteConnection(conn.id);
    } catch {
      return; // The store told the user
    }
    try {
      await invoke("delete_db_password", { connectionId: conn.id });
      toast.success("Connection deleted");
    } catch (err) {
      toastError("Connection deleted, but its password is still in the keychain", err);
    }
  }, []);

  return {
    open,
    disconnect,
    remove,
    passwordRequest,
    submitPassword,
    cancelPassword,
  };
}

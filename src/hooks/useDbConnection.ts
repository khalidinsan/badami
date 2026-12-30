import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";
import { useDbStore } from "@/stores/dbStore";
import { confirmAction } from "@/lib/confirm";
import { useDataChanged } from "@/lib/dataEvents";
import {
  closeConnection,
  deleteConnection,
  describeDeletion,
  openConnection,
  PasswordNeeded,
} from "@/lib/dbConnections";
import { errorText, toastError } from "@/lib/errors";
import type { DbConnectionRow } from "@/types/db";

export interface PasswordRequest {
  connection: DbConnectionRow;
  /** Why the previous password was refused */
  error: string | null;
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
      try {
        if (await openConnection(conn)) show(conn.id);
      } catch (err) {
        if (err instanceof PasswordNeeded) {
          setPasswordRequest({ connection: conn, error: err.reason });
        } else {
          toastError(`Couldn't connect to ${conn.name}`, err, () => void open(conn));
        }
      }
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
        if (!(await openConnection(conn, password))) return;
      } catch (err) {
        // Null when the dialog was closed in the meantime
        setPasswordRequest((r) => r && { ...r, error: errorText(err) });
        return;
      }
      setPasswordRequest(null);
      show(conn.id);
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
      await closeConnection(conn.id);
    } catch (err) {
      toastError(`${conn.name} didn't disconnect cleanly`, err);
    }
  }, []);

  const remove = useCallback(async (conn: DbConnectionRow) => {
    if (useDbStore.getState().poolActivity[conn.id]) return;
    let description: string;
    try {
      description = await describeDeletion(conn);
    } catch (err) {
      toastError("Couldn't delete the connection", err);
      return;
    }
    const confirmed = await confirmAction({
      title: `Delete connection "${conn.name}"?`,
      description,
      confirmLabel: "Delete connection",
      destructive: true,
    });
    if (!confirmed) return;

    try {
      const { passwordError } = await deleteConnection(conn.id);
      if (passwordError === null) toast.success("Connection deleted");
      else {
        toastError("Connection deleted, but its password is still in the keychain", passwordError);
      }
    } catch {
      // The store told the user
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

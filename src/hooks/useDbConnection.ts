import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTabActive } from "@/components/layout/TabActive";
import { useDbStore } from "@/stores/dbStore";
import { confirmAction } from "@/lib/confirm";
import { useDataChanged } from "@/lib/dataEvents";
import {
  closeConnection,
  ConnectionStopped,
  deleteConnection,
  deletionEffects,
  dismissFailure,
  openConnection,
  PasswordNeeded,
  stopConnecting,
} from "@/lib/dbConnections";
import { errorText, toastError } from "@/lib/errors";
import type { DbConnectionRow } from "@/types/db";

export interface PasswordRequest extends Opening {
  /** Why the previous password was refused */
  error: string | null;
}

/** What to show once a connection is open */
interface Opening {
  connection: DbConnectionRow;
  /** Start a query tab with this SQL */
  sql?: string;
}

/** Close a connection, asking first when work would be lost. */
export async function disconnectDatabase(conn: DbConnectionRow) {
  const { tabs, confirmLoss, poolActivity } = useDbStore.getState();
  if (poolActivity[conn.id]) return;
  const own = tabs.filter((t) => t.connectionId === conn.id).map((t) => t.id);
  if (!(await confirmLoss(own, `Disconnect from ${conn.name}?`))) return;
  try {
    await closeConnection(conn.id);
  } catch (err) {
    toastError(`${conn.name} didn't disconnect cleanly`, err);
  }
}

async function removeDatabase(conn: DbConnectionRow) {
  if (useDbStore.getState().poolActivity[conn.id]) return;
  let effects: Awaited<ReturnType<typeof deletionEffects>>;
  try {
    effects = await deletionEffects(conn);
  } catch (err) {
    toastError("Couldn't delete the connection", err);
    return;
  }
  await confirmAction({
    title: `Delete “${conn.name}”?`,
    description: "Its settings and saved password go from Badami. The database itself is not touched.",
    facts: effects.map(({ text, stays }) => ({ icon: stays ? ("stays" as const) : ("gone" as const), text })),
    confirmLabel: "Delete connection",
    destructive: true,
    run: async () => {
      const { passwordError } = await deleteConnection(conn.id);
      if (passwordError !== null) {
        toastError("Connection deleted, but its password is still in the keychain", passwordError);
      }
    },
    runningLabel: "Deleting",
    failedTitle: "Couldn't delete the connection",
  });
}

/**
 * Opening, closing, and deleting connections, with the questions that come with
 * it. Render `PasswordDialog` with `passwordRequest`, and `ConnectPanel` with
 * `opening`.
 */
export function useDbConnection(onOpened?: () => void) {
  const [passwordRequest, setPasswordRequest] = useState<PasswordRequest | null>(null);
  /** The connection the user asked for last. A slower one must not take over the view. */
  const [opening, setOpening] = useState<Opening | null>(null);
  const { isActive } = useTabActive();
  const onOpenedRef = useRef(onOpened);
  onOpenedRef.current = onOpened;

  useEffect(() => {
    void useDbStore.getState().loadConnections();
  }, []);
  // Deleting a project changes its connections too
  useDataChanged(["connections", "projects"], () => {
    void useDbStore.getState().loadConnections();
  });

  const show = useCallback(({ connection, sql }: Opening) => {
    const { openWorkspace, openQueryTab } = useDbStore.getState();
    openWorkspace(connection.id);
    if (sql !== undefined) openQueryTab(connection.id, { sql });
    setOpening(null);
    onOpenedRef.current?.();
  }, []);

  const openingId = opening?.connection.id ?? "";
  // It can be edited after it failed
  const openingRow = useDbStore((s) => s.connections.find((c) => c.id === openingId));
  const attempt = useDbStore((s) => s.attempts[openingId]);
  const isOpen = useDbStore((s) => s.activePoolIds.has(openingId));
  useEffect(() => {
    // Someone who went to another page is not pulled back
    if (!opening || attempt || passwordRequest || !isActive) return;
    if (isOpen) show(opening);
    // Stopped, or no password was given
    else setOpening(null);
  }, [opening, attempt, isOpen, passwordRequest, isActive, show]);

  /** Open the workspace, connecting first when needed. With `sql`, in a new query tab. */
  const open = useCallback(
    async (connection: DbConnectionRow, sql?: string) => {
      const { activePoolIds, attempts, poolActivity } = useDbStore.getState();
      const { id } = connection;
      if (activePoolIds.has(id) && !attempts[id]) return show({ connection, sql });
      if (poolActivity[id] === "stopping" || poolActivity[id] === "disconnecting") return;
      setOpening({ connection, sql });
      // Already on its way: only show it
      if (activePoolIds.has(id) || poolActivity[id]) return;
      try {
        await openConnection(connection);
      } catch (err) {
        if (err instanceof PasswordNeeded) {
          setPasswordRequest({ connection, sql, error: err.reason });
        } else if (!(err instanceof ConnectionStopped)) {
          // The Island and the attempt in the store tell the user
          console.error(`Couldn't connect to ${connection.name}`, err);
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
      setOpening({ connection: conn, sql: passwordRequest?.sql });
      try {
        if (!(await openConnection(conn, password))) return;
      } catch (err) {
        if (err instanceof ConnectionStopped) return;
        // Null when the dialog was closed in the meantime
        setPasswordRequest((r) => r && { ...r, error: errorText(err) });
        return;
      }
      setPasswordRequest(null);
      if (saveToKeychain) {
        invoke("save_db_password", { connectionId: conn.id, password }).catch((err) =>
          toastError("Connected, but the password wasn't saved to the keychain", err),
        );
      }
    },
    [passwordRequest],
  );

  const cancelPassword = useCallback(() => {
    if (passwordRequest) stopConnecting(passwordRequest.connection.id);
    setPasswordRequest(null);
  }, [passwordRequest]);

  /** Ask for the password again, after it was refused and the dialog was closed. */
  const askPassword = useCallback(() => {
    if (openingRow) setPasswordRequest({ connection: openingRow, sql: opening?.sql, error: null });
  }, [opening, openingRow]);

  const retryOpening = useCallback(() => {
    if (openingRow) void open(openingRow, opening?.sql);
  }, [open, opening, openingRow]);

  /** Don't wait until the tables are read. */
  const openNow = useCallback(() => {
    if (opening) show(opening);
  }, [opening, show]);

  /** Go back to the list. A connection on its way continues, a failed one is forgotten. */
  const closeOpening = useCallback(() => {
    if (openingId) dismissFailure(openingId);
    setOpening(null);
  }, [openingId]);

  return {
    open,
    disconnect: disconnectDatabase,
    remove: removeDatabase,
    /** The connection that is on its way or that failed, for `ConnectPanel` */
    opening: attempt && openingRow ? openingRow : null,
    closeOpening,
    retryOpening,
    openNow,
    askPassword,
    passwordRequest,
    submitPassword,
    cancelPassword,
  };
}

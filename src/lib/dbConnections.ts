import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { countSavedQueries } from "@/db/queries/dbClient";
import { getServerById } from "@/db/queries/servers";
import { forgetSchema } from "@/hooks/useDbSchema";
import { notifyTableChanged } from "@/hooks/useTableData";
import { resolveCredentialField } from "@/lib/credentialSecret";
import type { ConnectionLost } from "@/lib/dbApi";
import { errorText } from "@/lib/errors";
import { resolveSshTunnel } from "@/lib/sshTunnel";
import { useDbStore } from "@/stores/dbStore";
import type { DbConnectionRow } from "@/types/db";

// ── Settings ────────────────────────────────────────────────────────

/** What the connection form edits. The password is kept apart from it. */
export type ConnectionSettings = Omit<
  DbConnectionRow,
  "id" | "last_connected_at" | "sort_order" | "created_at" | "updated_at"
>;

export const DEFAULT_PORTS: Record<string, number> = {
  mysql: 3306,
  mariadb: 3306,
  postgresql: 5432,
  sqlite: 0,
};
export const DEFAULT_SSH_LOCAL_PORT = 3307;
export const DEFAULT_COLOR = "#6b7280";
export const defaultUsername = (engine: string) => (engine === "postgresql" ? "postgres" : "root");

/** Clear what does not apply to the engine or is turned off. */
export function cleanSettings(s: ConnectionSettings): ConnectionSettings {
  const remote = s.engine !== "sqlite";
  const tunnel = remote && s.use_ssh_tunnel === 1;
  const ssl = remote && s.use_ssl === 1;
  return {
    name: s.name.trim(),
    engine: s.engine,
    project_id: s.project_id,
    host: (remote && s.host) || null,
    port: remote ? s.port : null,
    database_name: (remote && s.database_name) || null,
    username: (remote && s.username) || null,
    credential_id: (remote && s.credential_id) || null,
    credential_field: (remote && s.credential_field) || null,
    use_ssh_tunnel: tunnel ? 1 : 0,
    ssh_server_id: tunnel ? s.ssh_server_id : null,
    ssh_local_port: tunnel ? s.ssh_local_port : null,
    use_ssl: ssl ? 1 : 0,
    ssl_mode: ssl ? s.ssl_mode : "prefer",
    ssl_ca_path: (ssl && s.ssl_ca_path) || null,
    ssl_cert_path: (ssl && s.ssl_cert_path) || null,
    ssl_key_path: (ssl && s.ssl_key_path) || null,
    sqlite_file_path: (!remote && s.sqlite_file_path) || null,
    color: s.color,
  };
}

/** Whether the connection logs in with a password of its own, not a linked credential. */
export const usesOwnPassword = (s: Pick<DbConnectionRow, "engine" | "credential_id">) =>
  s.engine !== "sqlite" && !s.credential_id;

/**
 * Everything that decides which database is reached and who logs in. Compare it
 * to tell whether two versions of a connection are the same to the user.
 */
export async function targetOf(settings: ConnectionSettings): Promise<string> {
  const { name, project_id, color, ssh_local_port, ...target } = cleanSettings(settings);
  const server = target.ssh_server_id ? await getServerById(target.ssh_server_id) : undefined;
  return JSON.stringify([target, server && [server.host, server.port, server.username]]);
}

/** The target of every open connection. Its saved settings can be other ones by now. */
const openTargets = new Map<string, string>();

/** False when the connection is open with other settings than these. */
export async function isOpenWith(conn: DbConnectionRow): Promise<boolean> {
  return openTargets.get(conn.id) === (await targetOf(conn));
}

/**
 * Add a connection, or update the one with this id. Rejects when it was not
 * saved. The connection stays when only its password can't be saved.
 */
export async function saveConnection(
  id: string | undefined,
  settings: ConnectionSettings,
  password: string,
): Promise<{ id: string; passwordError: unknown }> {
  const data = cleanSettings(settings);
  const { createConnection, updateConnection } = useDbStore.getState();
  if (id) await updateConnection(id, data);
  const savedId = id ?? (await createConnection(data)).id;

  if (password && usesOwnPassword(data)) {
    try {
      await invoke("save_db_password", { connectionId: savedId, password });
    } catch (err) {
      return { id: savedId, passwordError: err };
    }
    sessionPasswords.delete(savedId);
  }
  return { id: savedId, passwordError: null };
}

// ── Passwords ───────────────────────────────────────────────────────

/** Passwords typed for open connections, so a reconnect to the same target doesn't ask again. */
const sessionPasswords = new Map<string, { password: string; target: string }>();

/** The password in the keychain. Null when there is none. */
export function keychainPassword(connectionId: string): Promise<string | null> {
  return invoke<string>("get_db_password", { connectionId }).catch(() => null);
}

/** A password for these settings that needs no question to the user. Null when there is none. */
export async function knownPassword(
  connectionId: string,
  settings: ConnectionSettings,
): Promise<string | null> {
  const typed = sessionPasswords.get(connectionId);
  if (typed && typed.target === (await targetOf(settings))) return typed.password;
  return keychainPassword(connectionId);
}

/** Remove the saved password of a connection. */
export async function forgetPassword(connectionId: string): Promise<void> {
  await invoke("delete_db_password", { connectionId });
  sessionPasswords.delete(connectionId);
}

/** There is no password, or it was refused. */
export class PasswordNeeded extends Error {
  constructor(
    /** Why the server refused the previous one */
    readonly reason: string | null,
  ) {
    super(reason ?? "This connection has no saved password.");
  }
}

const WRONG_PASSWORD =
  /access denied for user (?!.*to database)|password authentication failed|no password supplied|empty password returned|28P01/i;

// ── Connecting ──────────────────────────────────────────────────────

/** `localPort` is the preferred local end of the SSH tunnel. */
async function connectParams(
  id: string,
  s: ConnectionSettings,
  password: string | null,
  localPort: number | null,
) {
  const remote = s.engine !== "sqlite";
  return {
    connection_id: id,
    engine: s.engine,
    host: s.host,
    port: s.port,
    database_name: s.database_name,
    username: s.username,
    password:
      remote && s.credential_id
        ? await resolveCredentialField(s.credential_id, s.credential_field ?? "password")
        : password,
    sqlite_file_path: s.sqlite_file_path,
    use_ssl: s.use_ssl === 1,
    ssl_mode: s.ssl_mode,
    ssl_ca_path: s.ssl_ca_path,
    ssl_cert_path: s.ssl_cert_path,
    ssl_key_path: s.ssl_key_path,
    ssh_tunnel:
      remote && s.use_ssh_tunnel === 1 ? await resolveSshTunnel(s.ssh_server_id, localPort) : null,
  };
}

export interface TestResult {
  success: boolean;
  message: string;
  latency_ms: number;
}

/**
 * Try settings without opening the connection. `id` finds the saved password
 * when none was typed.
 */
export async function testConnection(
  id: string | undefined,
  settings: ConnectionSettings,
  typed: string | null,
): Promise<TestResult> {
  try {
    const password =
      typed || (id && usesOwnPassword(settings) ? await knownPassword(id, settings) : null);
    // No preferred port: the saved connection may already be using it.
    const params = await connectParams(id ?? "test", settings, password, null);
    return await invoke<TestResult>("dbc_test_connection", { params });
  } catch (err) {
    return { success: false, message: errorText(err), latency_ms: 0 };
  }
}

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

/**
 * Connect with the typed password, or else the known one. Rejects with
 * `PasswordNeeded` when the user has to type one. False when the connection is
 * already being opened or closed.
 */
export async function openConnection(conn: DbConnectionRow, typed?: string): Promise<boolean> {
  listenForLostConnections();
  const target = await targetOf(conn);
  const ownPassword = usesOwnPassword(conn);
  const password = ownPassword ? (typed ?? (await knownPassword(conn.id, conn))) : null;
  if (ownPassword && password === null) throw new PasswordNeeded(null);

  const store = useDbStore.getState();
  // Checked last: the keychain may have asked the user, who may have clicked again
  if (store.poolActivity[conn.id]) return false;
  store.setPoolActivity(conn.id, "connecting");
  try {
    const params = await connectParams(conn.id, conn, password, conn.ssh_local_port);
    await invoke<string>("dbc_connect", { params });
    openTargets.set(conn.id, target);
    store.markPoolConnected(conn.id);
    store.touchConnected(conn.id);
  } catch (err) {
    const reason = errorText(err);
    if (!ownPassword || !WRONG_PASSWORD.test(reason)) throw err;
    sessionPasswords.delete(conn.id);
    throw new PasswordNeeded(reason);
  } finally {
    store.setPoolActivity(conn.id, null);
  }
  if (ownPassword && typed !== undefined) {
    sessionPasswords.set(conn.id, { password: typed, target });
  }
  refreshOpenTables(conn.id);
  return true;
}

/** Close a connection. Its query tabs stay for the next time, everything else closes. */
export async function closeConnection(poolId: string) {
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
  openTargets.delete(poolId);
  try {
    await invoke("dbc_disconnect", { poolId });
  } finally {
    store.setPoolActivity(poolId, null);
  }
}

// ── Deleting ────────────────────────────────────────────────────────

/** What goes with a connection when it is deleted, for the question before it. */
export async function describeDeletion(conn: DbConnectionRow): Promise<string> {
  const savedQueries = await countSavedQueries(conn.id);
  const { tabs, dirtyTabIds } = useDbStore.getState();
  const own = tabs.filter((t) => t.connectionId === conn.id);
  const openQueries = own.filter((t) => t.type === "query" && t.sqlContent?.trim()).length;
  return [
    "Its settings and saved password are removed from Badami. The database itself is not touched.",
    savedQueries > 0 &&
      `${savedQueries} saved ${savedQueries === 1 ? "query is" : "queries are"} kept and shown with your other connections.`,
    openQueries > 0 &&
      `${openQueries} open query ${openQueries === 1 ? "tab closes" : "tabs close"} and its unsaved SQL is lost.`,
    own.some((t) => dirtyTabIds.has(t.id)) &&
      "Changes that are not applied yet are lost and running queries are stopped.",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Close and delete a connection. Rejects when it is still there. Resolves with
 * the error when only its password stayed in the keychain.
 */
export async function deleteConnection(id: string): Promise<{ passwordError: unknown }> {
  const { activePoolIds, deleteConnection: deleteRow } = useDbStore.getState();
  if (activePoolIds.has(id)) await closeConnection(id).catch(console.error);
  await deleteRow(id);
  try {
    await invoke("delete_db_password", { connectionId: id });
    return { passwordError: null };
  } catch (err) {
    return { passwordError: err };
  }
}

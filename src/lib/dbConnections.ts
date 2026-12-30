import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { countSavedQueries } from "@/db/queries/dbClient";
import { getServerById } from "@/db/queries/servers";
import { forgetSchema, knownTableCount, readSchema } from "@/hooks/useDbSchema";
import { notifyTableChanged } from "@/hooks/useTableData";
import { resolveCredentialField } from "@/lib/credentialSecret";
import type { ConnectionLost } from "@/lib/dbApi";
import { errorText } from "@/lib/errors";
import { requestIntent } from "@/lib/openIntent";
import { resolveSshTunnel } from "@/lib/sshTunnel";
import { useActivityStore } from "@/stores/activityStore";
import { useAppTabStore } from "@/stores/appTabStore";
import { useDbStore, type ConnectStage } from "@/stores/dbStore";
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
export const ENGINE_LABELS: Record<string, string> = {
  mysql: "MySQL",
  mariadb: "MariaDB",
  postgresql: "PostgreSQL",
  sqlite: "SQLite",
};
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
  /** Remove the saved password when none is typed */
  forget = false,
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
  } else if (forget) {
    try {
      await forgetPassword(savedId);
    } catch (err) {
      return { id: savedId, passwordError: err };
    }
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

/** The user stopped it, so there is nothing to report. */
export class ConnectionStopped extends Error {
  constructor(name: string) {
    super(`Connecting to ${name} was stopped by the user.`);
  }
}

export interface ConnectFailure {
  title: string;
  description: string;
  /** The server answered, and refused who signs in */
  isPassword: boolean;
}

/** A failed attempt in plain words. Show the text of the server next to it. */
export function explainFailure(
  conn: Pick<DbConnectionRow, "name" | "host" | "port" | "database_name" | "credential_id">,
  error: string,
): ConnectFailure {
  const place = conn.host || "localhost";
  const failure = (title: string, description: string) => ({ title, description, isPassword: false });
  if (WRONG_PASSWORD.test(error)) {
    return {
      title: "Password not accepted",
      description: conn.credential_id
        ? "The server answered, but refused the user name or the password from Credentials."
        : "The server answered, but refused the user name or password.",
      isPassword: true,
    };
  }
  if (/^SSH tunnel failed|SSH connection lost/i.test(error)) {
    return failure("The tunnel didn't open", "The SSH server in between couldn't be used. Check that server first.");
  }
  if (/unknown database|database ".*" does not exist/i.test(error)) {
    return failure(
      "That database doesn't exist",
      `The server is fine, but it has no database named ${conn.database_name || "that"}.`,
    );
  }
  if (/access denied for user .*to database|permission denied for database/i.test(error)) {
    return failure("No access to this database", "The sign-in worked, but this user may not open the database.");
  }
  if (/too many (connections|clients)|remaining connection slots/i.test(error)) {
    return failure("The server is full", "It has no free connection right now. Try again in a moment.");
  }
  if (/failed to lookup address|name or service not known|nodename nor servname|no such host/i.test(error)) {
    return failure("Server not found", `There is no server named ${place}. Check the host name.`);
  }
  if (/connection refused|os error (61|111|10061)\b/i.test(error)) {
    return failure(
      "The server didn't answer",
      `Nothing listens on ${place}, port ${conn.port ?? "unknown"}. Check that the database runs and that the port is right.`,
    );
  }
  if (/timed? ?out|unreachable|no route to host/i.test(error)) {
    return failure(
      "The server can't be reached",
      `${place} gave no answer. Check your network, a VPN, or a firewall in between.`,
    );
  }
  if (/\b(tls|ssl|certificate)\b/i.test(error)) {
    return failure("No secure connection", "The server and the SSL settings of this connection don't match.");
  }
  if (/there is no file at/i.test(error)) {
    return failure("File not found", "The SQLite file was moved, renamed, or deleted.");
  }
  return failure(`Couldn't connect to ${conn.name}`, "The connection didn't open.");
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

export const connectActivity = (connectionId: string) => `db:${connectionId}`;

/** Show the connection on the Database page, connecting first when needed. */
function showConnection(connectionId: string) {
  requestIntent("database", { type: "open", id: connectionId });
  useAppTabStore.getState().openPath("/database");
}

const STAGE_DETAILS: Record<ConnectStage, (conn: DbConnectionRow) => string> = {
  prepare: () => "Getting the sign-in details",
  connect: (conn) =>
    conn.engine === "sqlite"
      ? "Opening the file"
      : conn.use_ssh_tunnel === 1
        ? "Opening the tunnel and signing in"
        : "Reaching the server and signing in",
  read: () => "Reading the tables",
};

/** Ends what runs for a connection that is being opened, by connection id */
const stops = new Map<string, () => void>();

/** Stop opening a connection. Does nothing when it is not being opened. */
export function stopConnecting(connectionId: string) {
  stops.get(connectionId)?.();
}

/** Forget a failed attempt, here and in the Island. */
export function dismissFailure(connectionId: string) {
  if (!useDbStore.getState().attempts[connectionId]?.error) return;
  useDbStore.getState().setAttempt(connectionId, null);
  useActivityStore.getState().dismissActivity(connectActivity(connectionId));
}

/** Move an attempt to its next stage. */
function enterStage(conn: DbConnectionRow, stage: ConnectStage) {
  const { attempts, setAttempt } = useDbStore.getState();
  const previous = attempts[conn.id];
  const now = Date.now();
  setAttempt(conn.id, {
    stage,
    startedAt: previous?.startedAt ?? now,
    stageStartedAt: now,
    took: previous ? { ...previous.took, [previous.stage]: now - previous.stageStartedAt } : {},
    error: null,
  });
  useActivityStore
    .getState()
    .updateActivity(connectActivity(conn.id), { detail: STAGE_DETAILS[stage](conn) });
}

/**
 * Connect with the typed password, or else the known one. Rejects with
 * `PasswordNeeded` when the user has to type one, and with `ConnectionStopped`
 * when the user stopped it. False when the connection is already being opened or
 * closed. Resolves once connected: the tables are still being read then, until
 * the attempt is gone from the store.
 */
export async function openConnection(conn: DbConnectionRow, typed?: string): Promise<boolean> {
  listenForLostConnections();
  const store = useDbStore.getState();
  if (store.poolActivity[conn.id]) return false;
  const activity = connectActivity(conn.id);
  const { startActivity, failActivity, dismissActivity } = useActivityStore.getState();

  let stop!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    stop = () => reject(new ConnectionStopped(conn.name));
  });
  stopped.catch(() => {});
  stops.set(conn.id, stop);
  store.setPoolActivity(conn.id, "connecting");
  store.setAttempt(conn.id, null);
  startActivity({
    id: activity,
    title: `Connecting to ${conn.name}`,
    onCancel: () => stopConnecting(conn.id),
    onOpen: () => showConnection(conn.id),
  });
  enterStage(conn, "prepare");

  const ownPassword = usesOwnPassword(conn);
  const prepare = async () => {
    const target = await targetOf(conn);
    const password = ownPassword ? (typed ?? (await knownPassword(conn.id, conn))) : null;
    if (ownPassword && password === null) throw new PasswordNeeded(null);
    return { target, params: await connectParams(conn.id, conn, password, conn.ssh_local_port) };
  };
  let connecting: Promise<string> | undefined;
  try {
    const { target, params } = await Promise.race([prepare(), stopped]);
    enterStage(conn, "connect");
    connecting = invoke<string>("dbc_connect", { params });
    await Promise.race([connecting, stopped]);
    openTargets.set(conn.id, target);
    store.markPoolConnected(conn.id);
    store.touchConnected(conn.id);
    store.setPoolActivity(conn.id, null);
    if (ownPassword && typed !== undefined) {
      sessionPasswords.set(conn.id, { password: typed, target });
    }
  } catch (err) {
    stops.delete(conn.id);
    if (err instanceof ConnectionStopped && connecting) {
      // The backend can't give up halfway. Close what it still opens.
      store.setPoolActivity(conn.id, "stopping");
      void connecting
        .then(
          () => invoke("dbc_disconnect", { poolId: conn.id }),
          () => {},
        )
        .catch(console.error)
        .finally(() => store.setPoolActivity(conn.id, null));
    } else {
      store.setPoolActivity(conn.id, null);
    }
    if (err instanceof ConnectionStopped || err instanceof PasswordNeeded) {
      store.setAttempt(conn.id, null);
      dismissActivity(activity);
      throw err;
    }

    const reason = errorText(err);
    const attempt = useDbStore.getState().attempts[conn.id];
    if (attempt) store.setAttempt(conn.id, { ...attempt, error: reason });
    const failure = explainFailure(conn, reason);
    failActivity(activity, {
      title: failure.isPassword ? `${conn.name} refused the sign-in` : `${conn.name} didn't open`,
      detail: failure.isPassword ? "Wrong user name or password" : failure.title,
      action: { label: "Try again", run: () => showConnection(conn.id) },
      onOpen: () => showConnection(conn.id),
    });
    if (!ownPassword || !failure.isPassword) throw err;
    sessionPasswords.delete(conn.id);
    throw new PasswordNeeded(reason);
  }
  refreshOpenTables(conn.id);
  void readTables(conn);
  return true;
}

/** The last stage. The connection already works, so a list that fails to load says so itself. */
async function readTables(conn: DbConnectionRow) {
  const stop = async () => {
    // After a reconnect its tabs can hold work
    const { tabs, confirmLoss } = useDbStore.getState();
    const own = tabs.filter((t) => t.connectionId === conn.id).map((t) => t.id);
    if (await confirmLoss(own, `Disconnect from ${conn.name}?`)) await closeConnection(conn.id);
  };
  const onStop = () => void stop().catch(console.error);
  stops.set(conn.id, onStop);
  enterStage(conn, "read");
  await readSchema(conn.id);
  // Closed in the meantime
  if (stops.get(conn.id) !== onStop) return;
  stops.delete(conn.id);
  useDbStore.getState().setAttempt(conn.id, null);
  const { finishActivity, dismissActivity } = useActivityStore.getState();
  // Dropped right away: the workspace says so
  if (!useDbStore.getState().activePoolIds.has(conn.id)) {
    return dismissActivity(connectActivity(conn.id));
  }
  const count = knownTableCount(conn.id);
  finishActivity(connectActivity(conn.id), {
    title: `Connected to ${conn.name}`,
    detail: [
      ENGINE_LABELS[conn.engine] ?? conn.engine,
      count !== null && `${count.toLocaleString()} ${count === 1 ? "table" : "tables"}`,
    ]
      .filter(Boolean)
      .join(", "),
    onOpen: () => showConnection(conn.id),
  });
}

/** Close a connection. Its query tabs stay for the next time, everything else closes. */
export async function closeConnection(poolId: string) {
  const store = useDbStore.getState();
  stops.delete(poolId);
  store.setPoolActivity(poolId, "disconnecting");
  store.setAttempt(poolId, null);
  useActivityStore.getState().dismissActivity(connectActivity(poolId));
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

/** What else a deletion changes. Only what is true for this connection. */
export async function deletionEffects(conn: DbConnectionRow): Promise<{ text: string; stays: boolean }[]> {
  const savedQueries = await countSavedQueries(conn.id);
  const { tabs, dirtyTabIds } = useDbStore.getState();
  const own = tabs.filter((t) => t.connectionId === conn.id);
  const openQueries = own.filter((t) => t.type === "query" && t.sqlContent?.trim()).length;
  const effects: { text: string; stays: boolean }[] = [];
  if (savedQueries > 0) {
    effects.push({
      stays: true,
      text: `${savedQueries} saved ${savedQueries === 1 ? "query is" : "queries are"} kept and shown with your other connections.`,
    });
  }
  if (openQueries > 0) {
    effects.push({
      stays: false,
      text: `${openQueries} open query ${openQueries === 1 ? "tab closes" : "tabs close"} and ${openQueries === 1 ? "its" : "their"} unsaved SQL is lost.`,
    });
  }
  if (own.some((t) => dirtyTabIds.has(t.id))) {
    effects.push({
      stays: false,
      text: "Changes that are not applied yet are lost and running queries are stopped.",
    });
  }
  return effects;
}

/** The same in one text, for the assistant. */
export async function describeDeletion(conn: DbConnectionRow): Promise<string> {
  return [
    "Its settings and saved password are removed from Badami. The database itself is not touched.",
    ...(await deletionEffects(conn)).map((e) => e.text),
  ].join("\n");
}

/**
 * Close and delete a connection. Rejects when it is still there. Resolves with
 * the error when only its password stayed in the keychain.
 */
export async function deleteConnection(id: string): Promise<{ passwordError: unknown }> {
  const { activePoolIds, deleteConnection: deleteRow } = useDbStore.getState();
  if (activePoolIds.has(id)) await closeConnection(id).catch(console.error);
  dismissFailure(id);
  await deleteRow(id);
  try {
    await invoke("delete_db_password", { connectionId: id });
    return { passwordError: null };
  } catch (err) {
    return { passwordError: err };
  }
}

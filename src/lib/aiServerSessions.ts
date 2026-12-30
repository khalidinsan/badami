import { invoke } from "@tauri-apps/api/core";
import { v4 as uuidv4 } from "uuid";
import { untilStopped } from "@/lib/ideAgentTools";
import { isSessionLost } from "@/lib/remoteFiles";
import { connectFiles, connectShell, filesProtocol } from "@/lib/serverConnect";
import { serverErrorText } from "@/lib/serverErrors";
import { useServerStore } from "@/stores/serverStore";
import type { ServerCredentialRow } from "@/types/db";

/**
 * Connections of the AI assistant: up to one for files and one for commands per
 * server, apart from the ones the user has open. They open when needed, stay
 * open for the next call, and close after a while without one.
 */

const IDLE_MS = 5 * 60_000;

type Kind = "files" | "shell";

interface Connection {
  /** Session id in the backend */
  id: string;
  kind: Kind;
  server: ServerCredentialRow;
  settings: string;
  ready: Promise<void>;
  /** Calls that are using it */
  users: number;
  idleTimer?: ReturnType<typeof setTimeout>;
  /** No new calls. It closes after the last one. */
  retired: boolean;
}

const connections = new Map<string, Connection>();

/** What a connection depends on. A server with other settings needs another one. */
export const connectionSettings = (server: ServerCredentialRow) =>
  JSON.stringify([
    server.id,
    server.protocol,
    server.host,
    server.port,
    server.username,
    server.auth_type,
    server.pem_key_id,
    server.pem_file_path,
    server.credential_id,
  ]);

function open(kind: Kind, server: ServerCredentialRow): Connection {
  const id = `ai-${kind}-${uuidv4()}`;
  const connect = kind === "files" ? connectFiles : connectShell;
  const connection: Connection = {
    id,
    kind,
    server,
    settings: connectionSettings(server),
    ready: connect(server, id).then(
      () => void useServerStore.getState().touchServerConnected(server.id),
      (err) => {
        retire(connection);
        throw new Error(`Couldn't connect to ${server.name}: ${serverErrorText(err)}`);
      },
    ),
    users: 0,
    retired: false,
  };
  connections.set(`${kind}:${server.id}`, connection);
  return connection;
}

function disconnect({ kind, server, id, ready }: Connection) {
  const command = kind === "shell" ? "ssh_disconnect" : `${filesProtocol(server)}_disconnect`;
  // One that is still connecting has nothing to disconnect yet
  ready.then(() => invoke(command, { sessionId: id })).catch(() => {});
}

function retire(connection: Connection) {
  if (connection.retired) return;
  connection.retired = true;
  clearTimeout(connection.idleTimer);
  const key = `${connection.kind}:${connection.server.id}`;
  if (connections.get(key) === connection) connections.delete(key);
  if (connection.users === 0) disconnect(connection);
}

function release(connection: Connection) {
  connection.users--;
  if (connection.users > 0) return;
  if (connection.retired) disconnect(connection);
  else connection.idleTimer = setTimeout(() => retire(connection), IDLE_MS);
}

/** Find out whether a connection that was idle still works. Changes nothing. */
async function probe({ kind, server, id }: Connection) {
  const [command, args] =
    kind === "shell"
      ? ["ssh_exec_command", { command: "exit 0" }]
      : [server.protocol === "ssh" ? "sftp_stat" : "ftp_list_dir", { path: "/" }];
  await invoke(command as string, { sessionId: id, ...(args as object) }).catch((err) => {
    if (isSessionLost(err)) throw err;
  });
}

interface CallOptions {
  signal: AbortSignal;
  /**
   * The call changes something. It is never sent twice: when the connection
   * drops during the call, nobody knows whether it went through.
   */
  once?: boolean;
}

async function use<T>(
  kind: Kind,
  server: ServerCredentialRow,
  { signal, once = false }: CallOptions,
  call: (sessionId: string) => Promise<T>,
): Promise<T> {
  for (let retried = false; ; retried = true) {
    signal.throwIfAborted();
    let current = connections.get(`${kind}:${server.id}`);
    if (current && current.settings !== connectionSettings(server)) {
      retire(current);
      current = undefined;
    }
    const connection = current ?? open(kind, server);
    clearTimeout(connection.idleTimer);
    connection.users++;

    let sent = false;
    const work = (async () => {
      await connection.ready;
      signal.throwIfAborted();
      if (once && current) {
        await probe(connection);
        signal.throwIfAborted();
      }
      sent = true;
      return call(connection.id);
    })();
    // After a stop, the server can still be busy with it.
    work.finally(() => release(connection)).catch(() => {});

    try {
      return await untilStopped(work, signal);
    } catch (err) {
      if (signal.aborted) {
        // Closing the session is the only way to stop waiting for a command.
        if (kind === "shell" && sent && connection.users === 1) {
          retire(connection);
          disconnect(connection);
        }
        throw err;
      }
      if (!isSessionLost(err)) throw err;
      retire(connection);
      if (once && sent) {
        throw new Error(
          `The connection to ${server.name} dropped. This may or may not have gone through. Check the server before trying again.`,
        );
      }
      if (retried) throw new Error(`The connection to ${server.name} was lost. ${serverErrorText(err)}`);
    }
  }
}

/** Call SFTP, or FTP when that is what the server speaks. */
export const withFiles = <T>(
  server: ServerCredentialRow,
  options: CallOptions,
  call: (sessionId: string) => Promise<T>,
) => use("files", server, options, call);

/** Call an SSH session that runs commands. */
export const withShell = <T>(
  server: ServerCredentialRow,
  options: CallOptions,
  call: (sessionId: string) => Promise<T>,
) => use("shell", server, options, call);

/** Whether the assistant is connected to browse this server's files. */
export const hasFilesConnection = (server: ServerCredentialRow) =>
  connections.get(`files:${server.id}`)?.settings === connectionSettings(server);

/** Close the assistant's connections to a server, or to all of them. */
export function closeAiConnections(serverId?: string) {
  for (const connection of [...connections.values()]) {
    if (!serverId || connection.server.id === serverId) retire(connection);
  }
}

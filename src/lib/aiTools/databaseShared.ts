import { homeDir, join } from "@tauri-apps/api/path";
import { getConnectionById } from "@/db/queries/dbClient";
import { getServerById } from "@/db/queries/servers";
import {
  isOpenWith,
  knownPassword,
  openConnection,
  PasswordNeeded,
  targetOf,
  usesOwnPassword,
} from "@/lib/dbConnections";
import { listDatabases, type DatabaseEntry } from "@/lib/dbApi";
import { isVaultLocked, readCredential } from "@/lib/vaultItems";
import { useDbStore, type DbEngine } from "@/stores/dbStore";
import type { DbConnectionRow } from "@/types/db";
import { abortable } from "./databaseQuery";
import type { Approval, ApprovalInput, ItemRef, ToolArgs, ToolContext } from "./types";

const ENGINE_NAMES: Record<string, string> = {
  mysql: "MySQL",
  mariadb: "MariaDB",
  postgresql: "PostgreSQL",
  sqlite: "SQLite",
};

export const engineOf = (conn: DbConnectionRow) => conn.engine as DbEngine;

export const connectionItem = (conn: Pick<DbConnectionRow, "id" | "name">): ItemRef => ({
  kind: "db_connection",
  id: conn.id,
  title: conn.name,
});

export const CONNECTION_ID = {
  type: "string",
  description: "Id from list_db_connections",
};
export const DATABASE = {
  type: "string",
  description:
    "Database (MySQL, MariaDB) or schema (PostgreSQL), from get_db_schema. Always main for SQLite.",
};

export async function connectionOf(id: string): Promise<DbConnectionRow> {
  const conn = await getConnectionById(id);
  if (!conn) {
    throw new Error(
      `There is no database connection with id "${id}". Get valid ids from list_db_connections.`,
    );
  }
  return conn;
}

/** Where the connection of a tool call went when the user was asked */
const approvedTargets = new WeakMap<ToolArgs, string>();

async function refuseOldPool(conn: DbConnectionRow) {
  if (!useDbStore.getState().activePoolIds.has(conn.id) || (await isOpenWith(conn))) return;
  throw new Error(
    `"${conn.name}" is still open with its old settings. Nothing was run. Disconnect it with set_db_connection_state, then try again.`,
  );
}

/**
 * The connection to ask about. `approvedConnection` has to find the same target
 * after the user agreed. Set `anyPool` when the call does not use the open pool.
 */
export async function askingConnection(args: ToolArgs, anyPool = false): Promise<DbConnectionRow> {
  const conn = await connectionOf(args.connection_id);
  if (!anyPool) await refuseOldPool(conn);
  approvedTargets.set(args, await targetOf(conn));
  return conn;
}

export async function approvedConnection(args: ToolArgs): Promise<DbConnectionRow> {
  const conn = await connectionOf(args.connection_id);
  if (approvedTargets.get(args) !== (await targetOf(conn))) {
    throw new Error(
      `The settings of "${conn.name}" were changed while the user was asked. Nothing was run. Try again.`,
    );
  }
  return conn;
}

export function bounded(value: number | null | undefined, fallback: number, max: number): number {
  return Math.min(max, Math.max(1, Math.floor(value ?? fallback)));
}

export const startAt = (offset: number | null | undefined) => Math.max(0, Math.floor(offset ?? 0));

/** A path on this computer. `~` is the home folder. */
export async function localPath(path: string): Promise<string> {
  if (path.startsWith("~/")) return join(await homeDir(), path.slice(2));
  if (!/^(?:\/|\\\\|[A-Za-z]:[\\/])/.test(path)) {
    throw new Error(`"${path}" is not a full path. Start it with / or ~/`);
  }
  return path;
}

// ── Asking ──────────────────────────────────────────────────────────

type Address = Pick<
  DbConnectionRow,
  "engine" | "host" | "port" | "username" | "use_ssh_tunnel" | "ssh_server_id" | "sqlite_file_path"
>;

/** Where a connection goes, for the user to check. */
export async function describeAddress(conn: Address): Promise<string> {
  const engine = ENGINE_NAMES[conn.engine] ?? conn.engine;
  if (conn.engine === "sqlite") return `${engine} file ${conn.sqlite_file_path ?? "(not set)"}`;
  const address = [conn.host ?? "localhost", conn.port].filter(Boolean).join(":");
  const user = conn.username ? ` as ${conn.username}` : "";
  if (conn.use_ssh_tunnel !== 1) return `${engine} at ${address}${user}`;
  const server = conn.ssh_server_id ? await getServerById(conn.ssh_server_id) : undefined;
  return `${engine} at ${address}${user}, through the SSH server ${server?.name ?? "(not set)"}`;
}

/** The address, and the credential whose password is sent there. */
export async function describeTarget(
  conn: Address & Pick<DbConnectionRow, "credential_id" | "credential_field">,
): Promise<string> {
  const address = await describeAddress(conn);
  if (conn.engine === "sqlite" || !conn.credential_id) return address;
  const field = conn.credential_field ?? "password";
  try {
    const item = await readCredential(conn.credential_id);
    return `${address}, with the ${field} of the credential "${item?.credential.name ?? "(deleted)"}"`;
  } catch (err) {
    if (!isVaultLocked(err)) throw err;
    return `${address}, with the ${field} of a credential in the locked vault`;
  }
}

/** What the user allows to be read. A connection with another target needs a new answer. */
export async function readGrant(conn: DbConnectionRow): Promise<NonNullable<Approval["remember"]>> {
  return {
    key: `connection:${conn.id}:read:${await targetOf(conn)}`,
    label: `Allow reading "${conn.name}" in this chat`,
  };
}

/** Asks for the password when the connection has to be opened and none is known. */
export async function passwordInputs(
  conn: DbConnectionRow,
  askAnyway = false,
): Promise<ApprovalInput[] | undefined> {
  if (!usesOwnPassword(conn)) return undefined;
  if (!askAnyway) {
    if (useDbStore.getState().activePoolIds.has(conn.id)) return undefined;
    if ((await knownPassword(conn.id, conn)) !== null) return undefined;
  }
  return [
    {
      key: "password",
      label: `Password for ${conn.name}. Leave it empty if the account has none.`,
      secret: true,
      optional: true,
    },
  ];
}

/** Reading asks once per connection and target in a chat. */
export async function readApproval(conn: DbConnectionRow, askPassword = false): Promise<Approval> {
  const inputs = await passwordInputs(conn, askPassword);
  return {
    title: `Read from "${conn.name}"?`,
    description: `${await describeTarget(conn)}\nThe assistant can look at its tables and rows, but not change them.`,
    confirmLabel: "Allow reading",
    inputs,
    // A remembered answer would leave out the password
    remember: inputs ? undefined : await readGrant(conn),
  };
}

/** Anything that can write asks every time. */
export async function writeApproval(
  conn: DbConnectionRow,
  database: string,
  { effect, ...approval }: Omit<Approval, "description" | "inputs" | "remember"> & {
    effect?: string;
  },
): Promise<Approval> {
  return {
    ...approval,
    description: [
      `Connection: ${conn.name} (${await describeTarget(conn)})`,
      `${conn.engine === "postgresql" ? "Schema" : "Database"}: ${database}`,
      effect,
    ]
      .filter(Boolean)
      .join("\n"),
    inputs: await passwordInputs(conn),
  };
}

// ── Connecting ──────────────────────────────────────────────────────

function whenIdle(poolId: string): Promise<void> {
  return new Promise((resolve) => {
    if (!useDbStore.getState().poolActivity[poolId]) return resolve();
    const unsubscribe = useDbStore.subscribe((state) => {
      if (state.poolActivity[poolId]) return;
      unsubscribe();
      resolve();
    });
  });
}

/** Use the open connection, or open it as the Database page does. */
export async function connect(conn: DbConnectionRow, ctx: ToolContext): Promise<void> {
  let typed: string | undefined = ctx.inputs.password;
  for (;;) {
    await abortable(ctx.signal, whenIdle(conn.id));
    await refuseOldPool(conn);
    if (useDbStore.getState().activePoolIds.has(conn.id)) return;
    try {
      if (await abortable(ctx.signal, openConnection(conn, typed))) return;
    } catch (err) {
      if (!(err instanceof PasswordNeeded)) throw err;
      if (err.reason !== null) {
        throw new Error(
          `The password was refused: ${err.reason} Call set_db_connection_state with action connect and ask_password true, so the user can type another one.`,
        );
      }
      // The user was asked and left it empty
      typed = "";
    }
  }
}

/** The exact name of a database, or the default one. */
export async function resolveDatabase(
  conn: DbConnectionRow,
  wanted: string | null | undefined,
  signal: AbortSignal,
): Promise<{ database: string; all: DatabaseEntry[] }> {
  const all = await abortable(signal, listDatabases(conn.id));
  const found = wanted ? all.find((d) => d.name === wanted) : (all.find((d) => d.is_default) ?? all[0]);
  if (!found) {
    const kind = conn.engine === "postgresql" ? "schema" : "database";
    throw new Error(
      `"${conn.name}" has no ${kind} ${wanted ? `named "${wanted}"` : "yet"}. It has: ${all.map((d) => d.name).join(", ") || "none"}.`,
    );
  }
  return { database: found.name, all };
}

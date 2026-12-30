import { invoke } from "@tauri-apps/api/core";
import { getCredentialById, getFieldsByCredential } from "@/db/queries/credentials";
import { countSavedQueries, getConnectionById, getConnections } from "@/db/queries/dbClient";
import { getProjectById } from "@/db/queries/projects";
import { getServerById } from "@/db/queries/servers";
import {
  cleanSettings,
  closeConnection,
  DEFAULT_COLOR,
  DEFAULT_PORTS,
  DEFAULT_SSH_LOCAL_PORT,
  defaultUsername,
  deleteConnection,
  describeDeletion,
  forgetPassword,
  keychainPassword,
  saveConnection,
  testConnection,
  usesOwnPassword,
  type ConnectionSettings,
} from "@/lib/dbConnections";
import { errorText } from "@/lib/errors";
import { useDbStore } from "@/stores/dbStore";
import type { DbConnectionRow } from "@/types/db";
import { abortable } from "./databaseQuery";
import {
  approvedConnection,
  askingConnection,
  bounded,
  connect,
  CONNECTION_ID,
  connectionItem,
  connectionOf,
  describeAddress,
  describeTarget,
  localPath,
  readApproval,
  startAt,
} from "./databaseShared";
import { itemUrl } from "./items";
import type { ToolArgs, ToolSpec } from "./types";

// ── Looking ─────────────────────────────────────────────────────────

function stateOf(id: string): string {
  const { activePoolIds, poolActivity, lostPools } = useDbStore.getState();
  if (poolActivity[id]) return poolActivity[id];
  if (activePoolIds.has(id)) return "connected";
  return lostPools[id] ? `connection lost: ${lostPools[id]}` : "not connected";
}

async function passwordState(conn: DbConnectionRow): Promise<string> {
  if (conn.engine === "sqlite") return "not used";
  if (conn.credential_id) return "from the linked credential";
  return (await keychainPassword(conn.id)) === null ? "not saved" : "saved in the keychain";
}

const listConnections: ToolSpec = {
  name: "list_db_connections",
  description:
    "List the saved database connections, with their id, address, and whether they are open. Pass id for every setting of one connection. Passwords are never shown.",
  properties: {
    id: { type: "string", description: "Show all settings of this connection only" },
    project_id: { type: "string", description: "Only connections of this project" },
    search: { type: "string", description: "Part of the name, host, database, or file" },
    limit: { type: "integer", description: "Default 50, at most 200" },
    offset: { type: "integer" },
  },
  busy: "Looking up database connections",
  run: async ({ id, project_id, search, limit, offset }) => {
    if (id) {
      const conn = await connectionOf(id);
      return {
        data: {
          ...conn,
          state: stateOf(id),
          password: await passwordState(conn),
          url: itemUrl(connectionItem(conn)),
        },
      };
    }
    const term = search?.toLowerCase();
    const found = (await getConnections()).filter(
      (c) =>
        (!project_id || c.project_id === project_id) &&
        (!term ||
          [c.name, c.host, c.database_name, c.sqlite_file_path].some((text) =>
            text?.toLowerCase().includes(term),
          )),
    );
    const start = startAt(offset);
    const shown = found.slice(start, start + bounded(limit, 50, 200));
    const next = start + shown.length;
    return {
      data: {
        total: found.length,
        connections: await Promise.all(
          shown.map(async (c) => ({
            id: c.id,
            name: c.name,
            address: await describeAddress(c),
            database: c.database_name ?? undefined,
            project_id: c.project_id ?? undefined,
            state: stateOf(c.id),
            url: itemUrl(connectionItem(c)),
          })),
        ),
        ...(next < found.length && { next_offset: next }),
      },
    };
  },
};

// ── Saving ──────────────────────────────────────────────────────────

const SIMPLE_FIELDS = [
  "project_id",
  "host",
  "port",
  "database_name",
  "username",
  "ssh_local_port",
  "ssl_ca_path",
  "ssl_cert_path",
  "ssl_key_path",
  "sqlite_file_path",
] as const;
const PATH_FIELDS = ["ssl_ca_path", "ssl_cert_path", "ssl_key_path", "sqlite_file_path"] as const;

/** A change to one of these can send the password, or the assistant, somewhere else. */
const ADDRESS_FIELDS: (keyof ConnectionSettings)[] = [
  "engine",
  "host",
  "port",
  "credential_id",
  "credential_field",
  "use_ssh_tunnel",
  "ssh_server_id",
  "use_ssl",
  "ssl_mode",
  "ssl_ca_path",
  "ssl_cert_path",
  "ssl_key_path",
  "sqlite_file_path",
];

interface SavePlan {
  before: DbConnectionRow | null;
  settings: ConnectionSettings;
  /** Settings that will differ from what is saved */
  changed: (keyof ConnectionSettings)[];
}

/** What each call would save when the user was asked */
const approvedPlans = new WeakMap<ToolArgs, string>();
const planKey = ({ settings, changed }: SavePlan) => JSON.stringify([settings, changed]);

/** The settings after this call, checked. Changes nothing. */
async function planSave(args: ToolArgs): Promise<SavePlan> {
  const before = args.id ? await connectionOf(args.id) : null;
  for (const key of ["name", "engine", "color"]) {
    if (args[key] === null || args[key] === "") throw new Error(`${key} can't be empty.`);
  }
  if (!before && (!args.name || !args.engine)) {
    throw new Error("A new connection needs a name and an engine.");
  }
  const engine: string = args.engine ?? before?.engine;
  const settings: ConnectionSettings = {
    ...(before ?? {
      project_id: null,
      host: "localhost",
      port: DEFAULT_PORTS[engine],
      database_name: null,
      username: defaultUsername(engine),
      credential_id: null,
      credential_field: null,
      use_ssh_tunnel: 0,
      ssh_server_id: null,
      ssh_local_port: null,
      use_ssl: 0,
      ssl_mode: "prefer",
      ssl_ca_path: null,
      ssl_cert_path: null,
      ssl_key_path: null,
      sqlite_file_path: null,
      color: DEFAULT_COLOR,
    }),
    name: args.name ?? before?.name,
    engine,
    ...(args.color && { color: args.color }),
  };
  for (const key of SIMPLE_FIELDS) {
    if (args[key] !== undefined) Object.assign(settings, { [key]: args[key] });
  }
  for (const key of PATH_FIELDS) {
    if (args[key]) settings[key] = await localPath(args[key]);
  }
  if (args.credential_id !== undefined) {
    settings.credential_id = args.credential_id;
    settings.credential_field = args.credential_id ? "password" : null;
  }
  if (args.credential_field) {
    if (!settings.credential_id) throw new Error("credential_field needs a credential_id.");
    settings.credential_field = args.credential_field;
  }
  if (args.ssh_server_id !== undefined) {
    settings.ssh_server_id = args.ssh_server_id;
    settings.use_ssh_tunnel = args.ssh_server_id ? 1 : 0;
  }
  if (settings.use_ssh_tunnel === 1) settings.ssh_local_port ??= DEFAULT_SSH_LOCAL_PORT;
  if (args.ssl_mode !== undefined) {
    const off = args.ssl_mode === null || args.ssl_mode === "off";
    settings.use_ssl = off ? 0 : 1;
    if (!off) settings.ssl_mode = args.ssl_mode;
  }

  const clean = cleanSettings(settings);
  await checkSettings(clean, args);
  const changed = (Object.keys(clean) as (keyof ConnectionSettings)[]).filter(
    (key) => clean[key] !== (before?.[key] ?? null),
  );
  return { before, settings: clean, changed };
}

async function checkSettings(s: ConnectionSettings, args: ToolArgs) {
  if (!s.name) throw new Error("name can't be empty.");
  if (!/^#[0-9a-f]{6}$/i.test(s.color)) throw new Error("color must look like #3b82f6.");
  for (const key of ["port", "ssh_local_port"] as const) {
    const port = s[key];
    if (port !== null && !(Number.isInteger(port) && port > 0 && port < 65536)) {
      throw new Error(`${key} must be a whole number from 1 to 65535.`);
    }
  }
  if (args.project_id && !(await getProjectById(args.project_id))) {
    throw new Error(`There is no project with id "${args.project_id}". See list_projects.`);
  }
  if (s.engine === "sqlite") {
    if (!s.sqlite_file_path) throw new Error("A SQLite connection needs sqlite_file_path.");
    if (args.password === "ask") throw new Error("SQLite connections have no password.");
    return;
  }
  if (s.credential_id) {
    if (args.password === "ask") {
      throw new Error(
        "This connection uses a linked credential. Pass credential_id null to give it its own password.",
      );
    }
    if (args.credential_id || args.credential_field) {
      if (!(await getCredentialById(s.credential_id))) {
        throw new Error(
          `There is no credential with id "${s.credential_id}". The credentials module lists them.`,
        );
      }
      const fields = (await getFieldsByCredential(s.credential_id)).map((f) => f.field_key);
      if (!fields.includes(s.credential_field ?? "")) {
        throw new Error(
          `This credential has no field "${s.credential_field}". Its fields: ${fields.join(", ") || "none"}.`,
        );
      }
    }
  }
  if (args.ssh_server_id) {
    const server = await getServerById(args.ssh_server_id);
    if (server?.protocol !== "ssh") {
      throw new Error(
        `ssh_server_id must be the id of a saved SSH server. The servers module lists them.`,
      );
    }
  }
  if (s.use_ssh_tunnel === 1 && s.use_ssl === 1 && s.ssl_mode === "verify-full") {
    throw new Error("SSL mode verify-full can't be used with an SSH tunnel. Use verify-ca.");
  }
}

/** Put the settings back, unless something else changed them since. */
async function undoSave(
  id: string,
  { before, settings, changed }: SavePlan,
  password: { before: string | null; after: string | null } | null,
) {
  const current = await getConnectionById(id);
  if (!current) throw new Error("This connection was deleted since.");
  if (changed.some((key) => current[key] !== settings[key])) {
    throw new Error("The connection was changed again since. Edit it instead.");
  }
  if (password && (await keychainPassword(id)) !== password.after) {
    throw new Error("The password was changed again since. Nothing was put back.");
  }
  if (!before) {
    if (useDbStore.getState().activePoolIds.has(id) || (await countSavedQueries(id)) > 0) {
      throw new Error("The connection is in use now. Delete it instead.");
    }
    const { passwordError } = await deleteConnection(id);
    if (passwordError !== null) {
      throw new Error(
        `The connection is deleted, but its password is still in the keychain: ${errorText(passwordError)}`,
      );
    }
    return;
  }
  if (changed.length > 0) {
    const old = Object.fromEntries(changed.map((key) => [key, before[key]]));
    await useDbStore.getState().updateConnection(id, old);
  }
  if (password?.before) {
    await invoke("save_db_password", { connectionId: id, password: password.before });
  } else if (password) {
    await forgetPassword(id);
  }
}

const nullable = (description: string, type = "string") => ({
  type,
  description: `${description} Null clears it.`,
});

const saveConnectionTool: ToolSpec = {
  name: "save_db_connection",
  description:
    "Add a database connection, or change the settings of one (with id). Only the settings you pass change. Never ask for a password in the chat: pass password: ask and the user types it in a separate field.",
  properties: {
    id: { type: "string", description: "Connection to change. Leave out to add one." },
    name: { type: "string" },
    engine: { type: "string", enum: ["mysql", "mariadb", "postgresql", "sqlite"] },
    project_id: nullable("Project it belongs to."),
    host: nullable("Default localhost."),
    port: { type: "integer", description: "Default 3306, or 5432 for PostgreSQL" },
    database_name: nullable("Database to open first."),
    username: nullable("Default root, or postgres for PostgreSQL."),
    password: {
      type: "string",
      enum: ["ask", "clear"],
      description:
        "ask lets the user type a password, which goes to the keychain. clear removes the saved one.",
    },
    credential_id: nullable("Take the password from this saved credential instead."),
    credential_field: {
      type: "string",
      description: "Field of the credential that holds the password. Default password.",
    },
    ssh_server_id: nullable("Saved SSH server to tunnel through."),
    ssh_local_port: { type: "integer", description: "Preferred local port of the tunnel" },
    ssl_mode: {
      type: "string",
      enum: ["off", "prefer", "require", "verify-ca", "verify-full"],
      description: "prefer and require do not check the certificate",
    },
    ssl_ca_path: nullable("CA certificate file."),
    ssl_cert_path: nullable("Client certificate file."),
    ssl_key_path: nullable("Client key file."),
    sqlite_file_path: { type: "string", description: "Existing SQLite file, as a full path" },
    color: { type: "string", description: "Such as #3b82f6" },
  },
  busy: "Saving the database connection",
  approval: async (args) => {
    const plan = await planSave(args);
    const { before, settings, changed } = plan;
    approvedPlans.set(args, planKey(plan));
    const moves = before && ADDRESS_FIELDS.some((key) => changed.includes(key));
    if (args.password === "clear" && !before) throw new Error("password clear needs an id.");
    // The next connect sends the password of the credential to this address
    const links = !before && settings.credential_id !== null;
    if (!moves && !links && !args.password) return null;

    const name = before?.name ?? settings.name;
    const description = [
      moves && `Before: ${await describeTarget(before)}`,
      `${moves ? "After: " : ""}${await describeTarget(settings)}`,
      moves && `Settings that change: ${changed.join(", ")}`,
      moves &&
        usesOwnPassword(settings) &&
        "The saved password is sent to this address when it connects.",
      args.password === "clear" && "The saved password is removed from the keychain.",
    ]
      .filter(Boolean)
      .join("\n");
    return {
      title: before ? `Change the connection "${name}"?` : `Add the connection "${name}"?`,
      description,
      confirmLabel: before ? "Save connection" : "Add connection",
      destructive: args.password === "clear",
      inputs:
        args.password === "ask"
          ? [{ key: "password", label: `Password for ${settings.name}`, secret: true }]
          : undefined,
    };
  },
  run: async (args, { inputs }) => {
    const plan = await planSave(args);
    const { before, settings, changed } = plan;
    if (approvedPlans.get(args) !== planKey(plan)) {
      throw new Error("The connection was changed while the user was asked. Nothing was saved. Try again.");
    }
    if (args.password === "ask" && !inputs.password) {
      throw new Error("The user did not type a password. Nothing was saved.");
    }
    if (before && changed.length === 0 && !args.password) {
      throw new Error("Nothing to change: the connection already has these settings.");
    }

    const oldPassword = before && args.password ? await keychainPassword(before.id) : null;
    const saved = await saveConnection(before?.id, settings, inputs.password ?? "");
    let { passwordError } = saved;
    if (args.password === "clear") {
      await forgetPassword(saved.id).catch((err) => {
        passwordError = err;
      });
    }
    if (passwordError !== null && before && changed.length === 0) {
      throw new Error(`The password was not changed: ${errorText(passwordError)}`);
    }
    const conn = await connectionOf(saved.id);
    const wrote = passwordError === null && args.password;
    // A new connection takes its password along when it is undone
    const password =
      wrote || !before ? { before: oldPassword, after: (wrote && inputs.password) || null } : null;
    return {
      data: {
        id: conn.id,
        name: conn.name,
        address: await describeAddress(conn),
        password: await passwordState(conn),
        ...(passwordError !== null && {
          warning: `The settings are saved, but the password was not changed: ${errorText(passwordError)}`,
        }),
        ...(stateOf(conn.id) === "connected" && {
          note: "It is still open with the old settings. Disconnect and connect again to use the new ones.",
        }),
      },
      change: {
        summary: before
          ? `Changed the connection "${conn.name}"`
          : `Added the connection "${conn.name}"`,
        item: connectionItem(conn),
        undo: () => undoSave(conn.id, plan, password),
      },
    };
  },
};

// ── Opening and closing ─────────────────────────────────────────────

const setConnectionState: ToolSpec = {
  name: "set_db_connection_state",
  description:
    "Connect, disconnect, or test a database connection. The other tools connect by themselves, so connect only when the user asks for it or a password was refused. Disconnecting also closes the tables the user has open.",
  properties: {
    connection_id: CONNECTION_ID,
    action: { type: "string", enum: ["connect", "disconnect", "test"] },
    ask_password: {
      type: "boolean",
      description: "Let the user type the password, when the saved one is refused",
    },
  },
  required: ["connection_id", "action"],
  busy: "Connecting to the database",
  approval: async (args) => {
    const { action, ask_password } = args;
    const conn = await askingConnection(args, action !== "connect");
    const { activePoolIds, tabs, dirtyTabIds } = useDbStore.getState();
    if (action === "test") return readApproval(conn, !!ask_password);
    if (action === "connect") {
      return activePoolIds.has(conn.id) ? null : readApproval(conn, !!ask_password);
    }
    const dirty = tabs.filter((t) => t.connectionId === conn.id && dirtyTabIds.has(t.id));
    if (dirty.length === 0) return null;
    return {
      title: `Disconnect from "${conn.name}"?`,
      description: `Changes that are not applied yet are lost and running queries are stopped: ${dirty.map((t) => t.title).join(", ")}.`,
      confirmLabel: "Disconnect",
      destructive: true,
    };
  },
  run: async (args, ctx) => {
    const { action, ask_password } = args;
    const conn = await approvedConnection(args);
    const typed = ask_password && usesOwnPassword(conn) ? (ctx.inputs.password ?? "") : undefined;
    if (action === "test") {
      const password = typed ?? ctx.inputs.password ?? null;
      return { data: await abortable(ctx.signal, testConnection(conn.id, conn, password)) };
    }
    const wasOpen = useDbStore.getState().activePoolIds.has(conn.id);
    if (action === "connect") {
      if (!wasOpen) {
        await connect(conn, typed === undefined ? ctx : { ...ctx, inputs: { password: typed } });
      }
      return { data: { state: "connected", ...(wasOpen && { note: "It already was." }) } };
    }
    if (wasOpen) await closeConnection(conn.id);
    return { data: { state: "not connected", ...(!wasOpen && { note: "It already was." }) } };
  },
};

const deleteConnectionTool: ToolSpec = {
  name: "delete_db_connection",
  description:
    "Delete a saved connection and its password from Badami. The database itself is not touched. Its saved queries are kept.",
  properties: { connection_id: CONNECTION_ID },
  required: ["connection_id"],
  busy: "Deleting the database connection",
  approval: async ({ connection_id }) => {
    const conn = await connectionOf(connection_id);
    return {
      title: `Delete connection "${conn.name}"?`,
      description: await describeDeletion(conn),
      confirmLabel: "Delete connection",
      destructive: true,
    };
  },
  run: async ({ connection_id }) => {
    const conn = await connectionOf(connection_id);
    const { passwordError } = await deleteConnection(conn.id);
    return {
      data: {
        deleted: conn.name,
        ...(passwordError !== null && {
          warning: `Its password is still in the keychain: ${errorText(passwordError)}`,
        }),
      },
      change: { summary: `Deleted the connection "${conn.name}"` },
    };
  },
};

export const connectionTools = [
  listConnections,
  saveConnectionTool,
  setConnectionState,
  deleteConnectionTool,
];

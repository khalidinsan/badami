import { invoke } from "@tauri-apps/api/core";
import * as projectQueries from "@/db/queries/projects";
import * as commandQueries from "@/db/queries/savedCommands";
import * as serverQueries from "@/db/queries/servers";
import { closeAiConnections, withShell } from "@/lib/aiServerSessions";
import { MASK, maskText, unmaskText } from "@/lib/apiSecrets";
import { emitDataChanged } from "@/lib/dataEvents";
import { errorText } from "@/lib/errors";
import { clip, resolvePath, untilStopped } from "@/lib/ideAgentTools";
import { runRemoteCommand, shellQuote } from "@/lib/remoteFiles";
import { testServerLogin } from "@/lib/serverConnect";
import { classifyConnectionError } from "@/lib/serverErrors";
import {
  findProblems,
  initialSettings,
  protocolChange,
  storeServerSecret,
  toServerRow,
  type ServerSettings,
} from "@/lib/serverSettings";
import { isVaultLocked, readCredential } from "@/lib/vaultItems";
import { useAppTabStore } from "@/stores/appTabStore";
import { SERVERS_PAGE, useServerSessionStore } from "@/stores/serverSessionStore";
import { useServerStore } from "@/stores/serverStore";
import type { FileBookmarkRow, SavedCommandRow, ServerCredentialRow } from "@/types/db";
import { serverFileTools } from "./serverFiles";
import {
  SERVER_ID,
  diffText,
  findServer,
  findSshServer,
  fitText,
  page,
  pageProperties,
  preparedTool,
  readApproval,
  serverAddress,
  serverItem,
} from "./serverShared";
import type { ApprovalInput, ToolArgs, ToolModule, ToolSpec } from "./types";

const ENVIRONMENTS = ["production", "staging", "development", "other"];
const AUTH_TYPES = ["password", "pem_file", "pem_saved", "pem_passphrase", "credential"];

/** Replace values, unless they are no longer the `expected` ones. */
async function replaceValues<T extends object>(
  name: string,
  current: T | undefined,
  expected: Partial<T>,
  replace: () => Promise<unknown>,
) {
  if (!current) throw new Error(`${name} no longer exists.`);
  for (const key of Object.keys(expected) as (keyof T)[]) {
    if (current[key] !== expected[key]) throw new Error(`${name} was changed since, so it was kept.`);
  }
  await replace();
}

/** The columns that differ, with their new and their old values. */
function difference<T extends object>(before: T, after: T) {
  const keys = (Object.keys(after) as (keyof T)[]).filter((key) => before[key] !== after[key]);
  const pick = (from: T) => Object.fromEntries(keys.map((key) => [key, from[key]])) as Partial<T>;
  return keys.length > 0 ? { changed: pick(after), old: pick(before) } : null;
}

const unknownProject = (id: string) =>
  new Error(`There is no project with id ${id}. Use list_projects to get valid ids.`);

// ── Reading ──────────────────────────────────────────────────────────

const describeServer = (server: ServerCredentialRow) => ({
  id: server.id,
  name: server.name,
  host: server.host,
  port: server.port,
  username: server.username,
  protocol: server.protocol,
  environment: server.environment,
  project_id: server.project_id,
  last_connected_at: server.last_connected_at,
});

/** The secret itself stays here. */
const hasSecret = (command: string, serverId: string) =>
  invoke<string>(command, { serverId }).then(Boolean, () => false);

/** The name of a linked credential, which is only known while the vault is open. */
async function credentialName(id: string): Promise<string> {
  try {
    return (await readCredential(id))?.credential.name ?? "(deleted)";
  } catch (err) {
    if (isVaultLocked(err)) return "(in the locked vault)";
    throw err;
  }
}

/** How the server logs in, without any secret. */
async function describeAuth(server: ServerCredentialRow) {
  const type = server.auth_type;
  switch (type) {
    case "password":
      return { type, password_saved: await hasSecret("get_server_password", server.id) };
    case "credential": {
      // Without its name: results are saved in the chat, unencrypted
      return { type, credential_id: server.credential_id };
    }
    case "pem_saved": {
      const key = server.pem_key_id
        ? await serverQueries.getPemKeyById(server.pem_key_id)
        : undefined;
      return { type, pem_key: key?.alias ?? null };
    }
    case "pem_passphrase":
      return {
        type,
        pem_file_path: server.pem_file_path,
        passphrase_saved: await hasSecret("get_server_passphrase", server.id),
      };
    default:
      return { type, pem_file_path: server.pem_file_path };
  }
}

const listServers: ToolSpec = {
  name: "list_servers",
  description: "List the servers saved in Badami.",
  properties: {
    project_id: { type: "string", description: "Only this project. null: only servers without one" },
    environment: { type: "string", enum: ENVIRONMENTS },
    text: { type: "string", description: "Part of the name, host, or username" },
    ...pageProperties(50, 100),
  },
  busy: "Looking up servers",
  run: async (args) => {
    const text = args.text?.trim().toLowerCase();
    const [all, projects] = await Promise.all([
      serverQueries.getAllServers(),
      projectQueries.getProjects(),
    ]);
    if (args.project_id && !projects.some((p) => p.id === args.project_id)) {
      throw unknownProject(args.project_id);
    }
    const matching = all.filter(
      (s) =>
        (args.project_id === undefined || s.project_id === args.project_id) &&
        (!args.environment || s.environment === args.environment) &&
        (!text || [s.name, s.host, s.username].some((v) => v.toLowerCase().includes(text))),
    );
    const names = new Map(projects.map((p) => [p.id, p.name]));
    const { items, ...rest } = page(matching, args, 50, 100);
    const servers = items.map((server) => ({
      ...describeServer(server),
      project: server.project_id && names.get(server.project_id),
    }));
    return { data: { ...rest, servers } };
  },
};

const getServer: ToolSpec = {
  name: "get_server",
  description:
    "One server: settings, how it logs in, notes, saved commands (its own and the ones for all servers), folder bookmarks, and its 10 latest file transfers. What looks like a secret in notes and commands is hidden as (set): keep it when you save the text again.",
  properties: {
    server_id: SERVER_ID,
    notes_offset: { type: "integer", description: "Skip this many characters of long notes" },
  },
  required: ["server_id"],
  busy: "Looking up a server",
  run: async (args) => {
    const server = await findServer(args.server_id);
    const [auth, commands, bookmarks, transfers] = await Promise.all([
      describeAuth(server),
      commandQueries.getSavedCommands(server.id, server.project_id),
      serverQueries.getBookmarksByServer(server.id),
      serverQueries.getTransferHistory(server.id, 10),
    ]);
    const offset = Math.max(0, Math.trunc(args.notes_offset ?? 0));
    const rest = maskText(server.notes_content ?? "", []).slice(offset);
    const notes = fitText(rest);
    return {
      data: {
        ...describeServer(server),
        color: server.color,
        initial_directory: server.initial_directory,
        auth,
        commands: commands.map(({ id, name, command, description, server_id }) => ({
          id,
          name,
          command: maskText(command, []),
          description: description && maskText(description, []),
          all_servers: server_id === null,
        })),
        bookmarks: bookmarks.map(({ id, name, remote_path }) => ({ id, name, path: remote_path })),
        latest_transfers: transfers.map((t) => ({
          direction: t.direction,
          local_path: t.local_path,
          remote_path: t.remote_path,
          status: t.status,
          error: t.error_message,
          at: t.transferred_at,
        })),
        notes: notes || null,
        ...(notes.length < rest.length && { next_notes_offset: offset + notes.length }),
      },
    };
  },
};

// ── Settings ─────────────────────────────────────────────────────────

async function checkReferences(args: ToolArgs, authType: string) {
  const uses = {
    pem_key: ["pem_saved"],
    pem_file_path: ["pem_file", "pem_passphrase"],
    credential_id: ["credential"],
  };
  for (const [key, types] of Object.entries(uses)) {
    if (args[key] != null && !types.includes(authType)) {
      throw new Error(`${key} is only used with auth_type ${types.join(" or ")}.`);
    }
  }
  if (args.project_id && !(await projectQueries.getProjectById(args.project_id))) {
    throw unknownProject(args.project_id);
  }
  if (args.credential_id) {
    const item = await readCredential(args.credential_id);
    if (item?.credential.type !== "server_access") {
      throw new Error(
        `${args.credential_id} is not the id of a credential of type server_access. Use list_credentials to get valid ids.`,
      );
    }
  }
}

async function findPemKey(key: string): Promise<string> {
  const keys = await serverQueries.getPemKeys();
  const found = keys.find((k) => k.id === key || k.alias === key);
  if (found) return found.id;
  throw new Error(
    keys.length > 0
      ? `There is no saved PEM key "${key}". Saved keys: ${keys.map((k) => k.alias).join(", ")}`
      : "There are no saved PEM keys. The user can import one in Settings.",
  );
}

/** The server's settings with the arguments applied. */
async function applySettings(
  server: ServerCredentialRow | null,
  args: ToolArgs,
): Promise<ServerSettings> {
  let settings = initialSettings(server, args.project_id ?? null);
  if (args.protocol && args.protocol !== settings.protocol) {
    settings = { ...settings, ...protocolChange(settings, args.protocol) };
  }
  settings = {
    ...settings,
    name: args.name ?? settings.name,
    projectId: args.project_id === undefined ? settings.projectId : args.project_id,
    environment: args.environment ?? settings.environment,
    color: args.color ?? settings.color,
    host: args.host ?? settings.host,
    port: args.port ?? settings.port,
    username: args.username ?? settings.username,
    authType: args.auth_type ?? settings.authType,
    pemKeyId: args.pem_key != null ? await findPemKey(args.pem_key) : settings.pemKeyId,
    pemFilePath: args.pem_file_path ?? settings.pemFilePath,
    credentialId: args.credential_id ?? settings.credentialId,
    initialDirectory: args.initial_directory ?? settings.initialDirectory,
  };
  await checkReferences(args, settings.authType);
  if (settings.protocol !== "ssh" && settings.authType !== "password") {
    throw new Error("FTP and FTPS only support auth_type password.");
  }
  if (!/^#[0-9a-f]{6}$/i.test(settings.color)) throw new Error("color must look like #3b82f6.");
  const problems = findProblems(settings);
  // The assistant sees no field beside the text
  const problem = problems.port ? "Enter a port from 1 to 65535" : Object.values(problems)[0];
  if (problem) throw new Error(`${problem}.`);
  return settings;
}

/** What to ask the user to type, if anything. */
function secretInput(
  server: ServerCredentialRow | null,
  { authType, protocol }: ServerSettings,
  enterSecret: boolean,
): ApprovalInput | null {
  if (authType !== "password" && authType !== "pem_passphrase") {
    if (enterSecret) throw new Error(`auth_type ${authType} has no password or passphrase to enter.`);
    return null;
  }
  if (server && !enterSecret && server.auth_type === authType) return null;
  const optional = !(server && enterSecret);
  return authType === "password"
    ? { key: "password", label: protocol === "ssh" ? "Password" : "FTP password", secret: true, optional }
    : { key: "passphrase", label: "Passphrase of the key", secret: true, optional };
}

const saveServer = preparedTool({
  name: "save_server",
  description:
    "Add a server, or with server_id change one. Only what you pass changes. Never pass or ask for a password in the chat: the user types it in a separate field that Badami shows.",
  properties: {
    server_id: { type: "string", description: "Leave out to add a server" },
    name: { type: "string" },
    project_id: { type: "string", description: "null: no project" },
    environment: { type: "string", enum: ENVIRONMENTS, description: "Default development" },
    color: { type: "string", description: "Hex color" },
    protocol: { type: "string", enum: ["ssh", "ftp", "ftps"], description: "Default ssh. ssh includes SFTP" },
    host: { type: "string" },
    port: { type: "integer", description: "Default 22, or 21 for FTP and FTPS" },
    username: { type: "string" },
    auth_type: {
      type: "string",
      enum: AUTH_TYPES,
      description: "Default password. The other types are for ssh only",
    },
    enter_secret: {
      type: "boolean",
      description:
        "Let the user type a new password or passphrase for an existing server. New servers ask on their own.",
    },
    pem_key: { type: "string", description: "Alias of a PEM key saved in Badami, for pem_saved" },
    pem_file_path: {
      type: "string",
      description: "Absolute path of a key file on the user's computer, for pem_file and pem_passphrase",
    },
    credential_id: {
      type: "string",
      description: "Credential of type server_access, for auth_type credential",
    },
    initial_directory: { type: "string", description: "Folder to start in. Default /" },
    notes: { type: "string", description: "Replaces the notes. null: no notes" },
  },
  busy: "Saving a server",
  prepare: async (args) => {
    const server = args.server_id ? await findServer(args.server_id) : null;
    const settings = await applySettings(server, args);
    const row = (values: ServerSettings, notes: string | null) => ({
      ...toServerRow(values),
      notes_content: notes,
    });
    const savedNotes = server?.notes_content ?? null;
    const after = row(
      settings,
      typeof args.notes === "string" ? restoreHidden(args.notes, savedNotes) : args.notes === null ? null : savedNotes,
    );
    const change = server && difference(row(initialSettings(server, null), server.notes_content), after);
    const input = secretInput(server, settings, args.enter_secret === true);
    if (server && !change && !input) throw new Error("This changes nothing.");
    const linkedId = server ? change?.changed.credential_id : after.credential_id;
    const linked = linkedId ? { name: await credentialName(linkedId) } : undefined;
    return { server, settings, after, change, input, linked };
  },
  approval: ({ server, after, change, input, linked }) => {
    const target = `${after.username}@${after.host}:${after.port} (${after.protocol.toUpperCase()})`;
    if (!server) {
      if (!input && !linked) return null;
      return {
        title: `Add the server "${after.name}"?`,
        description: [
          target,
          linked && `The password of the credential "${linked.name}" is sent there to log in.`,
          input && `The ${input.key} is saved in your keychain. The assistant doesn't see it.`,
        ]
          .filter(Boolean)
          .join("\n"),
        confirmLabel: "Add server",
        inputs: input ? [input] : undefined,
      };
    }
    const moved = (["host", "port", "protocol"] as const).some((key) => change?.changed[key] !== undefined);
    // Both send a saved password somewhere new
    if (!input && !moved && !linked) return null;
    return {
      title: `Change the server "${server.name}"${after.name === server.name ? "" : ` to "${after.name}"`}?`,
      description: [
        moved && `From now on its saved login is used for ${target} instead of ${serverAddress(server)}.`,
        linked && `From now on the password of the credential "${linked.name}" is sent to ${target}.`,
        input &&
          `What you type replaces the saved ${input.key} in your keychain, which can't be undone. The assistant doesn't see it.${input.optional ? " Leave it empty to keep the saved one." : ""}`,
      ]
        .filter(Boolean)
        .join("\n"),
      confirmLabel: "Save server",
      destructive: input !== null && !input.optional,
      inputs: input ? [input] : undefined,
    };
  },
  run: async ({ server, settings, after, change }, _args, { inputs }) => {
    const store = useServerStore.getState();
    let saved: ServerCredentialRow;
    if (!server) saved = await store.createServer(after);
    else {
      if (change) await store.updateServer(server.id, change.changed);
      saved = await findServer(server.id);
    }

    const password = inputs.password ?? "";
    const passphrase = inputs.passphrase ?? "";
    let problem: string | null = null;
    try {
      await storeServerSecret(saved.id, { authType: settings.authType, password, passphrase });
      // The next connection has to use the new secret
      if (server && (password || passphrase)) closeAiConnections(server.id);
    } catch (err) {
      if (server && !change) throw err;
      problem = `The server was saved, but the password or passphrase wasn't: ${errorText(err)}`;
    }

    const { id, name } = saved;
    const undoCreate = async () => {
      const usage = await serverQueries.getServerUsage(id);
      if (usage.bookmarks + usage.commands + usage.transfers + usage.tunnels.length > 0) {
        throw new Error(`${name} has been used since, so it was kept.`);
      }
      await replaceValues(name, await serverQueries.getServerById(id), after, async () => {
        await useServerStore.getState().removeServer(id);
        closeAiConnections(id);
      });
    };
    const undoUpdate =
      change &&
      (async () =>
        replaceValues(name, await serverQueries.getServerById(id), change.changed, () =>
          useServerStore.getState().updateServer(id, change.old),
        ));
    // A replaced secret is gone
    const undo = !server ? undoCreate : password || passphrase ? undefined : (undoUpdate ?? undefined);
    return {
      data: { ...describeServer(saved), auth: await describeAuth(saved), ...(problem && { problem }) },
      change: {
        summary: server ? `Updated server "${name}"` : `Added server "${name}"`,
        item: serverItem(saved),
        undo,
      },
    };
  },
});

const countOf = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

const deleteServer = preparedTool({
  name: "delete_server",
  description: "Delete a server from Badami. Nothing on the server itself changes. The user approves it.",
  properties: { server_id: SERVER_ID },
  required: ["server_id"],
  busy: "Deleting a server",
  prepare: async (args) => {
    const server = await findServer(args.server_id);
    return { server, usage: await serverQueries.getServerUsage(server.id) };
  },
  approval: ({ server, usage }) => {
    const { bookmarks, commands, transfers, tunnels } = usage;
    const sessions = useServerSessionStore.getState().tabs.filter((t) => t.server.id === server.id).length;
    return {
      title: `Delete the server "${server.name}"?`,
      description: [
        `This also deletes its saved password or passphrase, ${countOf(commands, "saved command")}, ${countOf(bookmarks, "bookmark")}, and ${countOf(transfers, "transfer history entry", "transfer history entries")}. This can't be undone.`,
        tunnels.length > 0 && `These database connections use it as an SSH tunnel and will stop working: ${tunnels.join(", ")}.`,
        sessions > 0 && `${countOf(sessions, "open session")} to it can't reconnect afterwards.`,
        "Nothing on the server itself is changed.",
      ]
        .filter(Boolean)
        .join("\n"),
      confirmLabel: "Delete server",
      destructive: true,
    };
  },
  run: async ({ server }) => {
    await findServer(server.id);
    await useServerStore.getState().removeServer(server.id);
    closeAiConnections(server.id);
    return { data: { deleted: server.id }, change: { summary: `Deleted server "${server.name}"` } };
  },
});

// ── Saved commands and bookmarks ─────────────────────────────────────

const SHORTCUT_TYPE = { type: "string", enum: ["command", "bookmark"] };

async function findShortcut(type: string, id: string): Promise<SavedCommandRow | FileBookmarkRow> {
  const row =
    type === "command"
      ? await commandQueries.getSavedCommandById(id)
      : await serverQueries.getBookmarkById(id);
  if (!row) throw new Error(`There is no ${type} with id ${id}. Use get_server to get valid ids.`);
  return row;
}

const shortcutNoun = (type: string) => (type === "command" ? "saved command" : "bookmark");

function removeShortcut(type: string, id: string) {
  return type === "command" ? commandQueries.deleteSavedCommand(id) : serverQueries.deleteBookmark(id);
}

const HIDDEN_LOST = `${MASK} stands for a hidden value, and it isn't clear which one. Leave that text as it is, or let the user change it in Badami.`;

/** Put back what the model only saw as hidden. */
function restoreHidden(text: string, saved: string | null | undefined): string {
  if (!text.includes(MASK)) return text;
  try {
    return unmaskText(text, saved ?? "", []);
  } catch {
    throw new Error(HIDDEN_LOST);
  }
}

const saveShortcut = preparedTool({
  name: "save_server_shortcut",
  description:
    "Add a saved command or a folder bookmark of a server, or with id change one. The user approves a new text for a saved command. This only saves it: use run_server_command to run a command.",
  properties: {
    type: SHORTCUT_TYPE,
    id: { type: "string", description: "Leave out to add one" },
    server_id: { type: "string", description: "Needed to add one, except with all_servers" },
    all_servers: { type: "boolean", description: "Add the command for all servers" },
    name: { type: "string" },
    command: { type: "string", description: "For type command" },
    description: { type: "string", description: "For type command. null: none" },
    path: { type: "string", description: "Absolute path of the folder, for type bookmark" },
  },
  required: ["type"],
  busy: "Saving a shortcut",
  prepare: async (args) => {
    const { type } = args;
    const isCommand = type === "command";
    for (const key of isCommand ? ["path"] : ["command", "description", "all_servers"]) {
      if (args[key] != null) throw new Error(`${key} can't be used with type ${type}.`);
    }
    for (const key of ["name", "command", "path"]) {
      if (typeof args[key] === "string" && !args[key].trim()) throw new Error(`${key} is empty.`);
    }
    if (args.path && !args.path.startsWith("/")) throw new Error("path must be absolute.");
    if (args.id && (args.server_id || args.all_servers)) {
      throw new Error("A saved shortcut can't move to another server. Add a new one instead.");
    }

    const row = args.id ? await findShortcut(type, args.id) : null;
    const saved = row && "command" in row ? row : null;
    const values = {
      ...(args.name != null && { name: args.name.trim() as string }),
      ...(args.command != null && { command: restoreHidden(args.command.trim(), saved?.command) }),
      ...(args.description !== undefined && {
        description: restoreHidden(args.description?.trim() ?? "", saved?.description) || null,
      }),
      ...(args.path != null && { remote_path: resolvePath("/", args.path) }),
    };
    if (row) {
      const before = Object.fromEntries(
        Object.keys(values).map((key) => [key, row[key as keyof typeof row]]),
      ) as typeof values;
      const change = difference(before, values);
      if (!change) throw new Error("This changes nothing.");
      return { values, existing: { row, change }, server: null };
    }

    const missing = ["name", isCommand ? "command" : "path"].filter((key) => args[key] == null);
    if (missing.length > 0) throw new Error(`Missing: ${missing.join(", ")}`);
    if (!args.server_id === !args.all_servers) {
      throw new Error("Pass either server_id or all_servers.");
    }
    return {
      values,
      existing: null,
      server: args.server_id ? await findServer(args.server_id) : null,
    };
  },
  approval: ({ existing }) => {
    if (existing?.change.changed.command === undefined) return null;
    const { row, change } = existing;
    return {
      title: `Change the saved command "${row.name}"?`,
      description: `The next time you run it, the new text runs.${row.server_id === null ? " It is available on all servers." : ""}`,
      code: diffText(change.old.command ?? "", change.changed.command ?? ""),
      confirmLabel: "Change command",
      destructive: true,
    };
  },
  run: async ({ values, existing, server }, { type }) => {
    const isCommand = type === "command";
    if (existing) {
      const { row, change } = existing;
      const update = async (data: Partial<typeof values>) => {
        if (isCommand) await commandQueries.updateSavedCommand(row.id, data);
        else await serverQueries.updateBookmark(row.id, data);
        emitDataChanged("servers", row.server_id ?? undefined);
      };
      const current = async () => (await findShortcut(type, row.id)) as typeof values;
      await replaceValues(row.name, await current(), change.old, () => update(change.changed));
      const name = values.name ?? row.name;
      return {
        data: { id: row.id, name, changed: Object.keys(change.changed) },
        change: {
          summary: `Updated ${shortcutNoun(type)} "${name}"`,
          undo: async () =>
            replaceValues(name, await current(), change.changed, () => update(change.old)),
        },
      };
    }

    const name = values.name!;
    const row = isCommand
      ? await commandQueries.createSavedCommand({
          server_id: server?.id ?? null,
          project_id: server?.project_id ?? null,
          name,
          command: values.command!,
          description: values.description,
        })
      : await serverQueries.createBookmark({
          server_id: server!.id,
          name,
          remote_path: values.remote_path!,
        });
    emitDataChanged("servers", server?.id);
    return {
      data: { id: row.id, name },
      change: {
        summary: `Added ${shortcutNoun(type)} "${name}"${server ? ` to ${server.name}` : ""}`,
        item: server ? serverItem(server) : undefined,
        undo: async () =>
          replaceValues(name, (await findShortcut(type, row.id)) as typeof values, values, async () => {
            await removeShortcut(type, row.id);
            emitDataChanged("servers", server?.id);
          }),
      },
    };
  },
});

const deleteShortcut = preparedTool({
  name: "delete_server_shortcut",
  description: "Delete a saved command or a folder bookmark. The user approves it.",
  properties: { type: SHORTCUT_TYPE, id: { type: "string", description: "Id from get_server" } },
  required: ["type", "id"],
  busy: "Deleting a shortcut",
  prepare: (args) => findShortcut(args.type, args.id),
  approval: (row, { type }) => ({
    title: `Delete the ${shortcutNoun(type)} "${row.name}"?`,
    description:
      type === "command" && row.server_id === null
        ? "It is available on all servers. This can't be undone."
        : "This can't be undone.",
    code: "command" in row ? row.command : row.remote_path,
    confirmLabel: `Delete ${type}`,
    destructive: true,
  }),
  run: async ({ name }, { type, id }) => {
    const { server_id } = await findShortcut(type, id);
    await removeShortcut(type, id);
    emitDataChanged("servers", server_id ?? undefined);
    return { data: { deleted: id }, change: { summary: `Deleted ${shortcutNoun(type)} "${name}"` } };
  },
});

// ── Using a server ───────────────────────────────────────────────────

const testServer = preparedTool({
  name: "test_server_connection",
  description: "Check that Badami can log in to a server.",
  properties: { server_id: SERVER_ID },
  required: ["server_id"],
  busy: "Testing the connection",
  prepare: (args) => findServer(args.server_id),
  approval: (server) => readApproval(server, `Connect to ${server.name}?`),
  run: async (server, _args, { signal }) => {
    try {
      await untilStopped(testServerLogin(server), signal);
    } catch (err) {
      signal.throwIfAborted();
      const { title, detail } = classifyConnectionError(err);
      throw new Error(`${title}. ${detail}`);
    }
    return { data: { connected: true } };
  },
});

const VIEWS = { terminal: "terminal", files: "files", editor: "ide" } as const;

const openServer = preparedTool({
  name: "open_server",
  description:
    "Show the user a server's terminal, file manager, or code editor in Badami. Only when they ask to see it: you can't read or type in it.",
  properties: {
    server_id: SERVER_ID,
    view: {
      type: "string",
      enum: Object.keys(VIEWS),
      description: "terminal and editor need an SSH server",
    },
  },
  required: ["server_id", "view"],
  busy: "Opening a server",
  prepare: (args) =>
    args.view === "files"
      ? findServer(args.server_id)
      : findSshServer(args.server_id, `show a ${args.view}`, "Use the files view."),
  approval: (server, { view }) => readApproval(server, `Open the ${view} of ${server.name}?`),
  run: async (server, { view }) => {
    useServerSessionStore.getState().openSession(server, VIEWS[view as keyof typeof VIEWS], SERVERS_PAGE);
    useAppTabStore.getState().openPath("/servers");
    return { data: { opened: view } };
  },
});

const runCommand = preparedTool({
  name: "run_server_command",
  description:
    "Run a shell command on an SSH server and wait for it to end. The user approves every command. It runs without a terminal, so it can't ask for input: use flags such as -y, and `sudo -n`. Start anything that keeps running in the background with nohup. For long output, filter it on the server.",
  properties: {
    server_id: SERVER_ID,
    command: { type: "string" },
    directory: { type: "string", description: "Folder to run it in. Default: where the login starts" },
  },
  required: ["server_id", "command"],
  busy: "Running a command on the server",
  prepare: async (args) => {
    const server = await findSshServer(args.server_id, "run commands");
    if (!args.command.trim()) throw new Error("command is empty.");
    if (args.directory?.startsWith("~")) {
      throw new Error("~ doesn't work in directory. Use an absolute path.");
    }
    const folder = args.directory && resolvePath(server.initial_directory || "/", args.directory);
    return {
      server,
      command: folder ? `cd ${shellQuote(folder)} || exit 1\n${args.command}` : (args.command as string),
    };
  },
  approval: ({ server, command }) => ({
    title: `Run this command on ${server.name}?`,
    description: `${serverAddress(server)}, ${server.environment}\nThe output is sent to your AI provider.`,
    code: command,
    confirmLabel: "Run command",
    destructive: true,
  }),
  run: async ({ server, command }, args, { signal }) => {
    const result = await withShell(server, { signal, once: true }, (sessionId) =>
      runRemoteCommand(sessionId, command),
    );
    const short = args.command.trim().split("\n")[0];
    const label = short.length > 80 || short !== args.command.trim() ? `${short.slice(0, 80)}…` : short;
    const failed = result.exit_code !== 0 ? ` (exit code ${result.exit_code})` : "";
    return {
      data: {
        exit_code: result.exit_code,
        ...(result.truncated && { note: "The output was too long, so its end is missing." }),
        stderr: clip(result.stderr.trimEnd(), 6_000),
        stdout: clip(result.stdout.trimEnd(), 16_000),
      },
      change: { summary: `Ran \`${label}\` on ${server.name}${failed}`, item: serverItem(server) },
    };
  },
});

export const serversTools: ToolModule = {
  name: "servers",
  description:
    "SSH, SFTP, and FTP servers. Load it to add, change, test, or open a server, run commands on one (logs, services, deployments), work with its files, upload or download, or manage saved commands and bookmarks",
  tools: [
    listServers,
    getServer,
    saveServer,
    deleteServer,
    testServer,
    openServer,
    runCommand,
    saveShortcut,
    deleteShortcut,
    ...serverFileTools,
  ],
};

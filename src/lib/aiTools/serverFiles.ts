import { invoke } from "@tauri-apps/api/core";
import { homeDir } from "@tauri-apps/api/path";
import { v4 as uuidv4 } from "uuid";
import { connectionSettings, hasFilesConnection, withFiles, withShell } from "@/lib/aiServerSessions";
import { resolvePath } from "@/lib/ideAgentTools";
import {
  createRemoteFile,
  deleteRemoteFolder,
  isFileConflict,
  readRemoteFile,
  runRemoteCommand,
  shellQuote,
  writeRemoteFile,
} from "@/lib/remoteFiles";
import { filesProtocol } from "@/lib/serverConnect";
import { transferFile } from "@/lib/serverTransfers";
import type { ServerCredentialRow } from "@/types/db";
import type { FileEntry } from "@/types/server";
import {
  SERVER_ID,
  diffText,
  findServer,
  findSshServer,
  fitText,
  isSecretFile,
  page,
  pageProperties,
  preparedTool,
  readApproval,
  secretApproval,
  serverAddress,
  serverItem,
} from "./serverShared";
import type { ToolSpec } from "./types";

const MAX_MATCHES = 50;

const PATH_HELP = "Absolute, or relative to the server's initial directory";

function remotePath(server: ServerCredentialRow, path: string | undefined): string {
  if (path?.startsWith("~")) {
    throw new Error("~ doesn't work here. Use an absolute path, such as /home/user/file.");
  }
  return resolvePath(server.initial_directory || "/", path ?? "");
}

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const localName = (path: string) => path.slice(path.search(/[^\\/]*$/));
const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";

const listFolder = (server: ServerCredentialRow, path: string, signal: AbortSignal) =>
  withFiles(server, { signal }, (sessionId) =>
    invoke<FileEntry[]>(`${filesProtocol(server)}_list_dir`, { sessionId, path }),
  );

const isFtp = (server: ServerCredentialRow) => filesProtocol(server) === "ftp";

/** FTP listings leave out hidden files and garble some names, and FTP replaces files silently. */
const FTP_REPLACES =
  "FTP can't tell for sure whether something with this name is already there. If it is, it may be replaced.";

/** Undo runs on its own, after the reply has ended. */
const noStop = () => new AbortController().signal;

// ── What the model has read ──────────────────────────────────────────

interface SeenFile {
  content: string;
  mtime: number;
}

const MAX_SEEN = 20;
/** Files as they were last read or written, newest last. Edits are made to these. */
const seen = new Map<string, SeenFile>();

const seenKey = (server: ServerCredentialRow, path: string) =>
  `${connectionSettings(server)}${path}`;

function remember(server: ServerCredentialRow, path: string, file: SeenFile) {
  const key = seenKey(server, path);
  seen.delete(key);
  seen.set(key, file);
  if (seen.size > MAX_SEEN) seen.delete(seen.keys().next().value!);
}

/** Replace a file, unless it is no longer the version the change was made for. */
async function writeVersion(
  server: ServerCredentialRow,
  path: string,
  content: string,
  expected: SeenFile,
  signal: AbortSignal,
) {
  try {
    const { mtime } = await withFiles(server, { signal, once: true }, async (sessionId) => {
      // Servers report whole seconds, so a quick second change has the same time
      const current = await readRemoteFile(sessionId, path);
      if (current.content !== expected.content) throw "FILE_CHANGED: The content is different.";
      signal.throwIfAborted();
      return writeRemoteFile(sessionId, path, content, expected.mtime);
    });
    remember(server, path, { content, mtime });
    return mtime;
  } catch (err) {
    if (!isFileConflict(err)) throw err;
    seen.delete(seenKey(server, path));
    throw new Error(
      `${path} was changed or deleted on the server in the meantime, so nothing was written. Read it again first.`,
    );
  }
}

function countMatches(text: string, part: string): number {
  let count = 0;
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + part.length)) count++;
  return count;
}

/** Absolute path of a file on this computer. */
async function localPath(path: string): Promise<string> {
  if (/^~[\\/]/.test(path)) return `${(await homeDir()).replace(/[\\/]$/, "")}${path.slice(1)}`;
  if (!/^(\/|\\\\|[A-Za-z]:[\\/])/.test(path)) {
    throw new Error("local_path must be an absolute path on the user's computer, or start with ~/");
  }
  return path;
}

export const serverFileTools: ToolSpec[] = [
  preparedTool({
    name: "list_remote_files",
    description: "List a folder on a server.",
    properties: {
      server_id: SERVER_ID,
      path: { type: "string", description: `${PATH_HELP}, which is the default` },
      ...pageProperties(100, 200),
    },
    required: ["server_id"],
    busy: "Listing files",
    prepare: async (args) => {
      const server = await findServer(args.server_id);
      return { server, path: remotePath(server, args.path) };
    },
    approval: ({ server, path }) => readApproval(server, `Read ${path} on ${server.name}?`),
    run: async ({ server, path }, args, { signal }) => {
      const { items, ...rest } = page(await listFolder(server, path, signal), args, 100, 200);
      return {
        data: {
          path,
          ...rest,
          entries: items.map((e) => ({
            name: e.name,
            kind: e.kind,
            size: e.size,
            modified: e.modified_at,
            permissions: e.permissions,
          })),
        },
      };
    },
  }),

  preparedTool({
    name: "read_remote_file",
    description:
      "Read a text file on an SSH server. Returns up to 400 lines, and in `next` where to go on. Files that usually hold secrets, such as .env, ask the user every time. Keep `version`: edit_remote_file needs it.",
    properties: {
      server_id: SERVER_ID,
      path: { type: "string", description: PATH_HELP },
      start_line: { type: "integer", description: "First line, counted from 1" },
      end_line: { type: "integer", description: "Last line" },
      start_char: { type: "integer", description: "Skip this many characters of the first line" },
    },
    required: ["server_id", "path"],
    busy: "Reading a file on the server",
    prepare: async (args) => {
      const server = await findSshServer(
        args.server_id,
        "open files as text",
        "Use transfer_remote_file to download it.",
      );
      return { server, path: remotePath(server, args.path) };
    },
    approval: ({ server, path }) =>
      isSecretFile(path)
        ? secretApproval(server, path)
        : readApproval(server, `Read ${path} on ${server.name}?`),
    run: async ({ server, path }, args, { signal }) => {
      const file = await withFiles(server, { signal }, (id) => readRemoteFile(id, path));
      remember(server, path, file);
      const lines = file.content.split("\n");
      const start = Math.trunc(args.start_line ?? 1);
      if (start < 1 || start > lines.length) {
        throw new Error(`start_line must be from 1 to ${lines.length}, the number of lines.`);
      }
      const end = Math.min(lines.length, Math.max(start, Math.trunc(args.end_line ?? start + 399)));
      const skip = Math.max(0, Math.trunc(args.start_char ?? 0));
      const wanted = lines.slice(start - 1, end).join("\n").slice(skip);
      const content = fitText(wanted);

      const shown = content.split("\n");
      const lastLine = start + shown.length - 1;
      const lastLength = shown[shown.length - 1].length + (shown.length === 1 ? skip : 0);
      const next =
        content.length < wanted.length
          ? { start_line: lastLine, start_char: lastLength }
          : end < lines.length
            ? { start_line: end + 1 }
            : undefined;
      return {
        data: {
          path,
          version: file.mtime,
          total_lines: lines.length,
          start_line: start,
          end_line: lastLine,
          next,
          content,
        },
      };
    },
  }),

  preparedTool({
    name: "search_remote_files",
    description: `Search a folder on an SSH server and everything in it, by file name or by text in the files. Returns up to ${MAX_MATCHES} matches.`,
    properties: {
      server_id: SERVER_ID,
      path: { type: "string", description: `Folder to search. ${PATH_HELP}, which is the default` },
      query: { type: "string", description: "Part of the name (any case), or the exact text" },
      search_in: { type: "string", enum: ["names", "contents"], description: "Default names" },
    },
    required: ["server_id", "query"],
    busy: "Searching files on the server",
    prepare: async (args) => {
      const server = await findSshServer(args.server_id, "search", "Use list_remote_files.");
      if (!args.query.trim()) throw new Error("query is empty.");
      return { server, path: remotePath(server, args.path) };
    },
    approval: ({ server, path }, { search_in }) =>
      search_in === "contents" && isSecretFile(path)
        ? secretApproval(server, path)
        : readApproval(server, `Search ${path} on ${server.name}?`),
    run: async ({ server, path }, args, { signal }) => {
      let matches: unknown[];
      let more: boolean;
      const withheld = new Set<string>();
      if (args.search_in === "contents") {
        const target = shellQuote(path);
        const { stdout, stderr } = await withShell(server, { signal }, (id) =>
          runRemoteCommand(
            id,
            `test -e ${target} || { echo "No such file or folder" >&2; exit 1; }
grep -rnIF -e ${shellQuote(args.query)} -- ${target} 2>/dev/null | cut -c1-300 | head -n ${MAX_MATCHES + 1}`,
          ),
        );
        if (!stdout && stderr.trim()) throw new Error(`Couldn't search ${path}: ${stderr.trim()}`);
        const found = stdout.split("\n").filter(Boolean);
        // The user agreed to reading in general, not to these files
        matches = found.filter((match) => {
          const file = match.match(/^(.*?):\d+:/)?.[1] ?? "";
          if (isSecretFile(path) || !isSecretFile(file)) return true;
          withheld.add(file);
          return false;
        });
        more = found.length > MAX_MATCHES;
      } else {
        const entries = await withFiles(server, { signal }, async (sessionId) => {
          // A search in a missing folder would just find nothing
          await invoke("sftp_stat", { sessionId, path });
          return invoke<FileEntry[]>("sftp_search_files", {
            sessionId,
            basePath: path,
            query: args.query.trim(),
            recursive: true,
            maxResults: MAX_MATCHES + 1,
          });
        });
        matches = entries.map((e) => ({ path: e.path, kind: e.kind, size: e.size }));
        more = entries.length > MAX_MATCHES;
      }
      return {
        data: {
          matches: matches.slice(0, MAX_MATCHES),
          ...(withheld.size > 0 && {
            not_shown: [...withheld],
            why: "These files match too, but usually hold secrets. Use read_remote_file, which asks the user.",
          }),
          ...(more && {
            more: "There are more matches. Search a deeper folder or a longer text to see them.",
          }),
        },
      };
    },
  }),

  preparedTool({
    name: "create_remote_file",
    description:
      "Create a folder, or on an SSH server a text file. Fails when the path already exists. The user approves it.",
    properties: {
      server_id: SERVER_ID,
      type: { type: "string", enum: ["file", "folder"] },
      path: { type: "string", description: PATH_HELP },
      content: { type: "string", description: "Text of the file. Default empty" },
    },
    required: ["server_id", "type", "path"],
    busy: "Creating a file on the server",
    prepare: async (args) => {
      const server =
        args.type === "file"
          ? await findSshServer(
              args.server_id,
              "create text files",
              "Use transfer_remote_file to upload one.",
            )
          : await findServer(args.server_id);
      if (args.type === "folder" && args.content) throw new Error("A folder has no content.");
      return { server, path: remotePath(server, args.path) };
    },
    approval: ({ server, path }, args) => ({
      title: `Create the ${args.type} ${path} on ${server.name}?`,
      description: serverAddress(server),
      code: args.type === "file" ? (args.content ?? "") : undefined,
      confirmLabel: `Create ${args.type}`,
    }),
    run: async ({ server, path }, args, { signal }) => {
      const change = { summary: `Created ${path} on ${server.name}`, item: serverItem(server) };
      if (args.type === "folder") {
        const protocol = filesProtocol(server);
        await withFiles(server, { signal, once: true }, (sessionId) =>
          invoke(`${protocol}_mkdir`, { sessionId, path }),
        );
        return {
          data: { path },
          change: {
            ...change,
            // Fails when something was put in it
            undo: () =>
              withFiles(server, { signal: noStop(), once: true }, (sessionId) =>
                invoke<void>(`${protocol}_rmdir`, { sessionId, path }),
              ),
          },
        };
      }

      const content = args.content ?? "";
      const { mtime } = await withFiles(server, { signal, once: true }, (sessionId) =>
        createRemoteFile(sessionId, path, content),
      );
      remember(server, path, { content, mtime });
      return {
        data: { path, version: mtime },
        change: {
          ...change,
          undo: async () => {
            const now = await withFiles(server, { signal: noStop() }, (id) => readRemoteFile(id, path));
            if (now.mtime !== mtime || now.content !== content) {
              throw new Error(`${path} was changed since, so it was kept.`);
            }
            await withFiles(server, { signal: noStop(), once: true }, (sessionId) =>
              invoke("sftp_delete_file", { sessionId, path }),
            );
          },
        },
      };
    },
  }),

  preparedTool({
    name: "edit_remote_file",
    description:
      "Change a text file on an SSH server. Read it first. Either replace an exact passage (old_text and new_text) or the whole file (content). The user sees the changes and approves them.",
    properties: {
      server_id: SERVER_ID,
      path: { type: "string", description: PATH_HELP },
      version: { type: "number", description: "version from read_remote_file" },
      old_text: {
        type: "string",
        description: "Exact text to replace, with enough around it to occur only once",
      },
      new_text: { type: "string", description: "What replaces old_text" },
      replace_all: { type: "boolean", description: "Replace every occurrence of old_text" },
      content: { type: "string", description: "The complete new file, instead of old_text" },
    },
    required: ["server_id", "path", "version"],
    busy: "Editing a file on the server",
    prepare: async (args) => {
      const server = await findSshServer(
        args.server_id,
        "edit files",
        "Use transfer_remote_file to upload a new version.",
      );
      const path = remotePath(server, args.path);
      const file = seen.get(seenKey(server, path));
      if (!file || file.mtime !== args.version) {
        throw new Error(`Read ${path} with read_remote_file first, and pass its version.`);
      }
      const passage = args.old_text != null;
      if (passage === (args.content != null) || passage !== (args.new_text != null)) {
        throw new Error("Pass either old_text and new_text, or content.");
      }

      let content: string = args.content;
      if (passage) {
        const count = args.old_text ? countMatches(file.content, args.old_text) : 0;
        if (count === 0) throw new Error(`old_text is not in ${path}. It must match exactly.`);
        if (count > 1 && !args.replace_all) {
          throw new Error(
            `old_text occurs ${count} times. Include more of the text around it, or set replace_all.`,
          );
        }
        content = file.content.split(args.old_text).join(args.new_text);
      }
      if (content === file.content) throw new Error("This changes nothing in the file.");
      return { server, path, file, content };
    },
    approval: ({ server, path, file, content }) => {
      const endings = (text: string) => text.split("\r").length;
      return {
        title: `Change ${path} on ${server.name}?`,
        description:
          endings(content) === endings(file.content)
            ? serverAddress(server)
            : `${serverAddress(server)}\nThis also changes line endings, which the text below doesn't show.`,
        code: diffText(file.content, content),
        confirmLabel: "Save changes",
        destructive: true,
      };
    },
    run: async ({ server, path, file, content }, _args, { signal }) => {
      const version = await writeVersion(server, path, content, file, signal);
      return {
        data: { path, version },
        change: {
          summary: `Changed ${path} on ${server.name}`,
          item: serverItem(server),
          undo: async () => {
            await writeVersion(server, path, file.content, { content, mtime: version }, noStop());
          },
        },
      };
    },
  }),

  preparedTool({
    name: "rename_remote_file",
    description:
      "Rename or move a file or folder on a server. Refuses when the new path is taken. The user approves it.",
    properties: {
      server_id: SERVER_ID,
      path: { type: "string", description: PATH_HELP },
      new_path: { type: "string", description: `Complete new path. ${PATH_HELP}` },
    },
    required: ["server_id", "path", "new_path"],
    busy: "Renaming a file on the server",
    prepare: async (args) => {
      const server = await findServer(args.server_id);
      const path = remotePath(server, args.path);
      const newPath = remotePath(server, args.new_path);
      if (path === newPath) throw new Error("new_path is the same as path.");
      if (path === "/" || newPath === "/") throw new Error("/ can't be renamed or replaced.");
      return { server, path, newPath };
    },
    approval: ({ server, path, newPath }) => ({
      title: `Rename ${baseName(path)} on ${server.name}?`,
      description: isFtp(server)
        ? `${FTP_REPLACES}\n${serverAddress(server)}`
        : serverAddress(server),
      code: `${path}\n→ ${newPath}`,
      confirmLabel: "Rename",
      destructive: isFtp(server),
    }),
    run: async ({ server, path, newPath }, _args, { signal }) => {
      const rename = async (from: string, to: string, stop: AbortSignal) => {
        // Many servers replace an existing file without a word
        const entries = await listFolder(server, parentOf(to), stop);
        if (entries.some((e) => e.name === baseName(to))) throw new Error(`${to} already exists.`);
        await withFiles(server, { signal: stop, once: true }, (sessionId) =>
          invoke(`${filesProtocol(server)}_rename`, { sessionId, oldPath: from, newPath: to }),
        );
      };
      await rename(path, newPath, signal);
      return {
        data: { path: newPath },
        change: {
          summary: `Renamed ${path} to ${newPath} on ${server.name}`,
          item: serverItem(server),
          undo: () => rename(newPath, path, noStop()),
        },
      };
    },
  }),

  preparedTool({
    name: "delete_remote_file",
    description:
      "Delete a file, or a folder with everything in it, on a server. An FTP server only deletes empty folders. The user approves it.",
    properties: {
      server_id: SERVER_ID,
      path: { type: "string", description: PATH_HELP },
      type: { type: "string", enum: ["file", "folder"] },
    },
    required: ["server_id", "path", "type"],
    busy: "Deleting on the server",
    prepare: async (args, { signal }) => {
      const server = await findServer(args.server_id);
      const path = remotePath(server, args.path);
      if (path === "/") throw new Error("/ can't be deleted.");
      // Counting needs a connection, which the user may not have agreed to yet
      const count =
        args.type === "folder" && hasFilesConnection(server)
          ? (await listFolder(server, path, signal)).length
          : null;
      return { server, path, count };
    },
    approval: ({ server, path, count }, args) => {
      const everything =
        filesProtocol(server) === "ftp"
          ? "This only works when the folder is empty."
          : count === null
            ? "Everything in the folder is deleted too."
            : count === 0
              ? "The folder is empty."
              : `The ${count === 1 ? "item" : `${count} items`} in the folder and everything in ${count === 1 ? "it" : "them"} are deleted too.`;
      return {
        title: `Delete the ${args.type} ${path} on ${server.name}?`,
        description: `${args.type === "folder" ? `${everything} ` : ""}This can't be undone.\n${serverAddress(server)}`,
        code: path,
        confirmLabel: `Delete ${args.type}`,
        destructive: true,
      };
    },
    run: async ({ server, path }, args, { signal }) => {
      await withFiles(server, { signal, once: true }, (sessionId) => {
        if (args.type === "file") {
          return invoke<void>(`${filesProtocol(server)}_delete_file`, { sessionId, path });
        }
        return filesProtocol(server) === "sftp"
          ? deleteRemoteFolder(sessionId, path)
          : invoke<void>("ftp_rmdir", { sessionId, path });
      });
      return {
        data: { deleted: path },
        change: {
          summary: `Deleted the ${args.type} ${path} on ${server.name}`,
          item: serverItem(server),
        },
      };
    },
  }),

  preparedTool({
    name: "transfer_remote_file",
    description:
      "Upload a file from the user's computer to a server, or download one. One file at a time, any type. It appears in the server's transfer history. The user approves it.",
    properties: {
      server_id: SERVER_ID,
      direction: { type: "string", enum: ["upload", "download"] },
      local_path: {
        type: "string",
        description: "Path on the user's computer: absolute or starting with ~/. End a folder to download into with /",
      },
      remote_path: { type: "string", description: `${PATH_HELP}. End a folder to upload into with /` },
      overwrite: { type: "boolean", description: "Upload even if the file exists on the server" },
    },
    required: ["server_id", "direction", "local_path", "remote_path"],
    busy: "Transferring a file",
    prepare: async (args) => {
      const server = await findServer(args.server_id);
      let remote = remotePath(server, args.remote_path);
      let local = await localPath(args.local_path);
      if (args.direction === "upload" && args.remote_path.endsWith("/")) {
        remote = resolvePath(remote, localName(local));
      } else if (args.direction === "download" && /[\\/]$/.test(local)) {
        local += baseName(remote);
      }
      return { server, remote, local };
    },
    approval: ({ server, remote, local }, args) => {
      const upload = args.direction === "upload";
      return {
        title: upload
          ? `Upload ${localName(local)} to ${server.name}?`
          : `Download ${baseName(remote)} from ${server.name}?`,
        description: [
          upload
            ? args.overwrite
              ? "This replaces the file on the server if there is one."
              : isFtp(server) && FTP_REPLACES
            : "This replaces the file on your computer if there is one.",
          serverAddress(server),
        ]
          .filter(Boolean)
          .join("\n"),
        code: upload ? `${local}\n→ ${remote}` : `${remote}\n→ ${local}`,
        confirmLabel: upload ? "Upload" : "Download",
        destructive: !upload || args.overwrite === true || isFtp(server),
      };
    },
    run: async ({ server, remote, local }, args, { signal }) => {
      const { direction } = args;
      if (direction === "upload") {
        const existing = (await listFolder(server, parentOf(remote), signal)).find(
          (e) => e.name === baseName(remote),
        );
        if (existing?.kind === "directory") {
          throw new Error(`${remote} is a folder. End remote_path with / to upload into it.`);
        }
        if (existing && !args.overwrite) {
          throw new Error(`${remote} already exists. Set overwrite if the user wants to replace it.`);
        }
      }
      const id = uuidv4();
      const cancel = () => void invoke("cancel_transfer", { transferId: id }).catch(() => {});
      signal.addEventListener("abort", cancel, { once: true });
      try {
        await withFiles(server, { signal, once: true }, (sessionId) =>
          transferFile({
            id,
            serverId: server.id,
            sessionId,
            protocol: filesProtocol(server),
            direction,
            localPath: local,
            remotePath: remote,
          }),
        );
      } finally {
        signal.removeEventListener("abort", cancel);
      }
      return {
        data: { local_path: local, remote_path: remote },
        change: {
          summary:
            direction === "upload"
              ? `Uploaded ${localName(local)} to ${remote} on ${server.name}`
              : `Downloaded ${remote} from ${server.name} to ${local}`,
          item: serverItem(server),
        },
      };
    },
  }),
];

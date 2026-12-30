import { invoke } from "@tauri-apps/api/core";
import type {
  ContentMatch,
  FileDetails,
  FileEntry,
  FileMeasure,
  FileTask,
  FileTaskResult,
} from "@/types/server";

/** Typed calls for editing files and running commands over SSH. */

export interface RemoteFile {
  content: string;
  /** Seconds since 1970, as the server reports it */
  mtime: number;
  size: number;
}

export function readRemoteFile(sessionId: string, path: string): Promise<RemoteFile> {
  return invoke("sftp_read_file", { sessionId, path });
}

/**
 * Replace a file. The old content stays until the new one has fully arrived.
 * With `expectedMtime`, rejects when the file changed since it was read: check
 * with `isFileConflict` and ask the user.
 */
export function writeRemoteFile(
  sessionId: string,
  path: string,
  content: string,
  expectedMtime?: number,
): Promise<{ mtime: number; size: number }> {
  return invoke("sftp_write_file", { sessionId, path, content, expectedMtime: expectedMtime ?? null });
}

/** Create a file. Rejects when the path already exists: check with `isFileExists`. */
export function createRemoteFile(
  sessionId: string,
  path: string,
  content: string,
): Promise<{ mtime: number; size: number }> {
  return invoke("sftp_create_file", { sessionId, path, content });
}

/** Delete a folder and everything in it. */
export function deleteRemoteFolder(sessionId: string, path: string): Promise<void> {
  return invoke("sftp_delete_recursive", { sessionId, path });
}

// ── Long work, each on its own connection. `cancelRemoteTask` ends it. ──

export function runRemoteTask(sessionId: string, taskId: string, task: FileTask): Promise<FileTaskResult> {
  return invoke("sftp_run_task", { sessionId, taskId, task });
}

export function cancelRemoteTask(taskId: string): Promise<void> {
  return invoke("cancel_transfer", { transferId: taskId });
}

/** Count what is in files and folders. */
export function measureRemoteFiles(
  sessionId: string,
  taskId: string,
  paths: string[],
): Promise<FileMeasure[]> {
  return invoke("sftp_measure", { sessionId, taskId, paths });
}

export function checksumRemoteFile(
  sessionId: string,
  taskId: string,
  path: string,
): Promise<{ md5: string | null; sha256: string | null }> {
  return invoke("sftp_checksum", { sessionId, taskId, path });
}

export function searchRemoteNames(
  sessionId: string,
  taskId: string,
  options: { basePath: string; query: string; recursive: boolean; maxResults: number },
): Promise<FileEntry[]> {
  return invoke("sftp_search_files", { sessionId, taskId, ...options });
}

export function searchRemoteContent(
  sessionId: string,
  taskId: string,
  basePath: string,
  query: string,
  options: { caseSensitive: boolean; regex: boolean; include: string | null },
): Promise<{ matches: ContentMatch[]; truncated: boolean; skipped: number }> {
  return invoke("sftp_search_content", { sessionId, taskId, basePath, query, options });
}

// ── Single files ─────────────────────────────────────────────────────

export function remoteFileDetails(sessionId: string, path: string): Promise<FileDetails> {
  return invoke("sftp_details", { sessionId, path });
}

export function createRemoteLink(sessionId: string, target: string, path: string): Promise<void> {
  return invoke("sftp_symlink", { sessionId, target, path });
}

/** Bytes on the disk that holds this path. Null when the server doesn't tell. */
export function remoteFreeSpace(
  sessionId: string,
  path: string,
): Promise<{ free: number; total: number } | null> {
  return invoke("sftp_free_space", { sessionId, path });
}

/** `data` is base64. */
export function readRemoteImage(
  sessionId: string,
  path: string,
): Promise<{ data: string; mime: string; size: number }> {
  return invoke("sftp_read_image", { sessionId, path });
}

export const isFileConflict = (err: unknown) => String(err).startsWith("FILE_CHANGED:");
export const isFileExists = (err: unknown) => String(err).startsWith("FILE_EXISTS:");
/** The SFTP or SSH session is gone; reconnect and try again. */
export const isSessionLost = (err: unknown) => String(err).startsWith("SESSION_LOST:");

export interface CommandResult {
  stdout: string;
  stderr: string;
  exit_code: number;
  /** Output was longer than the backend keeps */
  truncated: boolean;
}

/** Run a command on a connected SSH session and wait for it to end. */
export function runRemoteCommand(sessionId: string, command: string): Promise<CommandResult> {
  return invoke("ssh_exec_command", { sessionId, command });
}

/** Quote a path or argument for a POSIX shell. */
export const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/** Event with payload `{ connected: boolean; error: string | null }` */
export const sftpStatusEvent = (sessionId: string) => `sftp-status-${sessionId}`;

// ── Paths ────────────────────────────────────────────────────────────

export function joinRemotePath(folder: string, name: string): string {
  return folder.endsWith("/") ? `${folder}${name}` : `${folder}/${name}`;
}

export function parentPath(path: string): string {
  return path.replace(/\/[^/]+\/?$/, "") || "/";
}

export const baseName = (path: string) => path.replace(/\/+$/, "").split("/").pop() || "/";

/** Absolute path without "." and "..", and without a slash at the end. */
export function normalizePath(path: string, from = "/"): string {
  const parts: string[] = [];
  for (const part of (path.startsWith("/") ? path : `${from}/${path}`).split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return `/${parts.join("/")}`;
}

/** Whether a path is this folder or somewhere in it. */
export const isWithin = (path: string, folder: string) =>
  path === folder || path.startsWith(folder === "/" ? "/" : `${folder}/`);

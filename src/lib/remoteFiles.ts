import { invoke } from "@tauri-apps/api/core";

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

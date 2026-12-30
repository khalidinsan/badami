import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createTransferEntry } from "@/db/queries/servers";
import { serverErrorText } from "@/lib/serverErrors";

/** What SFTP reports about a transferred file. FTP reports nothing. */
export type FileVersion = { mtime: number; size: number } | null;

export interface Transfer {
  /** Also what `cancel_transfer` takes */
  id: string;
  serverId: string;
  sessionId: string;
  protocol: "sftp" | "ftp";
  direction: "upload" | "download";
  localPath: string;
  remotePath: string;
  /** Fail when the remote file is no longer this version. SFTP uploads only. */
  expectedMtime?: number;
}

export const isCanceled = (err: unknown) => String(err).startsWith("CANCELED:");

/** Upload or download one file and add it to the server's history. */
export async function transferFile(
  transfer: Transfer,
  onProgress?: (percent: number) => void,
): Promise<FileVersion> {
  const { id, serverId, sessionId, protocol, direction, localPath, remotePath } = transfer;
  const record = (status: "completed" | "failed" | "cancelled", error?: string) => {
    createTransferEntry({
      server_id: serverId,
      direction,
      local_path: localPath,
      remote_path: remotePath,
      file_size: null,
      status,
      error_message: error,
    }).catch((err) => console.error("Failed to record a transfer", err));
  };

  const unlisten =
    onProgress &&
    (await listen<{ progress: number }>(`transfer-progress-${id}`, ({ payload }) =>
      onProgress(payload.progress),
    ));
  try {
    const version = await invoke<FileVersion>(`${protocol}_${direction}`, {
      sessionId,
      remotePath,
      localPath,
      transferId: id,
      ...(protocol === "sftp" &&
        direction === "upload" && { expectedMtime: transfer.expectedMtime ?? null }),
    });
    record("completed");
    return version;
  } catch (err) {
    if (isCanceled(err)) record("cancelled");
    else record("failed", serverErrorText(err));
    throw err;
  } finally {
    unlisten?.();
  }
}

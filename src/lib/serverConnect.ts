import { invoke } from "@tauri-apps/api/core";
import { resolveFtpPassword, resolveServerAuth } from "@/lib/serverAuth";
import { useSettingsStore } from "@/stores/settingsStore";
import type { ServerCredentialRow } from "@/types/db";

/** Prefix of the commands for remote files */
export const filesProtocol = (server: Pick<ServerCredentialRow, "protocol">) =>
  server.protocol === "ssh" ? "sftp" : "ftp";

const loginOf = ({ host, port, username }: LoginTarget) => ({ host, port, username });

const keepaliveSecs = () =>
  Number(useSettingsStore.getState().getSetting("ssh_keepalive_interval", "30")) || 30;

/** Open an SFTP session, or an FTP one when that is what the server speaks. */
export async function connectFiles(server: ServerCredentialRow, sessionId: string): Promise<void> {
  if (server.protocol === "ssh") {
    const auth = await resolveServerAuth(server);
    await invoke("sftp_connect", {
      sessionId,
      ...loginOf(server),
      ...auth,
      keepaliveSecs: keepaliveSecs(),
    });
  } else {
    const password = await resolveFtpPassword(server.id);
    await invoke("ftp_connect", {
      sessionId,
      ...loginOf(server),
      password,
      useTls: server.protocol === "ftps",
    });
  }
}

/** Open an SSH session that runs commands. */
export async function connectShell(server: ServerCredentialRow, sessionId: string): Promise<void> {
  const auth = await resolveServerAuth(server);
  await invoke("ssh_connect", {
    sessionId,
    ...loginOf(server),
    ...auth,
    cols: 80,
    rows: 24,
    keepaliveSecs: keepaliveSecs(),
  });
}

type LoginTarget = Pick<ServerCredentialRow, "host" | "port" | "username">;

/**
 * Log in and disconnect again. `typed` holds secrets from the server form,
 * which win over saved ones. The id is empty for a server that isn't saved yet.
 */
export async function testServerLogin(
  server: LoginTarget & Parameters<typeof resolveServerAuth>[0] & { protocol: string },
  typed: { password?: string; passphrase?: string } = {},
): Promise<void> {
  if (server.protocol === "ssh") {
    const auth = await resolveServerAuth(server, typed);
    await invoke("test_server_connection", { ...loginOf(server), ...auth });
  } else {
    const password = typed.password || (server.id ? await resolveFtpPassword(server.id) : "");
    await invoke("test_ftp_connection", {
      ...loginOf(server),
      password,
      useTls: server.protocol === "ftps",
    });
  }
}

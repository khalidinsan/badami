import { invoke } from "@tauri-apps/api/core";
import { resolveFtpPassword, resolveServerAuth } from "@/lib/serverAuth";
import { serverErrorText } from "@/lib/serverErrors";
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

export interface ConnectionProblem {
  /** What happened, as a headline without a period */
  title: string;
  /** The likely cause and what to do */
  reason: string;
  /** The error as it was reported */
  raw: string;
}

/** Why connecting failed, in plain words. */
export function explainConnectionError(
  error: unknown,
  server: { name: string; host: string; port: number },
): ConnectionProblem {
  const raw = serverErrorText(error);
  const msg = raw.toLowerCase();
  const has = (...parts: string[]) => parts.some((part) => msg.includes(part));
  const name = server.name || server.host;
  const problem = (title: string, reason: string) => ({ title, reason, raw });

  if (has("host key verification failed")) {
    return has("was not trusted")
      ? problem(
          "The server's key wasn't trusted",
          "Badami stopped before it sent your login. If this key replaced an older one and you don't know why, ask whoever runs the server first.",
        )
      : problem(
          "Couldn't check the server's key",
          "Badami stopped before it sent your login, because it couldn't tell whether this is the right server.",
        );
  }
  if (has("connection refused")) {
    return problem(
      `${name} refused the connection`,
      `The computer answered, but nothing accepts connections on port ${server.port}. Check the port, and that the service runs.`,
    );
  }
  if (
    has("no such host", "name or service not known", "nodename nor servname", "lookup address", "name resolution")
  ) {
    return problem(
      `Couldn't find ${server.host}`,
      "No server has this address. Check it for typos, and check your internet or VPN.",
    );
  }
  if (has("unreachable", "no route to host", "host is down", "network is down")) {
    return problem(
      `Couldn't reach ${name}`,
      "Your network has no way to this server. Check your internet, or the VPN if it needs one.",
    );
  }
  if (has("vault is locked")) {
    return problem("The vault is locked", `The password of ${name} is in Credentials. Unlock the vault, then try again.`);
  }
  if (has("no saved password", "password required")) {
    return problem(`${name} has no saved password`, "Edit the server and enter its password.");
  }
  if (has("no linked credential", "no longer exists", "no pem key file", "couldn't read the key file")) {
    return problem("Couldn't get your saved login", "Edit the server and choose how to sign in again.");
  }
  // libssh2 reports a key it can't open as a failed login
  if (has("extract public key", "callback returned error", "unable to parse", "invalid key data", "wrong passphrase")) {
    return problem(
      "Couldn't use the private key",
      "Its passphrase may be wrong, or the file isn't a key that Badami can read. Check both in the server's settings.",
    );
  }
  if (has("can only answer a password prompt")) {
    return problem(
      `${name} wants more than a password`,
      "It asks for something else when you sign in, such as a one-time code, which Badami can't answer. Use a private key for this server, if it accepts one without the code.",
    );
  }
  if (has("doesn't accept passwords")) {
    return problem(
      `${name} doesn't accept passwords`,
      "Edit the server and choose a private key to sign in with.",
    );
  }
  if (has("auth") && has("fail", "denied")) {
    return problem(
      `${name} didn't accept your login`,
      "The server answered, but the user name, password, or key is wrong. Check them in the server's settings.",
    );
  }
  if (has("timed out", "timeout", "would block")) {
    return problem(
      `${name} didn't answer`,
      `It may be off, or a firewall blocks port ${server.port}.`,
    );
  }
  if (has("handshake", "banner")) {
    return problem(
      `Couldn't agree on a connection with ${name}`,
      `Port ${server.port} answered, but not in a way Badami understands. Check that it's the right port and protocol.`,
    );
  }
  if (has("tls")) {
    return problem(
      "Couldn't open a secure connection",
      "The server may not support FTPS, or its certificate isn't valid. Check the protocol.",
    );
  }
  if (has("connection reset", "broken pipe", "disconnect", "connection lost")) {
    return problem(`${name} closed the connection`, "It answered, then hung up. Try again in a moment.");
  }
  return problem(`Couldn't connect to ${name}`, "The connection failed for the reason below.");
}

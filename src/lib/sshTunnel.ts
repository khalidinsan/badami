import * as serverQueries from "@/db/queries/servers";
import { resolveServerAuth } from "@/lib/serverAuth";

/** Mirrors `SshTunnelParams` in `ssh_tunnel.rs`. */
export interface SshTunnelParams {
  host: string;
  port: number;
  username: string;
  auth_type: string;
  password: string | null;
  pem_content: string | null;
  passphrase: string | null;
  local_port: number | null;
}

/** Load a saved server and its secrets as parameters for a database SSH tunnel. */
export async function resolveSshTunnel(
  serverId: string | null,
  localPort: number | null,
): Promise<SshTunnelParams> {
  const server = serverId ? await serverQueries.getServerById(serverId) : undefined;
  if (!server) throw new Error("Select an SSH server for the tunnel.");
  if (server.protocol !== "ssh") {
    throw new Error(`${server.name} is not an SSH server.`);
  }

  const auth = await resolveServerAuth(server);
  return {
    host: server.host,
    port: server.port,
    username: server.username,
    auth_type: auth.authType,
    password: auth.password,
    pem_content: auth.pemContent,
    passphrase: auth.passphrase,
    local_port: localPort,
  };
}

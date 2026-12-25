import { invoke } from "@tauri-apps/api/core";
import { readTextFile } from "@tauri-apps/plugin-fs";
import * as serverQueries from "@/db/queries/servers";
import { toByteArray } from "@/hooks/useCredentials";
import { resolveCredentialField } from "@/lib/credentialSecret";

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

  const tunnel: SshTunnelParams = {
    host: server.host,
    port: server.port,
    username: server.username,
    // The backend only knows passwords and keys; a linked credential is a password.
    auth_type: server.auth_type === "credential" ? "password" : server.auth_type,
    password: null,
    pem_content: null,
    passphrase: null,
    local_port: localPort,
  };

  switch (server.auth_type) {
    case "password":
      tunnel.password = await invoke<string>("get_server_password", {
        serverId: server.id,
      }).catch(() => {
        throw new Error(`No saved password for ${server.name}. Edit the server and save one.`);
      });
      break;
    case "credential":
      if (!server.credential_id) throw new Error(`${server.name} has no linked credential.`);
      tunnel.password = await resolveCredentialField(server.credential_id, "password");
      break;
    case "pem_saved": {
      const key = server.pem_key_id
        ? await serverQueries.getPemKeyById(server.pem_key_id)
        : undefined;
      if (!key) throw new Error(`The PEM key for ${server.name} no longer exists.`);
      tunnel.pem_content = await invoke<string>("decrypt_pem_key", {
        encryptedData: toByteArray(key.encrypted_data),
        iv: toByteArray(key.iv),
      });
      break;
    }
    default:
      if (!server.pem_file_path) throw new Error(`${server.name} has no PEM key file.`);
      tunnel.pem_content = await readTextFile(server.pem_file_path);
      if (server.auth_type === "pem_passphrase") {
        // Optional: the passphrase may not have been saved.
        tunnel.passphrase = await invoke<string>("get_server_passphrase", {
          serverId: server.id,
        }).catch(() => null);
      }
  }
  return tunnel;
}

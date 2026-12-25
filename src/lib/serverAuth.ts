import { invoke } from "@tauri-apps/api/core";
import { readTextFile } from "@tauri-apps/plugin-fs";
import * as serverQueries from "@/db/queries/servers";
import { toByteArray } from "@/hooks/useCredentials";
import { resolveCredentialField } from "@/lib/credentialSecret";
import type { ServerCredentialRow } from "@/types/db";

/** Authentication arguments shared by the SSH and SFTP connect commands. */
export interface ServerAuth {
  authType: string;
  password: string | null;
  pemContent: string | null;
  passphrase: string | null;
}

/** Load the secrets needed to log in to a saved SSH server. */
export async function resolveServerAuth(server: ServerCredentialRow): Promise<ServerAuth> {
  const auth: ServerAuth = {
    // The backend only knows passwords and keys; a linked credential is a password.
    authType: server.auth_type === "credential" ? "password" : server.auth_type,
    password: null,
    pemContent: null,
    passphrase: null,
  };

  switch (server.auth_type) {
    case "password":
      auth.password = await invoke<string>("get_server_password", {
        serverId: server.id,
      }).catch(() => {
        throw new Error(`No saved password for ${server.name}. Edit the server and save one.`);
      });
      break;
    case "credential":
      if (!server.credential_id) throw new Error(`${server.name} has no linked credential.`);
      auth.password = await resolveCredentialField(server.credential_id, "password");
      break;
    case "pem_saved": {
      const key = server.pem_key_id
        ? await serverQueries.getPemKeyById(server.pem_key_id)
        : undefined;
      if (!key) throw new Error(`The PEM key for ${server.name} no longer exists.`);
      auth.pemContent = await invoke<string>("decrypt_pem_key", {
        encryptedData: toByteArray(key.encrypted_data),
        iv: toByteArray(key.iv),
      });
      break;
    }
    default:
      if (!server.pem_file_path) throw new Error(`${server.name} has no PEM key file.`);
      auth.pemContent = await readTextFile(server.pem_file_path);
      if (server.auth_type === "pem_passphrase") {
        // Optional: the passphrase may not have been saved.
        auth.passphrase = await invoke<string>("get_server_passphrase", {
          serverId: server.id,
        }).catch(() => null);
      }
  }
  return auth;
}

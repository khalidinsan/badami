import { invoke } from "@tauri-apps/api/core";
import { readTextFile } from "@tauri-apps/plugin-fs";
import * as serverQueries from "@/db/queries/servers";
import { resolveCredentialField } from "@/lib/credentialSecret";
import { errorText } from "@/lib/errors";
import type { ServerCredentialRow } from "@/types/db";

/**
 * Bytes of a stored BLOB column. The database driver writes byte arrays as JSON
 * text ("[123,45,...]") and returns real blobs as base64.
 */
function toByteArray(val: unknown): number[] {
  if (!val) return [];
  if (Array.isArray(val)) return val as number[];
  if (val instanceof Uint8Array) return Array.from(val);
  if (typeof val !== "string") return [];
  if (val.startsWith("[")) return JSON.parse(val) as number[];
  return Array.from(atob(val), (c) => c.charCodeAt(0));
}

/** Authentication arguments shared by the SSH and SFTP connect commands. */
export interface ServerAuth {
  authType: string;
  password: string | null;
  pemContent: string | null;
  passphrase: string | null;
}

type AuthSource = Pick<
  ServerCredentialRow,
  "id" | "name" | "auth_type" | "credential_id" | "pem_key_id" | "pem_file_path"
>;

/**
 * Load the secrets needed to log in to an SSH server. `typed` holds secrets
 * from the server form, which win over saved ones.
 */
export async function resolveServerAuth(
  server: AuthSource,
  typed: { password?: string; passphrase?: string } = {},
): Promise<ServerAuth> {
  const auth: ServerAuth = {
    // The backend only knows passwords and keys; a linked credential is a password.
    authType: server.auth_type === "credential" ? "password" : server.auth_type,
    password: null,
    pemContent: null,
    passphrase: null,
  };

  switch (server.auth_type) {
    case "password":
      auth.password =
        typed.password ||
        (await invoke<string>("get_server_password", { serverId: server.id }).catch(() => {
          throw new Error(`No saved password for ${server.name}. Enter one in the server's settings.`);
        }));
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
      auth.pemContent = await readTextFile(server.pem_file_path).catch((err) => {
        throw new Error(`Couldn't read the key file ${server.pem_file_path}: ${errorText(err)}`);
      });
      if (server.auth_type === "pem_passphrase") {
        // Optional: the passphrase may not have been saved.
        auth.passphrase =
          typed.passphrase ||
          (await invoke<string>("get_server_passphrase", { serverId: server.id }).catch(() => null));
      }
  }
  return auth;
}

/** The password of an FTP server. Empty when none is saved, as for anonymous access. */
export function resolveFtpPassword(serverId: string): Promise<string> {
  return invoke<string>("get_server_password", { serverId }).catch(() => "");
}

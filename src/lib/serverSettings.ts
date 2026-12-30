import { invoke } from "@tauri-apps/api/core";
import type { ServerCredentialRow } from "@/types/db";
import {
  DEFAULT_PORTS,
  type AuthType,
  type ServerEnvironment,
  type ServerProtocol,
} from "@/types/server";

/** What can be set for a server. The server form and the AI assistant share it. */
export interface ServerSettings {
  name: string;
  environment: ServerEnvironment;
  color: string;
  protocol: ServerProtocol;
  host: string;
  port: number;
  username: string;
  authType: AuthType;
  password: string;
  pemKeyId: string | null;
  pemFilePath: string;
  passphrase: string;
  initialDirectory: string;
  projectId: string | null;
  credentialId: string | null;
}

export function initialSettings(
  server: ServerCredentialRow | null,
  projectId: string | null,
): ServerSettings {
  return {
    name: server?.name ?? "",
    environment: (server?.environment as ServerEnvironment) ?? "development",
    color: server ? (server.color ?? "#6b7280") : "#3b82f6",
    protocol: (server?.protocol as ServerProtocol) ?? "ssh",
    host: server?.host ?? "",
    port: server?.port ?? DEFAULT_PORTS.ssh,
    username: server?.username ?? "",
    authType: (server?.auth_type as AuthType) ?? "password",
    password: "",
    pemKeyId: server?.pem_key_id ?? null,
    pemFilePath: server?.pem_file_path ?? "",
    passphrase: "",
    initialDirectory: server?.initial_directory ?? "/",
    projectId: server ? server.project_id : projectId,
    credentialId: server?.credential_id ?? null,
  };
}

/** What else changes along with the protocol. */
export function protocolChange(
  settings: ServerSettings,
  protocol: ServerProtocol,
): Partial<ServerSettings> {
  return {
    protocol,
    // Keep a port the user chose
    ...(settings.port === DEFAULT_PORTS[settings.protocol] && { port: DEFAULT_PORTS[protocol] }),
    ...(protocol !== "ssh" && { authType: "password" as const }),
  };
}

/** What is missing to connect, or null. */
export function findProblem(settings: ServerSettings): string | null {
  if (!settings.host.trim()) return "Enter a host.";
  if (!Number.isInteger(settings.port) || settings.port < 1 || settings.port > 65535) {
    return "Enter a port from 1 to 65535.";
  }
  if (!settings.username.trim()) return "Enter a username.";
  switch (settings.authType) {
    case "pem_file":
    case "pem_passphrase":
      return settings.pemFilePath ? null : "Choose a PEM key file.";
    case "pem_saved":
      return settings.pemKeyId ? null : "Choose a saved PEM key.";
    case "credential":
      return settings.credentialId ? null : "Choose a credential.";
    default:
      return null;
  }
}

/** The settings as columns of the server row. Passwords go to the keychain. */
export function toServerRow(settings: ServerSettings) {
  const { authType } = settings;
  return {
    project_id: settings.projectId,
    name: settings.name.trim(),
    environment: settings.environment,
    color: settings.color,
    protocol: settings.protocol,
    host: settings.host.trim(),
    port: settings.port,
    username: settings.username.trim(),
    auth_type: authType,
    pem_key_id: authType === "pem_saved" ? settings.pemKeyId : null,
    pem_file_path:
      authType === "pem_file" || authType === "pem_passphrase" ? settings.pemFilePath : null,
    credential_id: authType === "credential" ? settings.credentialId : null,
    initial_directory: settings.initialDirectory.trim() || "/",
  };
}

/** Put a typed password or passphrase in the keychain. An empty one keeps what is saved. */
export async function storeServerSecret(
  serverId: string,
  { authType, password, passphrase }: Pick<ServerSettings, "authType" | "password" | "passphrase">,
): Promise<void> {
  if (password && authType === "password") {
    await invoke("save_server_password", { serverId, password });
  }
  if (passphrase && authType === "pem_passphrase") {
    await invoke("save_server_passphrase", { serverId, passphrase });
  }
}

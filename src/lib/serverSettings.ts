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

export type SettingsProblems = Partial<Record<keyof ServerSettings, string>>;

/** What is missing or wrong, by field and in their order in the form. */
export function findProblems(settings: ServerSettings): SettingsProblems {
  const { name, host, port, username, authType } = settings;
  const problems: SettingsProblems = {};
  if (!name.trim()) problems.name = "Enter a name";
  if (!host.trim()) problems.host = "Enter the address of the server";
  if (!Number.isInteger(port) || port < 1 || port > 65535) problems.port = "Enter 1 to 65535";
  if (!username.trim()) problems.username = "Enter a user name";
  if ((authType === "pem_file" || authType === "pem_passphrase") && !settings.pemFilePath) {
    problems.pemFilePath = "Choose a key file";
  }
  if (authType === "pem_saved" && !settings.pemKeyId) problems.pemKeyId = "Choose a saved key";
  if (authType === "credential" && !settings.credentialId) problems.credentialId = "Choose a credential";
  return problems;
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

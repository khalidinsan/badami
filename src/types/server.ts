export type ServerProtocol = "ssh" | "ftp" | "ftps";
export type ServerEnvironment = "production" | "staging" | "development" | "other";
export type AuthType = "password" | "pem_file" | "pem_saved" | "pem_passphrase" | "credential";

export interface ServerCredential {
  id: string;
  project_id: string | null;
  name: string;
  environment: ServerEnvironment;
  color: string;
  protocol: ServerProtocol;
  host: string;
  port: number;
  username: string;
  auth_type: AuthType;
  pem_key_id: string | null;
  pem_file_path: string | null;
  credential_id: string | null;
  initial_directory: string;
  notes_content: string | null;
  last_connected_at: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface PemKey {
  id: string;
  alias: string;
  encrypted_data: number[]; // BLOB
  iv: number[]; // BLOB
  comment: string | null;
  fingerprint: string | null;
  created_at: string;
}

export interface FileBookmark {
  id: string;
  server_id: string;
  name: string;
  remote_path: string;
  sort_order: number;
  created_at: string;
}

export interface TransferHistoryEntry {
  id: string;
  server_id: string;
  direction: "upload" | "download";
  local_path: string;
  remote_path: string;
  file_size: number | null;
  status: "completed" | "failed" | "cancelled";
  error_message: string | null;
  transferred_at: string;
}

export type FileKind = "file" | "directory" | "symlink";

export interface FileEntry {
  name: string;
  path: string;
  size: number;
  size_formatted: string;
  kind: FileKind;
  permissions: string;
  /** Permission bits, such as 0o755. Null when the server doesn't tell. */
  mode: number | null;
  /** Name when the server tells it, else the numeric id. Empty when unknown. */
  owner: string;
  group: string;
  /** Seconds since 1970, 0 when unknown */
  modified: number;
  modified_at: string;
  is_hidden: boolean;
}

/** What to do with names that are taken. "fail" changes nothing and rejects with the names. */
export type FileConflict = "fail" | "replace" | "skip" | "keepBoth";

/** Long work that the server does by itself. */
export type FileTask =
  | { kind: "copy" | "move"; paths: string[]; toDir: string; conflict: FileConflict }
  | { kind: "delete"; paths: string[] }
  /** The name of the archive decides the format */
  | { kind: "compress"; paths: string[]; archive: string }
  /** Creates `toDir` when it's missing. "replace" merges folders. */
  | { kind: "extract"; archive: string; toDir: string; conflict: "fail" | "replace" }
  | {
      kind: "permissions";
      paths: string[];
      mode?: number;
      owner?: string;
      group?: string;
      recursive: boolean;
    }
  | { kind: "downloadUrl"; url: string; toDir: string; name?: string; replace: boolean };

export interface FileTaskResult {
  created: string[];
  /** Names that were taken, or links that were left out */
  skipped: string[];
}

export interface FileMeasure {
  path: string;
  size: number;
  files: number;
  folders: number;
  /** What couldn't be read, so it isn't counted */
  skipped: number;
}

export interface FileDetails {
  path: string;
  kind: string;
  linkTarget: string | null;
  /** What a link leads to. Null when it leads nowhere. */
  targetKind: string | null;
  realPath: string | null;
  size: number;
  mode: number | null;
  owner: string;
  group: string;
  uid: number | null;
  gid: number | null;
  modified: number;
  accessed: number;
}

export interface ContentMatch {
  path: string;
  line: number;
  text: string;
}

export const ENVIRONMENT_COLORS: Record<ServerEnvironment, string> = {
  production: "#ef4444",
  staging: "#f59e0b",
  development: "#22c55e",
  other: "#6b7280",
};

export const ENVIRONMENT_LABELS: Record<ServerEnvironment, string> = {
  production: "Production",
  staging: "Staging",
  development: "Development",
  other: "Other",
};

export const DEFAULT_PORTS: Record<ServerProtocol, number> = {
  ssh: 22,
  ftp: 21,
  ftps: 21,
};

export interface SavedCommand {
  id: string;
  server_id: string | null;
  project_id: string | null;
  name: string;
  command: string;
  description: string | null;
  tags: string[];
  sort_order: number;
  created_at: string;
  updated_at: string;
}

import type { ColumnType, Insertable, Selectable, Updateable } from "kysely";
import type { ItemUrl } from "@/types/credential";

export interface Database {
  projects: ProjectTable;
  pages: PageTable;
  tasks: TaskTable;
  labels: LabelTable;
  task_labels: TaskLabelTable;
  pomodoro_sessions: PomodoroSessionTable;
  settings: SettingTable;
  /** Never synced */
  device_settings: SettingTable;
  project_categories: ProjectCategoryTable;
  server_credentials: ServerCredentialTable;
  pem_keys: PemKeyTable;
  file_bookmarks: FileBookmarkTable;
  transfer_history: TransferHistoryTable;
  credentials: CredentialTable;
  vault_config: VaultConfigTable;
  api_collections: ApiCollectionTable;
  api_folders: ApiFolderTable;
  api_requests: ApiRequestTable;
  api_environments: ApiEnvironmentTable;
  api_env_variables: ApiEnvVariableTable;
  api_history: ApiHistoryTable;
  api_collection_variables: ApiCollectionVariableTable;
  reminders: ReminderTable;
  saved_commands: SavedCommandTable;
  db_connections: DbConnectionTable;
  db_saved_queries: DbSavedQueryTable;
  db_saved_query_folders: DbSavedQueryFolderTable;
  db_query_history: DbQueryHistoryTable;
  db_er_layouts: DbErLayoutTable;
  ai_conversations: AiConversationTable;
  ai_messages: AiMessageTable;
  notifications: NotificationTable;
  shelf_items: ShelfItemTable;
  local_dev_settings: LocalDevSettingTable;
  local_dev_binaries: LocalDevBinaryTable;
  local_dev_services: LocalDevServiceTable;
  local_dev_park_paths: LocalDevParkPathTable;
  local_dev_sites: LocalDevSiteTable;
  local_dev_events: LocalDevEventTable;
}

export interface ProjectTable {
  id: string;
  name: string;
  description: ColumnType<string | null, string | null, string | null>;
  content: ColumnType<string | null, string | null, string | null>;
  icon: ColumnType<string | null, string | null, string | null>;
  color: ColumnType<string | null, string | null, string | null>;
  category: ColumnType<string | null, string | null, string | null>;
  status: ColumnType<string, string | undefined, string>;
  sort_order: ColumnType<number, number | undefined, number>;
  created_at: string;
  updated_at: string;
}

export interface PageTable {
  id: string;
  project_id: string;
  title: string;
  category: ColumnType<string | null, string | null, string | null>;
  content: ColumnType<string | null, string | null, string | null>;
  sort_order: ColumnType<number, number | undefined, number>;
  created_at: string;
  updated_at: string;
}

export interface TaskTable {
  id: string;
  parent_id: ColumnType<string | null, string | null, string | null>;
  project_id: ColumnType<string | null, string | null, string | null>;
  title: string;
  content: ColumnType<string | null, string | null, string | null>;
  status: ColumnType<string, string | undefined, string>;
  priority: ColumnType<string, string | undefined, string>;
  due_date: ColumnType<string | null, string | null, string | null>;
  due_time: ColumnType<string | null, string | null, string | null>;
  estimated_min: ColumnType<number | null, number | null, number | null>;
  sort_order: ColumnType<number, number | undefined, number>;
  depth: ColumnType<number, number | undefined, number>;
  is_starred: ColumnType<number, number | undefined, number>;
  recurrence_rule: ColumnType<string | null, string | null, string | null>;
  recurrence_parent_id: ColumnType<string | null, string | null, string | null>;
  created_at: string;
  updated_at: string;
  completed_at: ColumnType<string | null, string | null, string | null>;
}

export interface LabelTable {
  id: string;
  name: string;
  color: ColumnType<string, string | undefined, string>;
}

export interface TaskLabelTable {
  task_id: string;
  label_id: string;
}

export interface PomodoroSessionTable {
  id: string;
  task_id: ColumnType<string | null, string | null, string | null>;
  duration_min: ColumnType<number, number | undefined, number>;
  break_min: ColumnType<number, number | undefined, number>;
  started_at: string;
  ended_at: ColumnType<string | null, string | null, string | null>;
  completed: ColumnType<number, number | undefined, number>;
}

export interface SettingTable {
  key: string;
  value: string;
}

export interface ProjectCategoryTable {
  id: string;
  name: string;
  sort_order: ColumnType<number, number | undefined, number>;
}

export type ProjectCategoryRow = Selectable<ProjectCategoryTable>;

export type NewProject = Insertable<ProjectTable>;
export type ProjectUpdate = Updateable<ProjectTable>;
export type ProjectRow = Selectable<ProjectTable>;

export interface ShelfItemTable {
  id: string;
  title: string;
  /** Note under the title, as BlockNote JSON */
  content: ColumnType<string | null, string | null, string | null>;
  url: ColumnType<string | null, string | null, string | null>;
  /** JSON of `StoredFile[]` */
  files: ColumnType<string, string | undefined, string>;
  /** typed | pasted | dropped */
  source: ColumnType<string, string | undefined, string>;
  created_at: string;
  updated_at: string;
}
export type ShelfItemRow = Selectable<ShelfItemTable>;

export type NewPage = Insertable<PageTable>;
export type PageUpdate = Updateable<PageTable>;
export type PageRow = Selectable<PageTable>;

export type NewTask = Insertable<TaskTable>;
export type TaskUpdate = Updateable<TaskTable>;
export type TaskRow = Selectable<TaskTable>;

export type NewLabel = Insertable<LabelTable>;
export type LabelRow = Selectable<LabelTable>;

export type NewPomodoroSession = Insertable<PomodoroSessionTable>;
export type PomodoroSessionRow = Selectable<PomodoroSessionTable>;

export interface ServerCredentialTable {
  id: string;
  project_id: ColumnType<string | null, string | null, string | null>;
  name: string;
  environment: ColumnType<string, string | undefined, string>;
  color: ColumnType<string | null, string | null, string | null>;
  protocol: string;
  host: string;
  port: number;
  username: string;
  auth_type: string;
  pem_key_id: ColumnType<string | null, string | null, string | null>;
  pem_file_path: ColumnType<string | null, string | null, string | null>;
  credential_id: ColumnType<string | null, string | null, string | null>;
  initial_directory: ColumnType<string, string | undefined, string>;
  notes_content: ColumnType<string | null, string | null, string | null>;
  last_connected_at: ColumnType<string | null, string | null, string | null>;
  sort_order: ColumnType<number, number | undefined, number>;
  created_at: string;
  updated_at: string;
}

export interface PemKeyTable {
  id: string;
  alias: string;
  encrypted_data: unknown; // BLOB
  iv: unknown; // BLOB
  comment: ColumnType<string | null, string | null, string | null>;
  fingerprint: ColumnType<string | null, string | null, string | null>;
  created_at: string;
}

export interface FileBookmarkTable {
  id: string;
  server_id: string;
  name: string;
  remote_path: string;
  sort_order: ColumnType<number, number | undefined, number>;
  created_at: string;
}

export interface TransferHistoryTable {
  id: string;
  server_id: string;
  direction: string;
  local_path: string;
  remote_path: string;
  file_size: ColumnType<number | null, number | null, number | null>;
  status: string;
  error_message: ColumnType<string | null, string | null, string | null>;
  transferred_at: string;
}

export type NewServerCredential = Insertable<ServerCredentialTable>;
export type ServerCredentialUpdate = Updateable<ServerCredentialTable>;
export type ServerCredentialRow = Selectable<ServerCredentialTable>;

export type PemKeyRow = Selectable<PemKeyTable>;
export type FileBookmarkRow = Selectable<FileBookmarkTable>;
export type TransferHistoryRow = Selectable<TransferHistoryTable>;

// ─── Credential Manager (Phase 10) ─────────────────────────────────

export interface CredentialTable {
  id: string;
  project_id: ColumnType<string | null, string | null, string | null>;
  type: string;
  name: string;
  username: ColumnType<string | null, string | null, string | null>;
  url: ColumnType<string | null, string | null, string | null>;
  service_name: ColumnType<string | null, string | null, string | null>;
  environment: ColumnType<string, string | undefined, string>;
  tags: ColumnType<string | null, string | null, string | null>;
  expires_at: ColumnType<string | null, string | null, string | null>;
  has_totp: ColumnType<number, number | undefined, number>;
  notes: ColumnType<string | null, string | null, string | null>;
  sort_order: ColumnType<number, number | undefined, number>;
  favorite: ColumnType<number, number | undefined, number>;
  deleted_at: ColumnType<string | null, string | null | undefined, string | null>;
  last_used_at: ColumnType<string | null, string | null | undefined, string | null>;
  created_at: string;
  updated_at: string;
}

export interface VaultConfigTable {
  id: string;
  has_master_password: ColumnType<number, number | undefined, number>;
  password_hint: ColumnType<string | null, string | null, string | null>;
  argon2_salt: ColumnType<unknown | null, unknown | null, unknown | null>;
  verifier: ColumnType<unknown | null, unknown | null | undefined, unknown | null>;
  verifier_iv: ColumnType<unknown | null, unknown | null | undefined, unknown | null>;
  verifier_salt: ColumnType<unknown | null, unknown | null | undefined, unknown | null>;
  /** 0 locks only when the app closes */
  auto_lock_minutes: ColumnType<number, number | undefined, number>;
  lock_on_sleep: ColumnType<number, number | undefined, number>;
  created_at: string;
  updated_at: string;
}

export type NewCredential = Insertable<CredentialTable>;
export type CredentialUpdate = Updateable<CredentialTable>;
/**
 * An item from `vault_list` or `credential_get`. The columns of the table itself are
 * empty while a master password is set, so never select them with SQL.
 */
export type CredentialRow = Selectable<CredentialTable> & {
  /** With `url` as the first */
  urls: ItemUrl[];
  /** Its stored data was changed by something else than this vault, so none of it is used */
  damaged: boolean;
};

// Parts of an item from `credential_get`. A `secret` is an encrypted value that only
// `credential_decrypt_field` can read, and only for the place it belongs to.

export interface CredentialFieldRow {
  id: string;
  credential_id: string;
  field_key: string;
  field_label: string;
  /** Also set for a plain field whose value can't be read. When null, `plain_value` counts. */
  secret: string | null;
  plain_value: string | null;
  is_sensitive: number;
  field_order: number;
}

export interface CredentialTotpRow {
  id: string;
  credential_id: string;
  secret: string | null;
  digits: number | null;
  period_seconds: number | null;
  algorithm: string | null;
}

export interface CredentialEnvVarRow {
  id: string;
  credential_id: string;
  var_key: string;
  secret: string | null;
  var_order: number;
}

export type VaultConfigRow = Selectable<VaultConfigTable>;

// ─── REST API Tool (Phase 11) ───────────────────────────────────────

export interface ApiCollectionTable {
  id: string;
  project_id: ColumnType<string | null, string | null, string | null>;
  name: string;
  description: ColumnType<string | null, string | null, string | null>;
  sort_order: ColumnType<number, number | undefined, number>;
  created_at: string;
  updated_at: string;
}

export interface ApiFolderTable {
  id: string;
  collection_id: string;
  name: string;
  sort_order: ColumnType<number, number | undefined, number>;
}

export interface ApiRequestTable {
  id: string;
  collection_id: string;
  folder_id: ColumnType<string | null, string | null, string | null>;
  name: string;
  method: ColumnType<string, string | undefined, string>;
  url: ColumnType<string, string | undefined, string>;
  headers: ColumnType<string | null, string | null, string | null>;
  params: ColumnType<string | null, string | null, string | null>;
  body_type: ColumnType<string, string | undefined, string>;
  body_content: ColumnType<string | null, string | null, string | null>;
  auth_type: ColumnType<string, string | undefined, string>;
  auth_config: ColumnType<string | null, string | null, string | null>;
  description: ColumnType<string | null, string | null, string | null>;
  sort_order: ColumnType<number, number | undefined, number>;
  created_at: string;
  updated_at: string;
}

export interface ApiEnvironmentTable {
  id: string;
  collection_id: string;
  name: string;
  is_active: ColumnType<number, number | undefined, number>;
  sort_order: ColumnType<number, number | undefined, number>;
  created_at: string;
  updated_at: string;
}

export interface ApiEnvVariableTable {
  id: string;
  environment_id: string;
  var_key: string;
  plain_value: ColumnType<string | null, string | null, string | null>;
  credential_id: ColumnType<string | null, string | null, string | null>;
  credential_field: ColumnType<string | null, string | null, string | null>;
  is_secret: ColumnType<number, number | undefined, number>;
  enabled: ColumnType<number, number | undefined, number>;
}

export interface ApiHistoryTable {
  id: string;
  request_id: ColumnType<string | null, string | null, string | null>;
  collection_id: ColumnType<string | null, string | null, string | null>;
  method: string;
  url: string;
  request_headers: ColumnType<string | null, string | null, string | null>;
  request_body: ColumnType<string | null, string | null, string | null>;
  params: ColumnType<string | null, string | null | undefined, string | null>;
  body_type: ColumnType<string | null, string | null | undefined, string | null>;
  auth_type: ColumnType<string | null, string | null, string | null>;
  status_code: ColumnType<number | null, number | null, number | null>;
  response_headers: ColumnType<string | null, string | null, string | null>;
  response_body: ColumnType<string | null, string | null, string | null>;
  response_size: ColumnType<number | null, number | null, number | null>;
  elapsed_ms: ColumnType<number | null, number | null, number | null>;
  sent_at: string;
}

export type ApiCollectionRow = Selectable<ApiCollectionTable>;
export type ApiFolderRow = Selectable<ApiFolderTable>;
export type ApiRequestRow = Selectable<ApiRequestTable>;
export type ApiEnvironmentRow = Selectable<ApiEnvironmentTable>;
export type ApiEnvVariableRow = Selectable<ApiEnvVariableTable>;
export interface ApiCollectionVariableTable {
  id: string;
  collection_id: string;
  var_key: string;
  plain_value: ColumnType<string | null, string | null, string | null>;
  credential_id: ColumnType<string | null, string | null, string | null>;
  credential_field: ColumnType<string | null, string | null, string | null>;
  is_secret: ColumnType<number, number | undefined, number>;
  enabled: ColumnType<number, number | undefined, number>;
}

export type ApiHistoryRow = Selectable<ApiHistoryTable>;
export type ApiCollectionVariableRow = Selectable<ApiCollectionVariableTable>;

// ─── Reminders (Phase 13.4) ─────────────────────────────────────────

export interface ReminderTable {
  id: string;
  task_id: string;
  remind_at: string;
  is_sent: ColumnType<number, number | undefined, number>;
  created_at: string;
}

export type ReminderRow = Selectable<ReminderTable>;

// ─── Saved Commands (Phase 16) ──────────────────────────────────────

export interface SavedCommandTable {
  id: string;
  server_id: ColumnType<string | null, string | null, string | null>;
  project_id: ColumnType<string | null, string | null, string | null>;
  name: string;
  command: string;
  description: ColumnType<string | null, string | null, string | null>;
  tags: ColumnType<string | null, string | null, string | null>;
  sort_order: ColumnType<number, number | undefined, number>;
  created_at: string;
  updated_at: string;
}

export type SavedCommandRow = Selectable<SavedCommandTable>;

// ─── Database Client (Phase 17) ─────────────────────────────────────

export interface DbConnectionTable {
  id: string;
  project_id: ColumnType<string | null, string | null, string | null>;
  name: string;
  engine: string;
  host: ColumnType<string | null, string | null, string | null>;
  port: ColumnType<number | null, number | null, number | null>;
  database_name: ColumnType<string | null, string | null, string | null>;
  username: ColumnType<string | null, string | null, string | null>;
  credential_id: ColumnType<string | null, string | null, string | null>;
  credential_field: ColumnType<string | null, string | null, string | null>;
  use_ssh_tunnel: ColumnType<number, number | undefined, number>;
  ssh_server_id: ColumnType<string | null, string | null, string | null>;
  ssh_local_port: ColumnType<number | null, number | null, number | null>;
  use_ssl: ColumnType<number, number | undefined, number>;
  ssl_mode: ColumnType<string, string | undefined, string>;
  ssl_ca_path: ColumnType<string | null, string | null, string | null>;
  ssl_cert_path: ColumnType<string | null, string | null, string | null>;
  ssl_key_path: ColumnType<string | null, string | null, string | null>;
  sqlite_file_path: ColumnType<string | null, string | null, string | null>;
  color: ColumnType<string, string | undefined, string>;
  last_connected_at: ColumnType<string | null, string | null, string | null>;
  sort_order: ColumnType<number, number | undefined, number>;
  created_at: string;
  updated_at: string;
}

export interface DbSavedQueryTable {
  id: string;
  connection_id: ColumnType<string | null, string | null, string | null>;
  folder_id: ColumnType<string | null, string | null, string | null>;
  name: string;
  description: ColumnType<string | null, string | null, string | null>;
  sql_content: string;
  tags: ColumnType<string | null, string | null, string | null>;
  sort_order: ColumnType<number, number | undefined, number>;
  created_at: string;
  updated_at: string;
}

export interface DbSavedQueryFolderTable {
  id: string;
  name: string;
  sort_order: ColumnType<number, number | undefined, number>;
}

export interface DbQueryHistoryTable {
  id: string;
  connection_id: ColumnType<string | null, string | null, string | null>;
  database_name: ColumnType<string | null, string | null, string | null>;
  sql_content: string;
  status: string;
  error_message: ColumnType<string | null, string | null, string | null>;
  rows_affected: ColumnType<number | null, number | null, number | null>;
  duration_ms: ColumnType<number | null, number | null, number | null>;
  executed_at: string;
}

export interface DbErLayoutTable {
  id: string;
  connection_id: string;
  database_name: string;
  layout_data: string;
  updated_at: string;
}

export type NewDbConnection = Insertable<DbConnectionTable>;
export type DbConnectionUpdate = Updateable<DbConnectionTable>;
export type DbConnectionRow = Selectable<DbConnectionTable>;

export type NewDbSavedQuery = Insertable<DbSavedQueryTable>;
export type DbSavedQueryUpdate = Updateable<DbSavedQueryTable>;
export type DbSavedQueryRow = Selectable<DbSavedQueryTable>;

export type DbSavedQueryFolderRow = Selectable<DbSavedQueryFolderTable>;

export type DbQueryHistoryRow = Selectable<DbQueryHistoryTable>;

export type DbErLayoutRow = Selectable<DbErLayoutTable>;

// ─── AI Chat (Phase 18) ─────────────────────────────────────────────

export interface AiConversationTable {
  id: string;
  title: string;
  model: string;
  system_prompt: ColumnType<string | null, string | null, string | null>;
  created_at: string;
  updated_at: string;
}

export interface AiMessageTable {
  id: string;
  conversation_id: string;
  role: string;
  content: string;
  tool_calls: ColumnType<string | null, string | null, string | null>;
  tool_call_id: ColumnType<string | null, string | null, string | null>;
  tokens_used: ColumnType<number | null, number | null, number | null>;
  created_at: string;
}

export type AiConversationRow = Selectable<AiConversationTable>;
export type AiMessageRow = Selectable<AiMessageTable>;

// ─── Notifications (Phase 20) ───────────────────────────────────────

export interface NotificationTable {
  id: string;
  type: string;
  title: string;
  body: ColumnType<string | null, string | null, string | null>;
  ref_id: ColumnType<string | null, string | null, string | null>;
  read: ColumnType<number, number | undefined, number>;
  created_at: string;
}

export interface NotificationRow {
  id: string;
  type: string;
  title: string;
  body: string | null;
  ref_id: string | null;
  read: number;
  created_at: string;
}

// ─── Local Dev Module (Phase 21) ────────────────────────────────────

export interface LocalDevSettingTable {
  key: string;
  value: string;
}

export interface LocalDevBinaryTable {
  id: string;
  role: string;
  version: ColumnType<string | null, string | null, string | null>;
  path: string;
  source: string;
  arch: ColumnType<string | null, string | null, string | null>;
  is_selected: ColumnType<number, number | undefined, number>;
  meta_json: ColumnType<string | null, string | null, string | null>;
  created_at: string;
  updated_at: string;
}

export interface LocalDevServiceTable {
  id: string;
  kind: string;
  display_name: string;
  enabled: ColumnType<number, number | undefined, number>;
  auto_start: ColumnType<number, number | undefined, number>;
  auto_restart: ColumnType<number, number | undefined, number>;
  binary_id: ColumnType<string | null, string | null, string | null>;
  config_path: ColumnType<string | null, string | null, string | null>;
  pid_file: ColumnType<string | null, string | null, string | null>;
  log_file: ColumnType<string | null, string | null, string | null>;
  data_dir: ColumnType<string | null, string | null, string | null>;
  port: ColumnType<number | null, number | null, number | null>;
  socket_path: ColumnType<string | null, string | null, string | null>;
  extra_json: ColumnType<string | null, string | null, string | null>;
  last_status: ColumnType<string | null, string | null, string | null>;
  last_error: ColumnType<string | null, string | null, string | null>;
  last_started_at: ColumnType<string | null, string | null, string | null>;
  updated_at: string;
}

export interface LocalDevParkPathTable {
  id: string;
  path: string;
  sort_order: ColumnType<number, number | undefined, number>;
  created_at: string;
}

export interface LocalDevSiteTable {
  id: string;
  name: string;
  tld: ColumnType<string, string | undefined, string>;
  path: string;
  kind: string;
  php_version: ColumnType<string | null, string | null, string | null>;
  secured: ColumnType<number, number | undefined, number>;
  project_id: ColumnType<string | null, string | null, string | null>;
  driver: ColumnType<string | null, string | null, string | null>;
  notes: ColumnType<string | null, string | null, string | null>;
  sort_order: ColumnType<number, number | undefined, number>;
  created_at: string;
  updated_at: string;
}

export interface LocalDevEventTable {
  id: string;
  service_id: ColumnType<string | null, string | null, string | null>;
  level: string;
  message: string;
  created_at: string;
}

export type LocalDevSettingRow = Selectable<LocalDevSettingTable>;
export type LocalDevBinaryRow = Selectable<LocalDevBinaryTable>;
export type LocalDevServiceRow = Selectable<LocalDevServiceTable>;
export type LocalDevParkPathRow = Selectable<LocalDevParkPathTable>;
export type LocalDevSiteRow = Selectable<LocalDevSiteTable>;
export type LocalDevEventRow = Selectable<LocalDevEventTable>;

export type NewLocalDevBinary = Insertable<LocalDevBinaryTable>;
export type LocalDevBinaryUpdate = Updateable<LocalDevBinaryTable>;
export type NewLocalDevService = Insertable<LocalDevServiceTable>;
export type LocalDevServiceUpdate = Updateable<LocalDevServiceTable>;
export type NewLocalDevSite = Insertable<LocalDevSiteTable>;
export type LocalDevSiteUpdate = Updateable<LocalDevSiteTable>;
export type NewLocalDevParkPath = Insertable<LocalDevParkPathTable>;
export type LocalDevParkPathUpdate = Updateable<LocalDevParkPathTable>;
export type NewLocalDevEvent = Insertable<LocalDevEventTable>;
export type LocalDevEventUpdate = Updateable<LocalDevEventTable>;

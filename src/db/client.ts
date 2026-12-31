import { invoke } from "@tauri-apps/api/core";
import { Kysely } from "kysely";
import type { Database as DatabaseSchema } from "@/types/db";
import { LibsqlDialect } from "./libsql-dialect";
import migrationSql from "./migrations/001_initial.sql?raw";
import migration002 from "./migrations/002_project_content.sql?raw";
import migration003 from "./migrations/003_remove_daily_plans.sql?raw";
import migration004 from "./migrations/004_project_category.sql?raw";
import migration005 from "./migrations/005_project_categories.sql?raw";
import migration006 from "./migrations/006_server_module.sql?raw";
import migration007 from "./migrations/007_server_optional_project.sql?raw";
import migration008 from "./migrations/008_credential_module.sql?raw";
import migration009 from "./migrations/009_api_module.sql?raw";
import migration010 from "./migrations/010_collection_variables.sql?raw";
import migration011 from "./migrations/011_starred_tasks.sql?raw";
import migration012 from "./migrations/012_due_time.sql?raw";
import migration013 from "./migrations/013_recurring_tasks.sql?raw";
import migration014 from "./migrations/014_reminders.sql?raw";
import migration015 from "./migrations/015_sync_settings.sql?raw";
import migration016 from "./migrations/016_server_enhancement.sql?raw";
import migration017 from "./migrations/017_db_client_module.sql?raw";
import migration018 from "./migrations/018_ai_chat.sql?raw";
import migration019 from "./migrations/019_remove_daily_plan_fk.sql?raw";
import migration020 from "./migrations/020_notifications.sql?raw";
import migration021 from "./migrations/021_local_dev_module.sql?raw";
import migration022 from "./migrations/022_local_dev_tls.sql?raw";
import migration023 from "./migrations/023_vault_verifier.sql?raw";
import migration024 from "./migrations/024_api_history_request.sql?raw";
import migration025 from "./migrations/025_device_settings.sql?raw";
import migration026 from "./migrations/026_rebuild_pomodoro_sessions.sql?raw";
import migration027 from "./migrations/027_vault_v2.sql?raw";
import migration028 from "./migrations/028_shelf.sql?raw";

/** How sync is doing. Also the payload of the "sync-status-changed" event. */
export interface SyncStatusReport {
  status: "disabled" | "pending" | "syncing" | "synced" | "offline" | "error";
  last_synced_at: string | null;
  duration_ms: number | null;
  error: string | null;
  /** The active database has other data now, so open screens are out of date */
  changed: boolean;
}

export interface SyncInfo extends SyncStatusReport {
  /** Sync is set up on this device, even when the server can't be reached */
  enabled: boolean;
  /** Showing the local copy from before sync, because the synced data is not here yet */
  read_only: boolean;
  url: string;
  interval_minutes: number;
  sync_db_size: number;
}

export interface DbInitResult {
  sync: SyncInfo;
  /** The database opened, but something needs attention */
  warning: string | null;
}

export async function initDatabase(): Promise<DbInitResult> {
  const migrations = [
    migrationSql,
    migration002,
    migration003,
    migration004,
    migration005,
    migration006,
    migration007,
    migration008,
    migration009,
    migration010,
    migration011,
    migration012,
    migration013,
    migration014,
    migration015,
    migration016,
    migration017,
    migration018,
    migration019,
    migration020,
    migration021,
    migration022,
    migration023,
    migration024,
    migration025,
    migration026,
    migration027,
    migration028,
  ];

  return await invoke<DbInitResult>("db_init", { migrations });
}

export const db = new Kysely<DatabaseSchema>({
  dialect: LibsqlDialect,
});

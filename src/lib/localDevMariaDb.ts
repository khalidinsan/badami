/**
 * Register local MariaDB as a Badami Database connection.
 *
 * Password model (design KD17):
 * - `db_connections` has **no password column**
 * - Passwords live only in OS keychain via `save_db_password`
 * - Probe empty root password first; only call `save_db_password` when non-empty
 * - Never touches an existing user datadir
 */

import { invoke } from "@tauri-apps/api/core";
import {
  createConnection,
  getConnectionById,
  getConnections,
  updateConnection,
} from "@/db/queries/dbClient";
import {
  getLocalDevSetting,
  setLocalDevSetting,
} from "@/db/queries/localDev";
import {
  LOCAL_DEV_MARIADB_CONNECTION_NAME,
  type MariadbAuthProbe,
  type MariadbAuthProbeRequest,
  type RegisterMariaDbResult,
} from "@/types/localDev";
import type { DbConnectionRow } from "@/types/db";
import { emitDataChanged } from "@/lib/dataEvents";

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 3306;
const DEFAULT_USER = "root";
const CONNECTION_COLOR = "#10b981";

interface TestResult {
  success: boolean;
  message: string;
  latency_ms: number;
}

export async function probeMariaDbAuth(
  request: MariadbAuthProbeRequest = {},
): Promise<MariadbAuthProbe> {
  return invoke<MariadbAuthProbe>("ld_probe_mariadb_auth", {
    request: {
      host: request.host ?? DEFAULT_HOST,
      port: request.port ?? DEFAULT_PORT,
      username: request.username ?? DEFAULT_USER,
      password: request.password ?? "",
      socket: request.socket ?? null,
      skip_live: request.skip_live ?? null,
    },
  });
}

/** Also used as a secondary probe path matching the Database module. */
export async function testMariaDbConnection(password = ""): Promise<TestResult> {
  return invoke<TestResult>("dbc_test_connection", {
    params: {
      connection_id: "local-dev-mariadb-probe",
      engine: "mariadb",
      host: DEFAULT_HOST,
      port: DEFAULT_PORT,
      database_name: null,
      username: DEFAULT_USER,
      password: password || null,
      sqlite_file_path: null,
      use_ssl: false,
      ssl_mode: "prefer",
      ssl_ca_path: null,
    },
  });
}

/**
 * The connection an earlier registration made. Never one the user saved, even
 * when it points at the same server.
 */
async function findRegisteredConnection(): Promise<DbConnectionRow | undefined> {
  const storedId = await getLocalDevSetting("mariadb_connection_id");
  const byId = storedId ? await getConnectionById(storedId) : undefined;
  return (
    byId ??
    (await getConnections()).find(
      (c) => c.name === LOCAL_DEV_MARIADB_CONNECTION_NAME && c.engine === "mariadb",
    )
  );
}

/**
 * Probe auth → upsert `db_connections` card → conditional keychain save →
 * store id in `local_dev_settings.mariadb_connection_id`.
 *
 * Does **not** open the Database workspace (caller may navigate).
 */
export async function registerLocalMariaDbConnection(
  password = "",
): Promise<RegisterMariaDbResult> {
  // 1. Prefer Rust probe (TCP/socket + empty-password auth); fall back to dbc_test.
  let probeOk = false;
  let needsPassword = false;
  let probeMessage = "";

  try {
    const probe = await probeMariaDbAuth({ password });
    probeOk = probe.ok;
    needsPassword = probe.needs_password;
    probeMessage = probe.message;
  } catch {
    // Rust command may be unavailable in web-only; use dbc_test_connection.
    try {
      const test = await testMariaDbConnection(password);
      probeOk = test.success;
      probeMessage = test.message;
      if (!test.success && !password) {
        const lower = test.message.toLowerCase();
        needsPassword =
          lower.includes("access denied") ||
          lower.includes("password") ||
          lower.includes("1045");
      }
    } catch (err) {
      return {
        connectionId: "",
        created: false,
        passwordSaved: false,
        needsPassword: false,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  if (!probeOk) {
    return {
      connectionId: "",
      created: false,
      passwordSaved: false,
      needsPassword,
      message: probeMessage || "Could not authenticate to MariaDB",
    };
  }

  // 2. Upsert connection (no password column)
  const existing = await findRegisteredConnection();
  let connection: DbConnectionRow;
  let created = false;

  if (existing) {
    // The name, colour, and default database are the user's to change.
    connection =
      (await updateConnection(existing.id, {
        engine: "mariadb",
        host: DEFAULT_HOST,
        port: DEFAULT_PORT,
        username: DEFAULT_USER,
      })) ?? existing;
  } else {
    connection = await createConnection({
      name: LOCAL_DEV_MARIADB_CONNECTION_NAME,
      engine: "mariadb",
      host: DEFAULT_HOST,
      port: DEFAULT_PORT,
      username: DEFAULT_USER,
      database_name: null,
      color: CONNECTION_COLOR,
    });
    created = true;
  }

  // 3. Persist the id first, so a failed keychain save does not orphan the row
  await setLocalDevSetting("mariadb_connection_id", connection.id);
  emitDataChanged("connections", connection.id);

  // 4. Keychain only when password is non-empty (empty root = leave keychain empty)
  let passwordSaved = false;
  if (password.length > 0) {
    await invoke("save_db_password", {
      connectionId: connection.id,
      password,
    });
    passwordSaved = true;
  }

  return {
    connectionId: connection.id,
    created,
    passwordSaved,
    needsPassword: false,
    message: created ? `Registered “${connection.name}”` : `Updated “${connection.name}”`,
  };
}

import { useCallback, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useDbStore } from "@/stores/dbStore";
import { resolveCredentialField } from "@/lib/credentialSecret";
import { resolveSshTunnel, type SshTunnelParams } from "@/lib/sshTunnel";
import type { DbConnectionRow } from "@/types/db";

interface ConnectParams {
  connection_id: string;
  engine: string;
  host?: string | null;
  port?: number | null;
  database_name?: string | null;
  username?: string | null;
  password?: string | null;
  sqlite_file_path?: string | null;
  use_ssl?: boolean;
  ssl_mode?: string;
  ssl_ca_path?: string | null;
  ssl_cert_path?: string | null;
  ssl_key_path?: string | null;
  ssh_tunnel?: SshTunnelParams | null;
}

interface TestResult {
  success: boolean;
  message: string;
  latency_ms: number;
}

export function useDbConnection() {
  const {
    connections,
    loading,
    activePoolIds,
    activeConnectionId,
    activeDatabase,
    loadConnections,
    loadConnectionsByProject,
    createConnection,
    updateConnection,
    deleteConnection,
    touchConnected,
    setActiveConnection,
    setActiveDatabase,
    markPoolConnected,
    markPoolDisconnected,
    setViewMode,
  } = useDbStore();

  const [connecting, setConnecting] = useState<string | null>(null);

  const connect = useCallback(
    async (conn: DbConnectionRow, password?: string) => {
      setConnecting(conn.id);
      try {
        const linkedPassword =
          conn.engine !== "sqlite" && conn.credential_id
            ? await resolveCredentialField(
                conn.credential_id,
                conn.credential_field ?? "password",
              )
            : null;
        const params: ConnectParams = {
          connection_id: conn.id,
          engine: conn.engine,
          host: conn.host,
          port: conn.port,
          database_name: conn.database_name,
          username: conn.username,
          password: password ?? linkedPassword,
          sqlite_file_path: conn.sqlite_file_path,
          use_ssl: conn.use_ssl === 1,
          ssl_mode: conn.ssl_mode,
          ssl_ca_path: conn.ssl_ca_path,
          ssl_cert_path: conn.ssl_cert_path,
          ssl_key_path: conn.ssl_key_path,
          ssh_tunnel:
            conn.engine !== "sqlite" && conn.use_ssh_tunnel === 1
              ? await resolveSshTunnel(conn.ssh_server_id, conn.ssh_local_port)
              : null,
        };

        const poolId = await invoke<string>("dbc_connect", { params });
        markPoolConnected(poolId);
        touchConnected(conn.id);
        setActiveConnection(conn.id);
        setViewMode("workspace");
        return poolId;
      } finally {
        setConnecting(null);
      }
    },
    [markPoolConnected, touchConnected, setActiveConnection, setViewMode],
  );

  const disconnect = useCallback(
    async (poolId: string) => {
      await invoke("dbc_disconnect", { poolId });
      markPoolDisconnected(poolId);
      if (activeConnectionId === poolId) {
        setActiveConnection(null);
        setViewMode("connections");
      }
    },
    [activeConnectionId, markPoolDisconnected, setActiveConnection, setViewMode],
  );

  const testConnection = useCallback(
    async (params: ConnectParams): Promise<TestResult> => {
      return invoke<TestResult>("dbc_test_connection", { params });
    },
    [],
  );

  const isConnected = useCallback(
    (connectionId: string) => activePoolIds.has(connectionId),
    [activePoolIds],
  );

  return {
    connections,
    loading,
    connecting,
    activeConnectionId,
    activeDatabase,
    connect,
    disconnect,
    testConnection,
    isConnected,
    loadConnections,
    loadConnectionsByProject,
    createConnection,
    updateConnection,
    deleteConnection,
    setActiveConnection,
    setActiveDatabase,
  };
}

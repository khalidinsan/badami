import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { getAllServers } from "@/db/queries/servers";
import { useDataChanged } from "@/lib/dataEvents";
import { DEFAULT_PORTS } from "@/lib/dbConnections";
import type { DbConnectionRow, ServerCredentialRow } from "@/types/db";

/** Saved servers by id, for connections that go through one. Empty until loaded. */
export function useServersById(): Map<string, ServerCredentialRow> {
  const [servers, setServers] = useState<Map<string, ServerCredentialRow>>(new Map());
  const load = useCallback(() => {
    getAllServers()
      .then((all) => setServers(new Map(all.map((s) => [s.id, s]))))
      .catch(console.error);
  }, []);
  useEffect(load, [load]);
  useDataChanged(["servers"], load);
  return servers;
}

/** The server that the SSH tunnel of a connection goes through */
export function tunnelServer(conn: DbConnectionRow, servers: Map<string, ServerCredentialRow>) {
  return conn.engine !== "sqlite" && conn.use_ssh_tunnel === 1 && conn.ssh_server_id
    ? servers.get(conn.ssh_server_id)
    : undefined;
}

/** Host and port, or the name of the file */
export function placeOf(conn: DbConnectionRow): string {
  if (conn.engine === "sqlite") {
    return conn.sqlite_file_path?.split(/[\\/]/).pop() || "No file chosen";
  }
  return `${conn.host || "localhost"}:${conn.port ?? DEFAULT_PORTS[conn.engine] ?? ""}`;
}

const ENVIRONMENTS: Record<string, { label: string; variant: "destructive" | "warning" | "success" }> = {
  production: { label: "Production", variant: "destructive" },
  staging: { label: "Staging", variant: "warning" },
  development: { label: "Development", variant: "success" },
};

/** The environment of the server that a connection goes through. Databases have none of their own. */
export function EnvironmentBadge({ server }: { server: ServerCredentialRow | undefined }) {
  const environment = server && ENVIRONMENTS[server.environment];
  if (!environment) return null;
  return (
    <Badge variant={environment.variant} title={`Environment of ${server.name}`}>
      {environment.label}
    </Badge>
  );
}

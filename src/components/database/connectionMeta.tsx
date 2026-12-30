import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Plate, type Tone } from "@/components/ui/plate";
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

const ENGINE_MARKS: Record<string, { mark: string; tone: Tone }> = {
  mysql: { mark: "My", tone: "blue" },
  mariadb: { mark: "Ma", tone: "warning" },
  postgresql: { mark: "Pg", tone: "success" },
  sqlite: { mark: "Lt", tone: "neutral" },
};

/** The two letters of an engine on their colour */
export function EnginePlate({ engine, size = "sm" }: { engine: string; size?: "sm" | "md" }) {
  const { mark, tone } = ENGINE_MARKS[engine] ?? { mark: "Db", tone: "neutral" };
  return (
    <Plate
      size={size}
      tone={tone}
      icon={<span className={size === "sm" ? "text-[11px] font-bold" : "text-[13px] font-bold"}>{mark}</span>}
    />
  );
}

const ENVIRONMENTS: Record<string, { label: string; variant: "destructive" | "warning" | "success" }> = {
  production: { label: "Production", variant: "destructive" },
  staging: { label: "Staging", variant: "warning" },
  development: { label: "Development", variant: "success" },
};

/** Shows nothing when there is no environment. */
export function EnvironmentBadge({ environment, title }: { environment: string | null | undefined; title?: string }) {
  const known = environment ? ENVIRONMENTS[environment] : undefined;
  if (!known) return null;
  return (
    <Badge variant={known.variant} title={title}>
      {known.label}
    </Badge>
  );
}

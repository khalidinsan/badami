import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { registerLocalMariaDbConnection } from "@/lib/localDevMariaDb";
import * as connections from "@/db/queries/dbClient";
import * as localDev from "@/db/queries/localDev";
import { LOCAL_DEV_MARIADB_CONNECTION_NAME } from "@/types/localDev";
import type { DbConnectionRow } from "@/types/db";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));
vi.mock("@/lib/dataEvents", () => ({ emitDataChanged: vi.fn() }));
vi.mock("@/db/queries/dbClient");
vi.mock("@/db/queries/localDev");

const row = (data: Partial<DbConnectionRow>) =>
  ({
    id: "own",
    name: LOCAL_DEV_MARIADB_CONNECTION_NAME,
    engine: "mariadb",
    host: "127.0.0.1",
    port: 3306,
    username: "root",
    ...data,
  }) as DbConnectionRow;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(invoke).mockResolvedValue({ ok: true, needs_password: false, message: "" });
  vi.mocked(connections.createConnection).mockResolvedValue(row({ id: "new" }));
});

describe("registerLocalMariaDbConnection", () => {
  it("leaves the user's own connection to the same server alone", async () => {
    vi.mocked(connections.getConnections).mockResolvedValue([row({ id: "mine", name: "Work" })]);

    const result = await registerLocalMariaDbConnection("secret");

    expect(result).toMatchObject({ connectionId: "new", created: true });
    expect(connections.updateConnection).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("save_db_password", {
      connectionId: "new",
      password: "secret",
    });
  });

  it("keeps the name, colour, and database of the connection it made before", async () => {
    const own = row({ name: "Renamed" });
    vi.mocked(localDev.getLocalDevSetting).mockResolvedValue("own");
    vi.mocked(connections.getConnectionById).mockResolvedValue(own);
    vi.mocked(connections.updateConnection).mockResolvedValue(own);

    await registerLocalMariaDbConnection();

    expect(connections.createConnection).not.toHaveBeenCalled();
    const [id, changes] = vi.mocked(connections.updateConnection).mock.calls[0];
    expect(id).toBe("own");
    expect(Object.keys(changes).sort()).toEqual(["engine", "host", "port", "username"]);
  });
});

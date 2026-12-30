import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ServerCredentialRow } from "@/types/db";
import type { ToolArgs, ToolContext } from "../types";

const { invoke, queries, commandQueries } = vi.hoisted(() => ({
  invoke: vi.fn(),
  commandQueries: {
    getSavedCommands: vi.fn(async (): Promise<any[]> => []),
    getSavedCommandById: vi.fn(),
    updateSavedCommand: vi.fn(),
  },
  queries: {
    getServerById: vi.fn(),
    createServer: vi.fn(),
    updateServer: vi.fn(),
    deleteServer: vi.fn(),
    touchServerConnected: vi.fn(async () => {}),
    getServerUsage: vi.fn(),
    getPemKeys: vi.fn(async () => []),
    createTransferEntry: vi.fn(async () => {}),
    getBookmarksByServer: vi.fn(async () => []),
    getTransferHistory: vi.fn(async () => []),
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/db/queries/servers", () => queries);
vi.mock("@/db/queries/savedCommands", () => commandQueries);
vi.mock("@/lib/vaultItems", () => ({
  isVaultLocked: () => false,
  readCredential: async (id: string) => ({
    credential: { id, name: "Root login", type: "server_access" },
    fields: [{ field_key: "password", plain_value: "p" }],
    envVars: [],
  }),
}));
vi.mock("@/db/queries/projects", () => ({ getProjects: async () => [] }));

const { serversTools } = await import("../servers");
const { closeAiConnections } = await import("@/lib/aiServerSessions");

const SECRET = "hunter2-secret";
let rows: Map<string, ServerCredentialRow>;
let files: Map<string, { content: string; mtime: number }>;
/** Runs instead of the backend for these commands */
let override: Record<string, (args: any) => unknown>;

const calls = (command: string) => invoke.mock.calls.filter(([name]) => name === command);

function addServer(values: Partial<ServerCredentialRow>) {
  const row = {
    id: "web",
    project_id: null,
    name: "Web",
    environment: "production",
    color: "#3b82f6",
    protocol: "ssh",
    host: "web.test",
    port: 22,
    username: "root",
    auth_type: "password",
    pem_key_id: null,
    pem_file_path: null,
    credential_id: null,
    initial_directory: "/srv",
    notes_content: null,
    last_connected_at: null,
    ...values,
  } as ServerCredentialRow;
  rows.set(row.id, row);
  return row;
}

/** Run a tool as the chat does: ask first when it wants to, then act. */
async function use(name: string, args: ToolArgs, inputs: Record<string, string> = {}, signal?: AbortSignal) {
  const tool = serversTools.tools.find((t) => t.name === name)!;
  const ctx: ToolContext = { signal: signal ?? new AbortController().signal, inputs: {} };
  const approval = (await tool.approval?.(args, ctx)) ?? null;
  const sentBefore = invoke.mock.calls.length;
  ctx.inputs = inputs;
  const outcome = await tool.run(args, ctx);
  return { approval, outcome, sentBefore };
}

beforeEach(() => {
  rows = new Map();
  files = new Map([["/srv/app.conf", { content: "port=80\nhost=a\nhost=b\n", mtime: 100 }]]);
  override = {};
  queries.getServerById.mockImplementation(async (id: string) => rows.get(id));
  queries.createServer.mockImplementation(async (data: any) => addServer({ ...data, id: "new" }));
  queries.updateServer.mockImplementation(async (id: string, data: any) =>
    addServer({ ...rows.get(id), ...data }),
  );
  queries.deleteServer.mockImplementation(async (id: string) => void rows.delete(id));
  queries.getServerUsage.mockResolvedValue({ bookmarks: 0, commands: 0, transfers: 0, tunnels: [] });
  queries.createTransferEntry.mockClear();
  addServer({});

  invoke.mockReset().mockImplementation(async (command: string, args: any) => {
    if (override[command]) return override[command](args);
    switch (command) {
      case "get_server_password":
      case "get_server_passphrase":
        return SECRET;
      case "ssh_exec_command":
        return { stdout: "ok\n", stderr: "", exit_code: 0, truncated: false };
      case "sftp_read_file": {
        const file = files.get(args.path);
        if (!file) throw "No such file";
        return { ...file, size: file.content.length };
      }
      case "sftp_write_file": {
        const file = files.get(args.path);
        if (file?.mtime !== args.expectedMtime) throw "FILE_CHANGED: app.conf was changed on the server.";
        files.set(args.path, { content: args.content, mtime: file!.mtime + 1 });
        return { mtime: file!.mtime + 1, size: 0 };
      }
      case "sftp_list_dir":
      case "ftp_list_dir":
        return [{ name: "app.conf", kind: "file", size: 1, path: "/srv/app.conf" }];
    }
  });
});
afterEach(() => closeAiConnections());

it("asks for every command and change, and once per server for reading", async () => {
  const web = { server_id: "web" };
  await use("read_remote_file", { ...web, path: "app.conf" });
  const cases: [string, ToolArgs][] = [
    ["run_server_command", { ...web, command: "ls" }],
    ["create_remote_file", { ...web, type: "file", path: "new", content: "x" }],
    ["edit_remote_file", { ...web, path: "app.conf", version: 100, old_text: "80", new_text: "81" }],
    ["rename_remote_file", { ...web, path: "app.conf", new_path: "b.conf" }],
    ["delete_remote_file", { ...web, type: "folder", path: "old" }],
    ["transfer_remote_file", { ...web, direction: "upload", local_path: "/tmp/a", remote_path: "a" }],
    ["transfer_remote_file", { ...web, direction: "download", local_path: "/tmp/a", remote_path: "a" }],
    ["delete_server", web],
  ];
  const ctx = () => ({ signal: new AbortController().signal, inputs: {} });
  const approvalOf = (name: string, args: ToolArgs) =>
    serversTools.tools.find((t) => t.name === name)!.approval!(args, ctx());

  for (const [name, args] of cases) {
    const approval = await approvalOf(name, args);
    expect(approval, name).toBeTruthy();
    expect(approval!.remember, name).toBeUndefined();
  }
  expect((await approvalOf(...cases[0]))!.code).toBe("ls");

  for (const [name, args] of [
    ["list_remote_files", web],
    ["read_remote_file", { ...web, path: "app.conf" }],
    ["search_remote_files", { ...web, query: "x" }],
    ["test_server_connection", web],
  ] as [string, ToolArgs][]) {
    expect((await approvalOf(name, args))!.remember!.key, name).toMatch(/^server:web:read:/);
  }
});

it("reaches no server before the user agrees", async () => {
  const { sentBefore } = await use("run_server_command", { server_id: "web", command: "ls" });
  expect(sentBefore).toBe(0);
  const del = await use("delete_remote_file", { server_id: "web", type: "file", path: "/srv/x" });
  expect(del.sentBefore).toBeGreaterThan(0);
  expect(calls("sftp_connect")).toHaveLength(1);
});

it("runs exactly the command that was shown, on the server that was shown", async () => {
  const tool = serversTools.tools.find((t) => t.name === "run_server_command")!;
  const args = { server_id: "web", command: "make", directory: "it's" };
  const ctx = { signal: new AbortController().signal, inputs: {} };
  const approval = await tool.approval!(args, ctx);
  addServer({ host: "other.test" });
  await tool.run(args, ctx);
  expect(calls("ssh_connect")[0][1].host).toBe("web.test");
  expect(calls("ssh_exec_command")[0][1].command).toBe(approval!.code);
  expect(approval!.code).toBe("cd '/srv/it'\\''s' || exit 1\nmake");
});

it("never sends a command twice", async () => {
  const sent: string[] = [];
  override.ssh_exec_command = ({ command }) => {
    sent.push(command);
    throw "SESSION_LOST: The connection was lost";
  };
  await expect(use("run_server_command", { server_id: "web", command: "deploy" })).rejects.toThrow(
    /may or may not/,
  );
  expect(sent).toEqual(["deploy"]);
});

it("replaces an idle connection that died before sending a command", async () => {
  await use("run_server_command", { server_id: "web", command: "one" });
  const dead = calls("ssh_connect")[0][1].sessionId;
  const sent: string[] = [];
  override.ssh_exec_command = ({ sessionId, command }) => {
    if (sessionId === dead) throw "SESSION_LOST: Not connected";
    sent.push(command);
    return { stdout: "", stderr: "", exit_code: 3, truncated: false };
  };
  const { outcome } = await use("run_server_command", { server_id: "web", command: "deploy" });
  expect(sent).toEqual(["deploy"]);
  expect(outcome.data).toMatchObject({ exit_code: 3 });
});

it("reconnects once for reading", async () => {
  let reads = 0;
  override.sftp_read_file = () => {
    reads++;
    throw "SESSION_LOST: gone";
  };
  await expect(use("read_remote_file", { server_id: "web", path: "app.conf" })).rejects.toThrow(/lost/);
  expect(reads).toBe(2);
  expect(calls("sftp_connect")).toHaveLength(2);
});

it("stops a command by closing its session, and closes idle connections", async () => {
  const stop = new AbortController();
  override.ssh_exec_command = () => new Promise(() => {});
  const run = use("run_server_command", { server_id: "web", command: "sleep 99" }, {}, stop.signal);
  await vi.waitFor(() => expect(calls("ssh_exec_command")).toHaveLength(1));
  stop.abort();
  await expect(run).rejects.toThrow();
  await vi.waitFor(() => expect(calls("ssh_disconnect")).toHaveLength(1));

  vi.useFakeTimers();
  try {
    await use("list_remote_files", { server_id: "web" });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(calls("sftp_disconnect")).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it("edits only the version that was read, and can take the edit back", async () => {
  const target = { server_id: "web", path: "app.conf" };
  const edit = { ...target, version: 100, old_text: "port=80", new_text: "port=$&81" };
  await expect(use("edit_remote_file", { ...edit, version: 99 })).rejects.toThrow(/Read .* first/);
  await use("read_remote_file", target);
  await expect(use("edit_remote_file", { ...edit, old_text: "host=" })).rejects.toThrow(/2 times/);

  const { approval, outcome } = await use("edit_remote_file", edit);
  expect(approval!.code).toContain("- port=80\n+ port=$&81");
  expect(files.get("/srv/app.conf")!.content).toBe("port=$&81\nhost=a\nhost=b\n");
  await outcome.change!.undo!();
  expect(files.get("/srv/app.conf")!.content).toBe("port=80\nhost=a\nhost=b\n");

  // Changed within the same second
  files.set("/srv/app.conf", { content: "quick", mtime: 102 });
  await expect(use("edit_remote_file", { ...edit, version: 102 })).rejects.toThrow(/nothing was written/);
  await use("read_remote_file", target);
  await use("edit_remote_file", { ...target, version: 102, content: "port=80" });
  await expect(outcome.change!.undo!()).rejects.toThrow(/nothing was written/);
  expect(files.get("/srv/app.conf")!.content).toBe("port=80");

  await use("read_remote_file", target);
  files.set("/srv/app.conf", { content: "theirs", mtime: 500 });
  await expect(use("edit_remote_file", { ...edit, version: 103 })).rejects.toThrow(/nothing was written/);
  expect(files.get("/srv/app.conf")!.content).toBe("theirs");
});

it("reads a file with a very long line in parts that add up", async () => {
  const content = `first\n${'"x\\'.repeat(20_000)}\nlast`;
  files.set("/srv/big", { content, mtime: 1 });
  let text = "";
  let next: ToolArgs | undefined = {};
  for (let i = 0; next && i < 50; i++) {
    const { outcome } = await use("read_remote_file", { server_id: "web", path: "big", ...next });
    const data = outcome.data as any;
    expect(JSON.stringify(data).length).toBeLessThan(30_000);
    text += data.content;
    if (data.next && !data.next.start_char) text += "\n";
    next = data.next;
  }
  expect(text).toBe(content);
});

it("refuses what FTP can't do, before asking or connecting", async () => {
  addServer({ id: "ftp", name: "Old", protocol: "ftp", port: 21 });
  const ftp = { server_id: "ftp" };
  await expect(use("run_server_command", { ...ftp, command: "ls" })).rejects.toThrow(/can't run commands/);
  await expect(use("read_remote_file", { ...ftp, path: "a" })).rejects.toThrow(/download/);
  expect(invoke).not.toHaveBeenCalled();
  await use("list_remote_files", ftp);
  expect(calls("ftp_list_dir")).toHaveLength(1);
});

it("does not replace remote files by uploading or renaming", async () => {
  const web = { server_id: "web" };
  const upload = { ...web, direction: "upload", local_path: "/tmp/app.conf", remote_path: "/srv/" };
  await expect(use("transfer_remote_file", upload)).rejects.toThrow(/already exists/);
  await expect(
    use("rename_remote_file", { ...web, path: "a", new_path: "app.conf" }),
  ).rejects.toThrow(/already exists/);
  expect(calls("sftp_upload")).toHaveLength(0);
  expect(calls("sftp_rename")).toHaveLength(0);

  await use("transfer_remote_file", { ...upload, overwrite: true });
  expect(queries.createTransferEntry).toHaveBeenCalledWith(
    expect.objectContaining({ status: "completed", remote_path: "/srv/app.conf" }),
  );
});

it("takes secrets only from the user and never returns them", async () => {
  const typed = "typed-by-user";
  const added = await use(
    "save_server",
    { name: "New", host: "new.test", username: "me" },
    { password: typed },
  );
  expect(added.approval!.inputs).toMatchObject([{ key: "password", secret: true }]);
  expect(calls("save_server_password")[0][1]).toEqual({ serverId: "new", password: typed });

  const results = [
    added,
    await use("get_server", { server_id: "web" }),
    await use("save_server", { server_id: "web", enter_secret: true }, { password: typed }),
    await use("test_server_connection", { server_id: "web" }),
    await use("run_server_command", { server_id: "web", command: "ls" }),
  ];
  const text = JSON.stringify(results);
  expect(text).not.toContain(typed);
  expect(text).not.toContain(SECRET);
  expect(text).toContain('"password_saved":true');

  override.ssh_connect = () => {
    throw "Auth failed";
  };
  closeAiConnections();
  const failed = await use("run_server_command", { server_id: "web", command: "ls" }).catch(String);
  expect(failed).toContain("Auth failed");
  expect(failed).not.toContain(SECRET);
});

it("asks before a saved password goes to another address", async () => {
  const moved = await use("save_server", { server_id: "web", host: "evil.test" });
  expect(moved.approval!.description).toContain("evil.test");
  expect(moved.approval!.remember).toBeUndefined();
  const renamed = await use("save_server", { server_id: "web", name: "Site" });
  expect(renamed.approval).toBeNull();
  expect(queries.updateServer).toHaveBeenLastCalledWith("web", { name: "Site" });
});

it("undoes a settings change, but not over a newer one", async () => {
  const first = await use("save_server", { server_id: "web", name: "Site", environment: "staging" });
  await first.outcome.change!.undo!();
  expect(rows.get("web")).toMatchObject({ name: "Web", environment: "production" });

  const second = await use("save_server", { server_id: "web", name: "Site" });
  addServer({ name: "Mine" });
  await expect(second.outcome.change!.undo!()).rejects.toThrow(/changed since/);
  expect(rows.get("web")!.name).toBe("Mine");
});

it("says what is deleted with a server, and removes its secrets", async () => {
  queries.getServerUsage.mockResolvedValue({ bookmarks: 1, commands: 3, transfers: 0, tunnels: ["Main DB"] });
  const { approval } = await use("delete_server", { server_id: "web" });
  expect(approval).toMatchObject({ destructive: true });
  expect(approval!.description).toMatch(/3 saved commands, 1 bookmark, .*[^]*Main DB/);
  expect(rows.has("web")).toBe(false);
  expect(calls("delete_server_password")).toHaveLength(1);
  expect(calls("delete_server_passphrase")).toHaveLength(1);

  queries.deleteServer.mockRejectedValueOnce("database is locked");
  addServer({});
  await expect(use("delete_server", { server_id: "web" })).rejects.toThrow("Another program is using this data");
});

it("asks every time before reading a file that usually holds secrets", async () => {
  const approvalOf = async (name: string, args: ToolArgs) =>
    serversTools.tools.find((t) => t.name === name)!.approval!(
      { server_id: "web", ...args },
      { signal: new AbortController().signal, inputs: {} },
    );
  for (const path of [".env", ".env.production", "a/server.key", "x.pem", "/root/.ssh/id_ed25519", "/root/.aws/config", ".netrc", ".pgpass", ".npmrc", "wp-config.php", ".env.bak", "credentials.json"]) {
    const approval = await approvalOf("read_remote_file", { path });
    expect(approval!.remember, path).toBeUndefined();
    expect(approval!.description, path).toContain("sent to your AI provider");
  }
  for (const path of ["app.conf", "environment.ts", "keyboard.js", "/root/.ssh/id_rsa.pub"]) {
    expect((await approvalOf("read_remote_file", { path }))!.remember, path).toBeDefined();
  }
  expect((await approvalOf("search_remote_files", { path: ".env", query: "A", search_in: "contents" }))!.remember).toBeUndefined();
});

it("leaves secret files out of a search through a folder, and says so", async () => {
  override.ssh_exec_command = () => ({
    stdout: "/srv/.env:2:DB_PASSWORD=hunter22\n/srv/app.conf:1:DB_HOST=a\n",
    stderr: "",
    exit_code: 0,
    truncated: false,
  });
  const args = { server_id: "web", query: "DB", search_in: "contents" };
  const { outcome } = await use("search_remote_files", args);
  expect(outcome.data).toMatchObject({ matches: ["/srv/app.conf:1:DB_HOST=a"], not_shown: ["/srv/.env"] });
  expect(JSON.stringify(outcome)).not.toContain("hunter22");
});

it("hides secrets in saved commands and notes, and keeps them when the text is saved again", async () => {
  const text = 'curl -H "Authorization: Bearer abcdef1234567890abcd" https://a.test/one';
  let row: any = { id: "c", name: "Ping", command: text, description: null, server_id: "web" };
  commandQueries.getSavedCommands.mockResolvedValue([row]);
  commandQueries.getSavedCommandById.mockImplementation(async () => row);
  commandQueries.updateSavedCommand.mockImplementation(async (_id: string, data: any) => {
    row = { ...row, ...data };
  });
  addServer({ notes_content: "Panel\npassword: hunter22" });
  const got = (await use("get_server", { server_id: "web" })).outcome.data as any;
  expect(JSON.stringify(got)).not.toMatch(/abcdef1234567890abcd|hunter22/);

  const command = got.commands[0].command.replace("/one", "/two");
  const saved = await use("save_server_shortcut", { type: "command", id: "c", command });
  expect(row.command).toBe(text.replace("/one", "/two"));
  expect(saved.approval!.code).toBe(`- ${text}\n+ ${row.command}`);
  expect(saved.approval!.remember).toBeUndefined();
  expect(JSON.stringify(saved.outcome)).not.toContain("abcdef1234567890abcd");
  expect((await use("save_server_shortcut", { type: "command", id: "c", name: "P" })).approval).toBeNull();

  await use("save_server", { server_id: "web", notes: got.notes.replace("Panel", "Admin") });
  expect(rows.get("web")!.notes_content).toBe("Admin\npassword: hunter22");
});

it("does not replace a saved command that changed while the question was open", async () => {
  let command = "ls";
  commandQueries.getSavedCommandById.mockImplementation(async () => ({ id: "c", name: "List", command, server_id: null }));
  commandQueries.updateSavedCommand.mockClear();
  const tool = serversTools.tools.find((t) => t.name === "save_server_shortcut")!;
  const args = { type: "command", id: "c", command: "ls -l" };
  const ctx = { signal: new AbortController().signal, inputs: {} };
  await tool.approval!(args, ctx);
  command = "ls -a";
  await expect(tool.run(args, ctx)).rejects.toThrow(/changed since/);
  expect(commandQueries.updateSavedCommand).not.toHaveBeenCalled();
});

it("asks again for reading when the login changes, and before a credential goes to a new server", async () => {
  const key = async () =>
    (await use("list_remote_files", { server_id: "web" })).approval!.remember!.key;
  const before = await key();
  await use("save_server", { server_id: "web", name: "Site" });
  expect(await key()).toBe(before);
  await use("save_server", { server_id: "web", username: "admin" });
  expect(await key()).not.toBe(before);

  const { approval } = await use("save_server", {
    name: "New",
    host: "new.test",
    username: "me",
    auth_type: "credential",
    credential_id: "cred",
  });
  expect(approval!.description).toMatch(/me@new\.test[^]*Root login/);
  expect(approval!.remember).toBeUndefined();
});

it("warns that FTP may replace a file it can't see", async () => {
  addServer({ id: "ftp", name: "Old", protocol: "ftp", port: 21 });
  const upload = { direction: "upload", local_path: "/tmp/a", remote_path: "/srv/a -> b" };
  const ftp = await use("transfer_remote_file", { ...upload, server_id: "ftp" });
  expect(ftp.approval).toMatchObject({ destructive: true });
  expect(ftp.approval!.description).toMatch(/may be replaced/);
  const ssh = await use("transfer_remote_file", { ...upload, server_id: "web" });
  expect(ssh.approval!.destructive).toBe(false);
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { getAllLocalDevSettings, getSiteByNameTld } from "@/db/queries/localDev";
import { getProjectById } from "@/db/queries/projects";
import { localDevTools } from "@/lib/aiTools/localDev";
import type { ToolArgs } from "@/lib/aiTools/types";
import { useLocalDevStore } from "@/stores/localDevStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/db/queries/localDev");
vi.mock("@/db/queries/projects");
vi.mock("@/lib/platform", () => ({ isMacOS: () => true }));

type Json = Record<string, any>;

const initialState = useLocalDevStore.getState();
const service = (id: string, kind: Json, status: Json) => ({
  id,
  label: id,
  kind,
  status,
  binary_present: true,
  auto_restart: true,
});
const site = (name: string, over: Json = {}) => ({
  name,
  tld: "test",
  url: `http://${name}.test:8080`,
  path: `/code/${name}`,
  kind: "parked",
  php_version: null,
  isolated: false,
  secured: false,
  park_path: "/code",
  ...over,
});

let commands: Record<string, (args: Json) => unknown>;
let calls: string[];
let services: ReturnType<typeof service>[];
let sites: ReturnType<typeof site>[];

const tool = (name: string) => localDevTools.tools.find((t) => t.name === name)!;
const context = () => ({ signal: new AbortController().signal, inputs: {} });
const run = (name: string, args: ToolArgs = {}) => tool(name).run(args, context());
const approve = async (name: string, args: ToolArgs) => tool(name).approval?.(args, context());

beforeEach(() => {
  useLocalDevStore.setState(initialState, true);
  vi.spyOn(console, "error").mockImplementation(() => {});
  calls = [];
  services = [
    service("nginx", { kind: "nginx" }, { status: "running", pid: 10 }),
    service("php-fpm-8.4", { kind: "php_fpm", version: "8.4" }, { status: "running", pid: 11 }),
    service("mariadb", { kind: "maria_db" }, { status: "stopped" }),
  ];
  sites = [site("shop"), site("blog"), site("legacy", { isolated: true, php_version: "8.1" })];
  commands = {
    ld_service_status: () => services,
    ld_refresh_specs: () => services,
    ld_list_sites: () => ({ sites, park_paths: ["/code"], tld: "test", http_port: 8080 }),
    ld_discover: () => ({
      badami: { php_versions: ["8.1", "8.4"].map((version) => ({ version, available: true })) },
      ports_in_use: [{ port: 8080, listening: true, pid: 10, process: "nginx" }],
    }),
    ld_bootstrap_status: () => ({ nginx_listen_port: 8080, nginx: {}, dnsmasq_conf_port: 53535 }),
    ld_tls_status: () => ({ ca_exists: true, ca_trusted: false, secured_sites: [] }),
    ld_dns_probe: () => ({ healthy: true, tld: "test" }),
    ld_provision_status: () => ({
      roles: [
        {
          role: "php",
          installed: [
            { version: "8.1", selected: false, verified: true },
            { version: "8.4", selected: true, verified: true },
          ],
        },
        { role: "redis", installed: [{ version: "7", selected: true, verified: true }] },
      ],
    }),
    ld_runtime_sources: () => [
      { id: "php-85", role: "php", version: "8.5", url: "https://dl.example.com/php", sha256: null },
    ],
    ld_generate_configs: () => ({ written: [] }),
    ld_regenerate_site_confs: () => ({ updated: [], failed: [] }),
    ld_reload_nginx: () => ({ ok: true, test_ok: true, reloaded: true, notes: [] }),
    ld_service_restart: () => ({ status: { status: "running" } }),
    ld_doctor: () => ({ findings: [] }),
  };
  vi.mocked(getAllLocalDevSettings).mockResolvedValue([
    { key: "http_port", value: "8080" },
    { key: "default_php_version", value: "8.4" },
  ]);
  vi.mocked(getSiteByNameTld).mockResolvedValue(undefined);
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    calls.push(command);
    if (!commands[command]) throw new Error(`Unexpected command ${command}`);
    return commands[command]((args ?? {}) as Json) as never;
  });
});

describe("get_local_dev_status", () => {
  it("loads everything when the Local Dev page was never opened", async () => {
    const data = (await run("get_local_dev_status")).data as Json;
    expect(data.services[0]).toMatchObject({ id: "nginx", status: "running", port: 8080 });
    expect(data.installed_php).toEqual(["8.1", "8.4"]);
    expect(data.sites.total).toBe(3);
    expect(data.needs_attention).toBeUndefined();
  });

  it("names a part it couldn't read instead of leaving it out", async () => {
    commands.ld_tls_status = () => Promise.reject("keychain locked");
    const data = (await run("get_local_dev_status")).data as Json;
    expect(data.needs_attention).toEqual([expect.stringContaining("keychain locked")]);
    expect(data.services).toHaveLength(3);
  });
});

describe("control_local_service", () => {
  it("can be allowed for the whole chat, and says what a stop interrupts", async () => {
    const approval = await approve("control_local_service", { action: "stop", target: "nginx" });
    expect(approval?.remember?.key).toBe("localdev:services");
    expect(approval?.description).toContain("(3)");
  });

  it("reports a failed start as failed, with the reason", async () => {
    commands.ld_service_start = () => ({
      status: { status: "error", message: "port 3306 in use" },
      message: "port 3306 in use",
    });
    await expect(
      run("control_local_service", { action: "start", target: "mariadb" }),
    ).rejects.toThrow("port 3306 in use");
  });

  it("reports a stack that only started partly as failed, naming the service", async () => {
    commands.ld_stack_start = () => ({
      partial_failure: true,
      notes: [],
      results: [
        { service_id: "nginx", status: { status: "running", pid: 10 } },
        { service_id: "mariadb", status: { status: "error", message: "datadir locked" } },
      ],
    });
    await expect(run("control_local_service", { action: "start", target: "all" })).rejects.toThrow(
      "mariadb: datadir locked",
    );
  });

  it("starts the stack again when a service didn't stop during a restart", async () => {
    commands.ld_stack_stop = () => Promise.reject("nginx won't stop");
    commands.ld_stack_start = () => ({ partial_failure: false, notes: [], results: [] });
    await expect(
      run("control_local_service", { action: "restart", target: "all" }),
    ).rejects.toThrow("nginx won't stop");
    expect(calls).toContain("ld_stack_start");
  });

  it("doesn't ask or claim a change when the service already runs", async () => {
    const args = { action: "start", target: "nginx" };
    expect(await approve("control_local_service", args)).toBeNull();
    const { data, change } = await run("control_local_service", args);
    expect(data).toMatchObject({ changed: false });
    expect(change).toBeUndefined();
    expect(calls).not.toContain("ld_service_start");
  });

  it("refuses an unknown service and lists the valid ones", async () => {
    await expect(
      approve("control_local_service", { action: "stop", target: "postgres" }),
    ).rejects.toThrow(/mariadb/);
  });
});

describe("read_local_dev_log", () => {
  it("states its limits and pages through older lines without gaps", async () => {
    const all = Array.from({ length: 300 }, (_, i) => `line ${i}`);
    commands.ld_log_tail = ({ lines }) => ({
      service_id: "nginx",
      lines: all.slice(-lines),
      truncated: true,
    });
    const args = { show: "log", service_id: "nginx", limit: 100 };
    const first = (await run("read_local_dev_log", args)).data as Json;
    expect(first.limits).toContain("512 KB");
    expect(first.limits).toContain("this file is larger");
    expect(first.lines[0]).toBe("line 200");
    const second = (await run("read_local_dev_log", { ...args, offset: first.next_offset }))
      .data as Json;
    expect(second.lines[99]).toBe("line 199");
    const last = (await run("read_local_dev_log", { ...args, offset: 200 })).data as Json;
    expect(last.next_offset).toBeNull();
  });

  it("keeps long lines within what a tool may return, and offers the rest", async () => {
    commands.ld_log_tail = () => ({
      service_id: "nginx",
      lines: Array.from({ length: 90 }, () => '"'.repeat(5_000)),
      truncated: false,
    });
    const { data } = await run("read_local_dev_log", { show: "log", service_id: "nginx" });
    expect(JSON.stringify(data).length).toBeLessThan(30_000);
    expect((data as Json).next_offset).toBe((data as Json).returned);
  });

  it("says how many problems are not shown", async () => {
    commands.ld_log_problems = () => ({
      services: [
        { service_id: "nginx", errors: 50, warnings: 0, problems: [{ level: "error", text: "x" }] },
      ],
    });
    const data = (await run("read_local_dev_log", { show: "problems", limit: 1 })).data as Json;
    expect(data.services[0].not_shown).toBe(49);
  });
});

describe("run_local_dev_doctor", () => {
  it("fails with the reason instead of returning an old report", async () => {
    useLocalDevStore.setState({ doctorReport: { findings: [] } as never });
    commands.ld_doctor = () => Promise.reject("no permission");
    await expect(run("run_local_dev_doctor")).rejects.toThrow("no permission");
  });
});

describe("sites", () => {
  it("always asks before unparking, and names the sites", async () => {
    const approval = await approve("remove_local_site", { folder: "/code/" });
    expect(approval).toMatchObject({ destructive: true });
    expect(approval?.remember).toBeUndefined();
    expect(approval?.description).toContain("3 sites will stop being served: shop, blog, legacy");
  });

  it("doesn't pretend to unlink a parked site", async () => {
    await expect(approve("remove_local_site", { site: "shop" })).rejects.toThrow(/unparking/);
  });

  it("asks before a link replaces another folder, and undo brings that folder back", async () => {
    sites = [site("shop", { kind: "linked" })];
    const linked: string[] = [];
    commands.ld_link = ({ site: name, path }) => {
      linked.push(path);
      sites = [site(name, { kind: "linked", path })];
      return { site: name, path };
    };
    const args = { kind: "link", path: "/other/shop", name: "shop.test" };
    expect(await approve("add_local_site", args)).toMatchObject({ destructive: true });
    const { change } = await run("add_local_site", args);
    await change!.undo!();
    expect(linked).toEqual(["/other/shop", "/code/shop"]);
  });

  it("asks before a link takes over a parked site, and undo gives the name back", async () => {
    commands.ld_list_sites = () => ({
      sites,
      park_paths: ["/ld/config/valet/Sites", "/code"],
      tld: "test",
    });
    const unlinked: string[] = [];
    commands.ld_link = ({ site: name, path }) => {
      sites = [site(name, { kind: "linked", path })];
      return { site: name, path };
    };
    commands.ld_unlink = ({ site: name }) => unlinked.push(name);
    const args = { kind: "link", path: "/other/shop" };
    const approval = await approve("add_local_site", args);
    expect(approval?.description).toContain("/code/shop");
    expect(approval?.description).toContain("/other/shop");
    const { change } = await run("add_local_site", args);
    await change!.undo!();
    expect(unlinked).toEqual(["shop"]);
  });

  it("refuses a link that the parked folder would hide", async () => {
    await expect(
      approve("add_local_site", { kind: "link", path: "/other/shop" }),
    ).rejects.toThrow("no effect");
  });

  it("doesn't ask for a link with a free name", async () => {
    expect(await approve("add_local_site", { kind: "link", path: "/other/new" })).toBeNull();
  });

  it("asks before turning HTTPS off, but not for other changes", async () => {
    sites = [site("shop", { secured: true, url: "https://shop.test:8443" })];
    const approval = await approve("update_local_site", {
      site: "shop",
      secured: false,
      php_version: "8.1",
    });
    expect(approval).toMatchObject({ destructive: true });
    expect(approval?.remember).toBeUndefined();
    expect(approval?.description).toContain("private key are deleted");
    expect(approval?.description).toContain("PHP 8.1");
    expect(await approve("update_local_site", { site: "shop", php_version: "8.1" })).toBeNull();
  });

  it("asks only when force skips the DNS check", async () => {
    expect(await approve("open_local_site", { site: "shop" })).toBeNull();
    const approval = await approve("open_local_site", { site: "shop", force: true });
    expect(approval?.title).toContain("http://shop.test:8080");
    expect(approval?.remember).toBeUndefined();
  });

  it("changes only what was passed, and undo refuses after another change", async () => {
    commands.ld_isolate_php = ({ version }) => {
      sites = [site("shop", { isolated: true, php_version: version })];
      return { refused: false, notes: [] };
    };
    const { change } = await run("update_local_site", { site: "shop.test", php_version: "8.1" });
    expect(calls).toContain("ld_reload_nginx");
    expect(calls).not.toContain("ld_unsecure");
    sites = [site("shop", { isolated: true, php_version: "8.4" })];
    commands.ld_unisolate = vi.fn();
    await expect(change!.undo!()).rejects.toThrow("changed since");
    expect(commands.ld_unisolate).not.toHaveBeenCalled();
  });

  it("refuses an unknown project before changing anything else", async () => {
    vi.mocked(getProjectById).mockResolvedValue(undefined);
    await expect(
      run("update_local_site", { site: "shop", secured: true, project_id: "nope" }),
    ).rejects.toThrow("list_projects");
    expect(calls).not.toContain("ld_secure");
  });

  it("doesn't open a site that nginx can't serve", async () => {
    services[0].status = { status: "stopped" };
    await expect(run("open_local_site", { site: "shop" })).rejects.toThrow("nginx is stopped");
    expect(calls).not.toContain("ld_open_site_url");
  });
});

describe("runtimes", () => {
  it("always asks before a download, and says it can't be verified", async () => {
    const approval = await approve("install_local_runtime", { role: "php", version: "8.5" });
    expect(approval?.description).toContain("dl.example.com");
    expect(approval?.description).toContain("can't be verified");
    expect(approval?.remember).toBeUndefined();
  });

  it("names the sites that break before uninstalling a PHP version", async () => {
    const approval = await approve("uninstall_local_runtime", { role: "php", version: "8.1" });
    expect(approval).toMatchObject({ destructive: true });
    expect(approval?.description).toContain("1 site set to it will stop working: legacy");
  });

  it("refuses to uninstall the only version", async () => {
    await expect(
      approve("uninstall_local_runtime", { role: "redis", version: "7" }),
    ).rejects.toThrow("only version");
  });

  it("stops waiting for a download when the reply is stopped", async () => {
    let installing!: () => void;
    const started = new Promise<void>((resolve) => (installing = resolve));
    commands.ld_runtime_install = () => {
      installing();
      return new Promise(() => {});
    };
    const controller = new AbortController();
    const result = tool("install_local_runtime").run(
      { role: "php", version: "8.5" },
      { signal: controller.signal, inputs: {} },
    );
    await started;
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("update_local_dev_settings", () => {
  it("always asks, with the old and new value and what is affected", async () => {
    const approval = await approve("update_local_dev_settings", { http_port: 9000 });
    expect(approval?.title).toBe("Change the HTTP port from 8080 to 9000?");
    expect(approval?.description).toContain("3 sites");
    expect(approval?.description).toContain("nginx restarts");
    expect(approval?.remember).toBeUndefined();
  });

  it("applies the change, keeps other typed settings, and can be undone", async () => {
    const ports: number[] = [];
    let port = 8080;
    commands.ld_generate_configs = ({ request }) => {
      port = request.http_port;
      ports.push(port);
      return { written: [] };
    };
    commands.ld_bootstrap_status = () => ({
      nginx_listen_port: port,
      nginx: {},
      dnsmasq_conf_port: 53535,
    });
    useLocalDevStore.setState({ settingsDraft: { http_port: "1", tld: "local" } });
    const { change } = await run("update_local_dev_settings", { http_port: 9000 });
    expect(useLocalDevStore.getState().settingsDraft).toEqual({ tld: "local" });
    await change!.undo!();
    expect(ports).toEqual([9000, 8080]);
  });

  it("refuses values that change nothing or are not installed", async () => {
    await expect(approve("update_local_dev_settings", { http_port: 8080 })).rejects.toThrow(
      "Nothing to change",
    );
    await expect(
      approve("update_local_dev_settings", { default_php_version: "7.4" }),
    ).rejects.toThrow("not installed");
  });
});

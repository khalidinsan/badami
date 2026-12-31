import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { setLocalDevSetting } from "@/db/queries/localDev";
import { useActivityStore } from "@/stores/activityStore";
import { useLocalDevStore } from "@/stores/localDevStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/db/queries/localDev");

const initialState = useLocalDevStore.getState();
const nginx = (status: string) => ({
  id: "nginx",
  label: "Nginx",
  kind: { kind: "nginx" },
  status: { status },
  binary_present: true,
});

let commands: Record<
  string,
  (args: { request?: { http_port?: number }; serviceId?: string }) => unknown
>;
let calls: string[];

beforeEach(() => {
  useLocalDevStore.setState(initialState, true);
  calls = [];
  commands = {
    ld_bootstrap_status: () => ({ nginx_listen_port: 80, nginx: {}, dnsmasq_conf_port: 53535 }),
    ld_service_status: () => [nginx("running")],
    ld_refresh_specs: () => [nginx("running")],
    ld_list_sites: () => ({ sites: [], park_paths: [], tld: "test", loopback: "127.0.0.1" }),
    ld_discover: () => ({ badami: { php_versions: [] } }),
    ld_generate_configs: () => ({ written: [] }),
    ld_regenerate_site_confs: () => ({ updated: [], failed: [] }),
    ld_service_restart: () => ({ status: { status: "running" } }),
    ld_dns_probe: () => ({ healthy: true, tld: "test" }),
    ld_doctor: () => ({ findings: [] }),
  };
  vi.mocked(setLocalDevSetting).mockReset();
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    calls.push(command);
    return commands[command]((args ?? {}) as { request?: { http_port?: number } }) as never;
  });
});

describe("refreshStatus", () => {
  it("ignores an answer older than the newest request", async () => {
    let answerOld!: (value: unknown) => void;
    commands.ld_service_status = () => new Promise((resolve) => (answerOld = resolve));
    const old = useLocalDevStore.getState().refreshStatus();
    await Promise.resolve();
    commands.ld_service_status = () => [nginx("stopped")];
    await useLocalDevStore.getState().refreshStatus();
    answerOld([nginx("running")]);
    await old;
    expect(useLocalDevStore.getState().services[0].status.status).toBe("stopped");
  });
});

describe("runDoctor", () => {
  it("runs once more when a forced run arrives while one is running", async () => {
    let answer!: (value: unknown) => void;
    commands.ld_doctor = () => new Promise((resolve) => (answer = resolve));
    const first = useLocalDevStore.getState().runDoctor();
    void useLocalDevStore.getState().runDoctor({ force: true });
    void useLocalDevStore.getState().runDoctor({ force: true });
    commands.ld_doctor = () => ({ findings: ["fresh"] });
    answer({ findings: ["old"] });
    await first;
    expect(calls.filter((c) => c === "ld_doctor")).toHaveLength(2);
    expect(useLocalDevStore.getState().doctorReport?.findings).toEqual(["fresh"]);
    expect(useLocalDevStore.getState().doctorBusy).toBe(false);
  });
});

describe("starting", () => {
  const redis = { ...nginx("stopped"), id: "redis", label: "Redis", kind: { kind: "redis" } };
  const island = () => useActivityStore.getState().activities.find((a) => a.id === "localdev");
  const PORT_TAKEN = "cannot start nginx: port/socket occupied but not owned by Badami";

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    commands.ld_refresh_specs = commands.ld_service_status = () => [nginx("stopped"), redis];
  });

  it("says why a service failed and offers the repair, and still starts the rest", async () => {
    const started: (string | undefined)[] = [];
    commands.ld_refresh_specs = () => [redis, { ...redis, id: "mariadb", label: "MariaDB" }];
    commands.ld_service_status = commands.ld_refresh_specs;
    commands.ld_service_start = ({ serviceId }) => {
      started.push(serviceId);
      return serviceId === "mariadb"
        ? Promise.reject("requires_config missing for mariadb: my.cnf")
        : { status: { status: "running", pid: 1 } };
    };
    const { error } = await useLocalDevStore.getState().startStack();
    expect(started).toEqual(["mariadb", "redis"]);
    expect(error).toContain("MariaDB: requires_config missing");
    expect(island()).toMatchObject({
      state: "failed",
      title: "MariaDB couldn't start",
      detail: "Its config file is missing.",
      action: { label: "Rebuild configs" },
    });
    // The supervisor reports it as stopped again, and the reason has to stay.
    expect(useLocalDevStore.getState().startErrors.mariadb).toContain("requires_config");
  });

  it("starts no other service once it was stopped, and clears the Island", async () => {
    const started: (string | undefined)[] = [];
    commands.ld_service_start = ({ serviceId }) => {
      started.push(serviceId);
      island()?.onCancel?.();
      return { status: { status: "running", pid: 1 } };
    };
    const { error } = await useLocalDevStore.getState().startStack();
    expect(started).toEqual(["redis"]);
    expect(error).not.toBeNull();
    expect(island()).toBeUndefined();
    expect(useLocalDevStore.getState()).toMatchObject({ stackBusy: false, run: null });
  });

  it("offers another port when nginx can't have port 80", async () => {
    useLocalDevStore.setState({
      services: [nginx("stopped")] as never,
      bootstrapStatus: { nginx_listen_port: 80 } as never,
    });
    commands.ld_service_start = () => Promise.reject(PORT_TAKEN);
    await useLocalDevStore.getState().startService("nginx");
    expect(island()).toMatchObject({
      detail: "Port 80 is used by another program.",
      action: { label: "Use port 8080" },
    });
  });

  it("ends a start that never answers", async () => {
    vi.useFakeTimers();
    try {
      commands.ld_service_start = () => new Promise(() => {});
      const start = useLocalDevStore.getState().startService("nginx");
      await vi.advanceTimersByTimeAsync(90_000);
      expect((await start).error).toContain("No answer after 90 seconds");
      expect(island()).toMatchObject({ state: "failed", action: { label: "Show log" } });
      expect(useLocalDevStore.getState().serviceBusy).toEqual({});
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("bootstrapInstall", () => {
  const dns = (status: string) => ({ ...nginx(status), id: "dnsmasq", label: "DNS", kind: { kind: "dns_masq" } });
  const install = (pkg: "dns_only" | "dns_high_port", status: string, ok = true) => {
    commands.ld_refresh_specs = commands.ld_service_status = () => [dns(status)];
    for (const action of ["start", "stop", "restart"]) {
      commands[`ld_service_${action}`] = () => ({ status: { status: action === "stop" ? "stopped" : "running" } });
    }
    commands.ld_bootstrap_install = () => ({
      dry_run: false,
      privileged_attempted: true,
      privileged_ok: ok,
      notes: ["osascript stderr: User canceled. (-128)"],
    });
    useLocalDevStore.setState({ services: [dns(status)] as never });
    return useLocalDevStore
      .getState()
      .bootstrapInstall({ package: pkg, dry_run: false, attempt_privileged_install: true });
  };

  it("starts DNS on the port that the resolver file names now", async () => {
    await install("dns_high_port", "stopped");
    expect(calls.indexOf("ld_service_start")).toBeGreaterThan(calls.indexOf("ld_refresh_specs"));
    expect(calls).toContain("ld_dns_probe");
    calls.length = 0;
    await install("dns_high_port", "running");
    expect(calls).toContain("ld_service_restart");
  });

  it("hands over to the helper", async () => {
    await install("dns_only", "running");
    expect(calls).toContain("ld_service_stop");
    expect(calls).not.toContain("ld_service_start");
  });

  it("leaves DNS alone when the password prompt is cancelled", async () => {
    await install("dns_high_port", "running", false);
    expect(calls.filter((c) => c.startsWith("ld_service_re") || c === "ld_service_stop")).toEqual([]);
  });
});

describe("bootstrapUninstall", () => {
  const uninstall = (executed: boolean) => {
    commands.ld_bootstrap_uninstall = () => ({
      executed,
      dry_run: false,
      resolver_refused: false,
      steps: ["launchctl bootout"],
      labels: [],
      notes: ["osascript stderr: User canceled. (-128)"],
    });
    useLocalDevStore.setState({
      settings: { http_port: "80", dns_bootstrap_complete: "true" },
      services: [nginx("running")] as never,
      bootstrapStatus: { nginx_listen_port: 80 } as never,
    });
    return useLocalDevStore.getState().bootstrapUninstall({ package: "full" });
  };

  it("changes nothing when the password prompt is cancelled", async () => {
    await uninstall(false);
    expect(setLocalDevSetting).not.toHaveBeenCalled();
    expect(calls).not.toContain("ld_generate_configs");
    expect(useLocalDevStore.getState().settings.http_port).toBe("80");
  });

  it("moves nginx to :8080 after removing the port 80 helper", async () => {
    let port: number | undefined;
    commands.ld_generate_configs = ({ request }) => {
      port = request?.http_port;
      return { written: [] };
    };
    await uninstall(true);
    expect(port).toBe(8080);
    expect(calls).toContain("ld_service_restart");
    expect(useLocalDevStore.getState().settings).toMatchObject({
      http_port: "8080",
      dns_bootstrap_complete: "false",
    });
  });
});

describe("applySettings", () => {
  const config = { port: 9000, php: "8.4", tld: "test", loopback: "127.0.0.1" };

  it("keeps the saved settings and the typed values when configs can't be written", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    commands.ld_generate_configs = () => Promise.reject("disk full");
    useLocalDevStore.setState({ settings: { http_port: "8080" }, settingsDraft: { http_port: "9000" } });
    await useLocalDevStore.getState().applySettings(config);
    expect(setLocalDevSetting).not.toHaveBeenCalled();
    expect(useLocalDevStore.getState()).toMatchObject({
      settings: { http_port: "8080" },
      settingsDraft: { http_port: "9000" },
      settingsBusy: false,
    });
  });

  it("says a resync is still needed when the port 80 helper serves nginx", async () => {
    commands.ld_bootstrap_status = () => ({
      nginx_listen_port: 80,
      dnsmasq_conf_port: 53535,
      nginx: { loaded: true },
    });
    await useLocalDevStore.getState().applySettings({ ...config, port: 80 });
    const [activity] = useActivityStore.getState().activities.filter((a) => a.state === "question");
    expect(activity.action).toMatchObject({ label: "Resync" });
    expect(useLocalDevStore.getState().settingsNote?.action).toMatchObject({ label: "Resync" });
  });
});

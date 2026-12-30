import { invoke } from "@tauri-apps/api/core";
import { countEvents, getEvents, getSiteByNameTld, getSites } from "@/db/queries/localDev";
import { getProjectById, getProjects } from "@/db/queries/projects";
import { parsePort, parseTld } from "@/lib/localDevUtils";
import { isMacOS } from "@/lib/platform";
import { useAppTabStore } from "@/stores/appTabStore";
import {
  currentStackConfig,
  GROUP_LABELS,
  stackHealthOf,
  useLocalDevStore,
  type ActionOutcome,
  type LocalDevTab,
  type StackConfig,
} from "@/stores/localDevStore";
import {
  computeDnsSetup,
  computeStackHealth,
  isServiceRunning,
  serviceGroupOf,
  servicePid,
  serviceStatusDetail,
  type LogTailResult,
  type ProblemsReport,
  type ServiceGroupId,
  type ServiceStatusReport,
  type SiteInfo,
} from "@/types/localDev";
import type { Approval, ItemRef, ToolArgs, ToolModule, ToolSpec } from "./types";

const ld = useLocalDevStore.getState;

/** Log text returned at once, in characters. */
const MAX_LOG_TEXT = 24_000;
const MAX_LOG_LINE = 1_000;
/** What `ld_log_tail` can return at most. */
const MAX_LOG_LINES = 5_000;
const PROBLEM_SCAN_LINES = 2_000;

const ROLES: Record<string, string> = {
  nginx: "nginx",
  php: "PHP",
  mariadb: "MariaDB",
  redis: "Redis",
  dnsmasq: "dnsmasq",
};

// ── Loading ─────────────────────────────────────────────────────────

type Part =
  | "settings"
  | "status"
  | "sites"
  | "discovery"
  | "bootstrap"
  | "tls"
  | "provision"
  | "sources";

/** Runs a loader of the store and returns why it failed, if it did. */
const LOADERS: Record<Part, () => Promise<string | null | undefined>> = {
  settings: async () => {
    await ld().loadSettings();
    if (ld().loadErrors.settings) return ld().loadErrors.settings;
    return Object.keys(ld().settings).length === 0 ? "still loading" : null;
  },
  status: async () => {
    await ld().refreshStatus();
    return ld().error ?? (ld().services.length === 0 ? "no services were reported" : null);
  },
  sites: async () => {
    await ld().listSites();
    return ld().loadErrors.sites ?? (ld().sitesResult ? null : "still loading");
  },
  discovery: async () => {
    await ld().discover();
    return ld().error ?? (ld().discovery ? null : "still loading");
  },
  bootstrap: async () => {
    await ld().loadBootstrapStatus();
    return ld().loadErrors.bootstrap ?? (ld().bootstrapStatus ? null : "still loading");
  },
  tls: async () => {
    await ld().loadTlsStatus();
    return ld().loadErrors.tls ?? (ld().tlsStatus ? null : "still loading");
  },
  provision: async () => {
    await ld().loadProvisionStatus();
    return ld().loadErrors.provision ?? (ld().provisionStatus ? null : "still loading");
  },
  sources: async () => {
    await ld().loadUpdateSources();
    return ld().loadErrors.sources ?? (ld().updateSources ? null : "still loading");
  },
};

const PART_NAMES: Record<Part, string> = {
  settings: "the settings",
  status: "the service status",
  sites: "the sites",
  discovery: "the installed binaries",
  bootstrap: "the DNS and port 80 setup",
  tls: "the certificate status",
  provision: "the installed runtimes",
  sources: "the versions that can be installed",
};

/**
 * Read parts of the store again, since only the open Local Dev page keeps them
 * current. One after the other: later parts use the domain ending of earlier ones.
 */
async function tryLoad(...parts: Part[]): Promise<string[]> {
  if (!isMacOS()) throw new Error("Local Dev only works on macOS.");
  const problems: string[] = [];
  for (const part of parts) {
    const reason = await LOADERS[part]();
    if (reason) problems.push(`Couldn't read ${PART_NAMES[part]}: ${reason}`);
  }
  return problems;
}

async function load(...parts: Part[]) {
  const problems = await tryLoad(...parts);
  if (problems.length > 0) throw new Error(problems.join(" "));
}

/** Throws when a store action failed. Returns what still needs attention. */
function check({ error, notes }: ActionOutcome, action: string): string[] {
  if (error) throw new Error(`${action} failed: ${error}`);
  return notes;
}

/** Stop waiting when the reply is stopped. The backend can't cancel, so it finishes its work. */
function untilStopped<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  let stop: () => void;
  const stopped = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop);
  });
  return Promise.race([work, stopped]).finally(() => signal.removeEventListener("abort", stop));
}

// ── Helpers ─────────────────────────────────────────────────────────

const attention = (notes: string[]) => (notes.length > 0 ? { needs_attention: notes } : {});
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

function names(all: string[], max = 5): string {
  const rest = all.length - max;
  return all.slice(0, max).join(", ") + (rest > 0 ? `, and ${rest} more` : "");
}

function pageOf(args: ToolArgs, fallback: number, max: number) {
  return {
    limit: Math.min(max, Math.max(1, Math.trunc(args.limit ?? fallback))),
    offset: Math.max(0, Math.trunc(args.offset ?? 0)),
  };
}

/** The newest lines that fit, oldest first. */
function newestThatFit(lines: string[], limit: number, maxText: number): string[] {
  const kept: string[] = [];
  let size = 0;
  for (let i = lines.length - 1; i >= 0 && kept.length < limit; i--) {
    const extra = lines[i].length - MAX_LOG_LINE;
    const line =
      extra > 0 ? `${lines[i].slice(0, MAX_LOG_LINE)} [${extra} more characters]` : lines[i];
    size += JSON.stringify(line).length + 1;
    if (size > maxText && kept.length > 0) break;
    kept.push(line);
  }
  return kept.reverse();
}

const siteTitle = (site: SiteInfo) => `${site.name}.${site.tld}`;
const siteRef = (site: SiteInfo): ItemRef => ({
  kind: "local_site",
  id: site.name,
  title: siteTitle(site),
});
const sitePhp = (site: SiteInfo) => (site.isolated ? site.php_version : null);

function lookUpSite(arg: string): SiteInfo | undefined {
  const { sites, tld } = ld().sitesResult!;
  const wanted = arg.trim().toLowerCase();
  return sites.find((s) => [s.name, `${s.name}.${tld}`].some((n) => n.toLowerCase() === wanted));
}

function findSite(arg: string): SiteInfo {
  const site = lookUpSite(arg);
  if (!site) throw new Error(`There is no site "${arg}". list_local_sites lists them.`);
  return site;
}

const installedPhp = () =>
  (ld().discovery?.badami?.php_versions ?? []).filter((v) => v.available).map((v) => v.version);

function requireInstalledPhp(version: string) {
  if (installedPhp().includes(version)) return;
  throw new Error(
    `PHP ${version} is not installed. Installed: ${installedPhp().join(", ") || "none"}. install_local_runtime adds a version.`,
  );
}

function describeService(service: ServiceStatusReport) {
  const { bootstrapStatus, discovery } = ld();
  const pid = servicePid(service.status);
  const configured: Record<string, number | undefined> = {
    nginx: bootstrapStatus?.nginx_listen_port,
    dnsmasq: bootstrapStatus?.dnsmasq_conf_port,
  };
  return {
    id: service.id,
    label: service.label,
    group: serviceGroupOf(service),
    status: service.status.status,
    reason: serviceStatusDetail(service.status) ?? undefined,
    pid: pid ?? undefined,
    port:
      configured[service.id] ??
      (pid ? discovery?.ports_in_use.find((p) => p.pid === pid)?.port : undefined),
    installed: service.binary_present,
    restarts_after_crash: service.auto_restart,
  };
}

// ── Overview ────────────────────────────────────────────────────────

const getStatus: ToolSpec = {
  name: "get_local_dev_status",
  description:
    "Overview of the local stack: every service with its status and port, the default and installed PHP versions, the sites, and the state of DNS, port 80, and HTTPS certificates.",
  properties: {},
  busy: "Checking Local Dev",
  run: async () => {
    const problems = await tryLoad(
      "settings",
      "status",
      "sites",
      "discovery",
      "bootstrap",
      "tls",
      "provision",
    );
    await ld().probeDns();
    const state = ld();
    const { bootstrapStatus: bootstrap, dnsProbe, sitesResult, tlsStatus } = state;
    const config = currentStackConfig(state);
    const health = computeStackHealth({
      services: state.services,
      sites: sitesResult?.sites,
      defaultPhpVersion: config.php,
      dnsProbe,
      bootstrap,
    });
    return {
      data: {
        ...attention(problems),
        stack: { state: health.phase, summary: health.label, detail: health.detail ?? undefined },
        services: state.services.map((s) => ({
          ...describeService(s),
          needed: health.requiredIds.has(s.id),
        })),
        settings: {
          http_port: config.port,
          https_port: sitesResult?.https_port,
          default_php_version: config.php,
          tld: config.tld,
          loopback: config.loopback,
        },
        installed_php: installedPhp(),
        runtimes: state.provisionStatus?.roles.map((r) => ({
          role: r.role,
          versions: r.installed.map((v) => v.version),
          in_use: r.installed.find((v) => v.selected)?.version ?? null,
        })),
        sites: sitesResult && {
          total: sitesResult.sites.length,
          parked_folders: sitesResult.park_paths,
        },
        dns: {
          state: computeDnsSetup({ services: state.services, bootstrap, probe: dnsProbe }).kind,
          resolves: dnsProbe?.healthy ?? null,
          error: dnsProbe?.error ?? undefined,
        },
        system_setup: bootstrap && {
          dns_installed: bootstrap.dns_bootstrap_complete,
          port_80_installed: bootstrap.http_bootstrap_complete,
        },
        https: tlsStatus && {
          ca_exists: tlsStatus.ca_exists,
          ca_trusted: tlsStatus.ca_trusted,
          secured_sites: tlsStatus.secured_sites.length,
        },
        listening_ports: state.discovery?.ports_in_use
          .filter((p) => p.listening)
          .map(({ port, process, pid }) => ({ port, process, pid })),
      },
    };
  },
};

// ── Services ────────────────────────────────────────────────────────

type ServiceAction = "start" | "stop" | "restart";
const ACTIONS: Record<ServiceAction, { verb: string; past: string }> = {
  start: { verb: "Start", past: "Started" },
  stop: { verb: "Stop", past: "Stopped" },
  restart: { verb: "Restart", past: "Restarted" },
};

/** What a call would affect, checked against the current status. */
interface ServicePlan {
  action: ServiceAction;
  /** Set when the target is a group */
  group: ServiceGroupId | null;
  /** Set when the target is one service */
  single?: ServiceStatusReport;
  members: ServiceStatusReport[];
  nothingToDo: boolean;
  label: string;
}

async function planServices(args: ToolArgs): Promise<ServicePlan> {
  await load("settings", "sites", "status");
  const { services } = ld();
  const target = args.target as string;
  const action = args.action as ServiceAction;
  const group = target in GROUP_LABELS ? (target as ServiceGroupId) : null;
  const single = services.find((s) => s.id === target);
  const members = single
    ? [single]
    : services.filter((s) => target === "all" || (group && serviceGroupOf(s) === group));
  if (members.length === 0) {
    throw new Error(
      `There is no service "${target}". Use all, web, data, dns, or one of: ${services.map((s) => s.id).join(", ")}`,
    );
  }
  const { requiredIds } = stackHealthOf(ld());
  const wanted = single ? members : members.filter((s) => requiredIds.has(s.id));
  if (action !== "stop" && !wanted.some((s) => s.binary_present)) {
    throw new Error(
      `${single?.label ?? "This group"} is not installed. list_local_runtimes shows what can be installed.`,
    );
  }
  const nothingToDo =
    action === "start"
      ? wanted.every((s) => isServiceRunning(s.status))
      : action === "stop" &&
        members.every((s) => s.status.status === "stopped" || s.status.status === "unavailable");
  const label =
    single?.label ??
    (group
      ? `the ${GROUP_LABELS[group]} services (${members.map((s) => s.label).join(", ")})`
      : "the whole local stack");
  return { action, group, single, members, nothingToDo, label };
}

function interruption(action: ServiceAction, members: ServiceStatusReport[]): string | undefined {
  if (action === "start") return undefined;
  const groups = new Set(members.map(serviceGroupOf));
  const until = action === "stop" ? "until you start it again" : "for a moment";
  const effects = [];
  if (groups.has("web")) {
    effects.push(`Local sites (${ld().sitesResult!.sites.length}) may not respond ${until}.`);
  }
  if (groups.has("data")) {
    effects.push(`Apps that use the local database or Redis lose their connection ${until}.`);
  }
  if (groups.has("dns")) {
    effects.push(`*.${ld().sitesResult!.tld} addresses may not resolve ${until}.`);
  }
  return effects.join(" ");
}

function runServices({ action, group, single }: ServicePlan): Promise<ActionOutcome> {
  const store = ld();
  if (single) return store[`${action}Service`](single.id);
  if (group) return store[`${action}Group`](group);
  if (action !== "restart") return store[`${action}Stack`]();
  return store.stopStack().then(async (stopped) => {
    // Start even when something didn't stop, so the stack isn't left down.
    const started = await ld().startStack();
    const errors = [stopped.error, started.error].filter(Boolean);
    return { error: errors.join(" · ") || null, notes: started.notes };
  });
}

const controlService: ToolSpec = {
  name: "control_local_service",
  description:
    "Start, stop, or restart one local service, a group, or the whole stack. Groups: web (nginx and PHP-FPM), data (MariaDB and Redis), dns (dnsmasq). A restart is needed after changing php.ini or switching a version.",
  properties: {
    action: { type: "string", enum: Object.keys(ACTIONS) },
    target: {
      type: "string",
      description: "all, web, data, dns, or a service id from get_local_dev_status, such as nginx",
    },
  },
  required: ["action", "target"],
  busy: "Changing local services",
  approval: async (args) => {
    const { action, members, nothingToDo, label } = await planServices(args);
    if (nothingToDo) return null;
    const { verb } = ACTIONS[action];
    return {
      title: `${verb} ${label}?`,
      description: interruption(action, members),
      confirmLabel: verb,
      remember: {
        key: "localdev:services",
        label: "Allow starting, stopping, and restarting all local services in this chat",
      },
    };
  },
  run: async (args) => {
    const plan = await planServices(args);
    const { action, members, nothingToDo, label } = plan;
    const services = () =>
      ld()
        .services.filter((s) => members.some((m) => m.id === s.id))
        .map(describeService);
    if (nothingToDo) {
      return {
        data: {
          changed: false,
          message: action === "start" ? "Already running." : "Already stopped.",
          services: services(),
        },
      };
    }
    const { error, notes } = await runServices(plan);
    if (error) {
      const states = services().map((s) => `${s.id} is ${s.status}`);
      throw new Error(
        `${ACTIONS[action].verb} failed for ${label}: ${error}. Now: ${names(states, 12)}. read_local_dev_log shows the service log.`,
      );
    }
    return {
      data: { changed: true, services: services(), ...attention(notes) },
      change: { summary: `${ACTIONS[action].past} ${label}` },
    };
  },
};

// ── Logs, events, doctor ────────────────────────────────────────────

function requireService(id: string) {
  const { services } = ld();
  if (services.some((s) => s.id === id)) return;
  throw new Error(
    `There is no service "${id}". Service ids: ${services.map((s) => s.id).join(", ")}`,
  );
}

async function readServiceLog(args: ToolArgs) {
  if (!args.service_id) throw new Error("service_id is needed to read a log.");
  const { limit, offset } = pageOf(args, 100, 1_000);
  const search = (args.contains as string | undefined)?.toLowerCase();
  // `ld_log_tail` directly: `fetchLogs` would replace the log open on the page.
  const tail = await invoke<LogTailResult>("ld_log_tail", {
    serviceId: args.service_id,
    lines: search ? MAX_LOG_LINES : Math.min(MAX_LOG_LINES, offset + limit + 1),
  });
  const matching = search
    ? tail.lines.filter((line) => line.toLowerCase().includes(search))
    : tail.lines;
  const rest = matching.slice(0, Math.max(0, matching.length - offset));
  const lines = newestThatFit(rest, limit, MAX_LOG_TEXT);
  return {
    service_id: tail.service_id,
    path: tail.path,
    order: "oldest first",
    total_matches: search ? matching.length : undefined,
    returned: lines.length,
    lines,
    next_offset: rest.length > lines.length ? offset + lines.length : null,
    limits: `next_offset continues with older lines. Only the last 512 KB of the file, at most ${MAX_LOG_LINES} lines, can be read here${tail.truncated ? "; this file is larger" : ""}.`,
  };
}

async function readProblems(args: ToolArgs) {
  if (args.offset || args.contains) {
    throw new Error("offset and contains don't work with problems. Read the service log instead.");
  }
  const { limit } = pageOf(args, 20, 200);
  const report = await invoke<ProblemsReport>("ld_log_problems", {
    scanLines: PROBLEM_SCAN_LINES,
    maxPerService: limit,
  });
  const services = report.services.filter(
    (s) => !args.service_id || s.service_id === args.service_id,
  );
  return {
    order: "oldest first",
    services: services.map((s) => {
      const problems = newestThatFit(
        s.problems.map((p) => `${p.level}: ${p.text}`),
        limit,
        MAX_LOG_TEXT / services.length,
      );
      return {
        service_id: s.service_id,
        errors: s.errors,
        warnings: s.warnings,
        not_shown: s.errors + s.warnings - problems.length,
        problems,
      };
    }),
    limits: `Only the last ${PROBLEM_SCAN_LINES} lines of each log were checked. Services without problems are left out, and at most ${limit} of the newest problems are shown per service.`,
  };
}

async function readEvents(args: ToolArgs) {
  if (args.contains) throw new Error("contains only works with a log.");
  const { limit, offset } = pageOf(args, 50, 200);
  const serviceId = args.service_id ?? undefined;
  const [events, total] = await Promise.all([
    getEvents({ serviceId, limit, offset }),
    countEvents(serviceId),
  ]);
  return {
    order: "newest first",
    total,
    events: events.map((e) => ({
      at: e.created_at,
      service_id: e.service_id,
      level: e.level,
      message: e.message.slice(0, MAX_LOG_LINE),
    })),
    next_offset: offset + events.length < total ? offset + events.length : null,
  };
}

const readLog: ToolSpec = {
  name: "read_local_dev_log",
  description:
    "Read what the local services reported. show=log: the log of one service. show=problems: the newest errors and warnings from all logs, the best start when something is broken. show=events: starts, stops, crashes, and automatic restarts.",
  properties: {
    show: { type: "string", enum: ["log", "problems", "events"] },
    service_id: {
      type: "string",
      description: "Needed for show=log. For the others it limits the result to one service.",
    },
    contains: { type: "string", description: "Only log lines with this text (show=log)" },
    limit: {
      type: "integer",
      description:
        "Lines for a log (default 100, max 1000), problems per service (default 20, max 200), or events (default 50, max 200)",
    },
    offset: {
      type: "integer",
      description: "For a log or events: skip this many of the newest. Use the returned next_offset.",
    },
  },
  required: ["show"],
  busy: "Reading local service logs",
  run: async (args) => {
    await load("status");
    if (args.service_id) requireService(args.service_id);
    const read = { log: readServiceLog, problems: readProblems, events: readEvents }[
      args.show as "log" | "problems" | "events"
    ];
    return { data: await read(args) };
  },
};

/** Resolves when no doctor run is left. The page may have started one already. */
function doctorFinished(): Promise<void> {
  return new Promise((resolve) => {
    if (!ld().doctorBusy) return resolve();
    const unsubscribe = useLocalDevStore.subscribe((s) => {
      if (s.doctorBusy) return;
      unsubscribe();
      resolve();
    });
  });
}

const SEVERITIES = ["error", "warn", "info"];

const runDoctor: ToolSpec = {
  name: "run_local_dev_doctor",
  description:
    "Check the local stack for problems: binaries, ports, nginx config, PHP-FPM sockets, MariaDB, and DNS. Returns every finding with a hint. The Doctor page has buttons that fix some of them.",
  properties: {},
  busy: "Running the Local Dev doctor",
  run: async () => {
    await load("settings");
    await ld().runDoctor({ force: true });
    await doctorFinished();
    const { loadErrors, doctorReport: report } = ld();
    if (loadErrors.doctor || !report) {
      throw new Error(`The doctor couldn't run: ${loadErrors.doctor ?? "no report came back"}`);
    }
    return {
      data: {
        overall: report.overall,
        total: report.findings.length,
        findings: [...report.findings].sort(
          (a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity),
        ),
        nginx_config_error:
          report.nginx_test.ran && !report.nginx_test.ok
            ? report.nginx_test.stderr.slice(-4_000)
            : undefined,
        dns_healthy: report.dns_healthy,
        ready_for_mariadb_start: report.ready_for_mariadb_start,
      },
    };
  },
};

// ── Sites ───────────────────────────────────────────────────────────

const listSites: ToolSpec = {
  name: "list_local_sites",
  description:
    "List the local sites with their address, folder, PHP version, HTTPS, and project, plus the parked folders they come from.",
  properties: {
    query: { type: "string", description: "Only sites with this text in the name or folder" },
    project_id: { type: "string", description: "Only sites of this project" },
    limit: { type: "integer", description: "Default 50, max 200" },
    offset: { type: "integer" },
  },
  busy: "Listing local sites",
  run: async (args) => {
    await load("sites");
    const [rows, projects] = await Promise.all([getSites(), getProjects()]);
    const projectOf = (site: SiteInfo) => {
      const id = rows.find((r) => r.name === site.name && r.tld === site.tld)?.project_id;
      return id ? { id, name: projects.find((p) => p.id === id)?.name ?? null } : null;
    };
    const { sites, park_paths, tld } = ld().sitesResult!;
    const query = (args.query ?? "").toLowerCase();
    const found = sites
      .map((site) => ({
        site: site.name,
        url: site.url,
        folder: site.path || null,
        kind: site.path ? site.kind : "leftover config without a folder",
        php_version: sitePhp(site) ?? "default",
        secured: site.secured,
        project: projectOf(site),
      }))
      .filter((s) => !query || `${s.site}.${tld} ${s.folder}`.toLowerCase().includes(query))
      .filter((s) => !args.project_id || s.project?.id === args.project_id);
    const { limit, offset } = pageOf(args, 50, 200);
    const end = offset + limit;
    return {
      data: {
        total: found.length,
        sites: found.slice(offset, end),
        next_offset: end < found.length ? end : null,
        parked_folders: park_paths.map((path) => ({
          path,
          sites: sites.filter((s) => s.park_path === path).length,
        })),
      },
    };
  },
};

const trimPath = (path: string) => path.trim().replace(/(.)\/+$/, "$1");

function planNewSite(args: ToolArgs) {
  const path = trimPath(args.path);
  if (!path.startsWith("/")) throw new Error("path must be absolute, such as /Users/me/Sites/shop");
  if (args.kind === "park") {
    if (args.name) throw new Error("name only works with kind=link.");
    return { path, name: null, replaces: null };
  }
  const typed = (args.name as string | undefined)?.trim() || path.split("/").pop()!;
  const existing = lookUpSite(typed);
  const ending = `.${ld().sitesResult!.tld}`;
  const name = existing?.name ?? (typed.endsWith(ending) ? typed.slice(0, -ending.length) : typed);
  if (existing?.kind === "linked" && existing.path === path) {
    throw new Error(`${siteTitle(existing)} already serves ${path}.`);
  }
  // A leftover config without a folder doesn't answer, so nothing is taken over.
  const replaces = existing?.path ? existing : null;
  if (replaces?.kind === "parked") {
    // The server takes the first folder in this list that has the name. Links
    // live in Badami's own Sites folder, added at the end by the first link.
    const { park_paths } = ld().sitesResult!;
    const links = park_paths.findIndex((p) => p.endsWith("/config/valet/Sites"));
    if (links === -1 || park_paths.indexOf(replaces.park_path ?? "") < links) {
      throw new Error(
        `${siteTitle(replaces)} already serves ${replaces.path}, and its parked folder goes before links, so a link with this name would have no effect. Use another name.`,
      );
    }
  }
  return { path, name, replaces };
}

const addSite: ToolSpec = {
  name: "add_local_site",
  description:
    "Serve folders as local sites. kind=link: this one folder becomes a site. kind=park: every subfolder becomes a site, now and later. The folders themselves are not changed.",
  properties: {
    kind: { type: "string", enum: ["link", "park"] },
    path: { type: "string", description: "Absolute path of an existing folder" },
    name: {
      type: "string",
      description: "For link: the site name without the domain ending. Defaults to the folder name.",
    },
  },
  required: ["kind", "path"],
  busy: "Adding a local site",
  approval: async (args) => {
    await load("sites");
    const { path, replaces } = planNewSite(args);
    return (
      replaces && {
        title: `Replace the folder of "${siteTitle(replaces)}"?`,
        description: `The site stops serving ${replaces.path} and serves ${path} instead. Both folders stay where they are.`,
        confirmLabel: "Replace folder",
        destructive: true,
      }
    );
  },
  run: async (args) => {
    await load("sites");
    const { path, name, replaces } = planNewSite(args);
    // The address keeps working through the parked folder once the link is gone.
    const relinkTo = replaces?.kind === "linked" ? replaces.path : null;
    if (name !== null) {
      check(await ld().linkSite(name, path), "Linking");
      const site = findSite(name);
      return {
        data: { site: site.name, url: site.url, folder: site.path },
        change: {
          summary: `${replaces ? "Changed the folder of" : "Linked"} site "${siteTitle(site)}"`,
          item: siteRef(site),
          undo: async () => {
            await load("sites");
            const current = lookUpSite(name);
            if (current?.kind !== "linked" || current.path !== site.path) {
              throw new Error("The site was changed since, so this can't be undone.");
            }
            check(
              await (relinkTo ? ld().linkSite(name, relinkTo) : ld().unlinkSite(name)),
              "Undo",
            );
          },
        },
      };
    }
    const before = ld().sitesResult!.park_paths;
    check(await ld().parkPath(path), "Parking");
    const { park_paths, sites } = ld().sitesResult!;
    const parked = park_paths.find((p) => !before.includes(p));
    if (!parked) throw new Error(`${path} is already parked. Nothing was changed.`);
    const served = sites.filter((s) => s.park_path === parked).map((s) => s.name);
    return {
      data: { folder: parked, total_sites: served.length, sites: names(served, 30) },
      change: {
        summary: `Parked folder ${parked} (${count(served.length, "site")})`,
        undo: async () => {
          await load("sites");
          if (!ld().sitesResult!.park_paths.includes(parked)) {
            throw new Error("This folder is no longer parked.");
          }
          check(await ld().unparkPath(parked), "Undo");
        },
      },
    };
  },
};

async function planRemoval(args: ToolArgs) {
  if (!args.site === !args.folder) throw new Error("Pass either site or folder.");
  await load("sites");
  const { park_paths, sites } = ld().sitesResult!;
  if (args.folder) {
    const folder = trimPath(args.folder);
    if (!park_paths.includes(folder)) {
      throw new Error(`${folder} is not parked. Parked folders: ${park_paths.join(", ") || "none"}`);
    }
    return { folder, served: sites.filter((s) => s.park_path === folder) };
  }
  const site = findSite(args.site);
  if (site.kind !== "linked") {
    throw new Error(
      site.park_path
        ? `${siteTitle(site)} is served because its parent folder is parked. It can only go away by unparking ${site.park_path}, which removes every site in it.`
        : `${siteTitle(site)} is a leftover config, not a linked site.`,
    );
  }
  return { site };
}

const removeSite: ToolSpec = {
  name: "remove_local_site",
  description:
    "Stop serving a linked site (site) or every site of a parked folder (folder). Files are never deleted.",
  properties: {
    site: { type: "string", description: "Name of a linked site" },
    folder: { type: "string", description: "A parked folder from list_local_sites" },
  },
  busy: "Removing a local site",
  approval: async (args) => {
    const { site, folder, served } = await planRemoval(args);
    if (site) {
      return {
        title: `Unlink "${siteTitle(site)}"?`,
        description: `${site.url} stops working. The folder and its files stay where they are: ${site.path}`,
        confirmLabel: "Unlink site",
        destructive: true,
      };
    }
    return {
      title: `Unpark ${folder}?`,
      description: `${
        served.length === 0
          ? "No sites are served from it right now."
          : `${count(served.length, "site")} will stop being served: ${names(served.map((s) => s.name))}.`
      } The folder and its files stay where they are.`,
      confirmLabel: "Unpark folder",
      destructive: true,
    };
  },
  run: async (args) => {
    const { site, folder, served } = await planRemoval(args);
    if (site) {
      check(await ld().unlinkSite(site.name), "Unlinking");
      return {
        data: { unlinked: site.name, folder: site.path },
        change: {
          summary: `Unlinked site "${siteTitle(site)}"`,
          undo: async () => {
            await load("sites");
            if (lookUpSite(site.name)?.path) {
              throw new Error(`Another folder is served as ${siteTitle(site)} now.`);
            }
            check(await ld().linkSite(site.name, site.path), "Undo");
          },
        },
      };
    }
    // Parking again adds the folder at the end, and the order decides which of
    // two folders with the same name is served.
    const { park_paths } = ld().sitesResult!;
    const wasLast = park_paths[park_paths.length - 1] === folder;
    check(await ld().unparkPath(folder), "Unparking");
    return {
      data: { unparked: folder, sites_no_longer_served: served.length },
      change: {
        summary: `Unparked folder ${folder} (${count(served.length, "site")})`,
        undo: wasLast
          ? async () => {
              check(await ld().parkPath(folder), "Undo");
            }
          : undefined,
      },
    };
  },
};

interface SiteValues {
  php?: string | null;
  secured?: boolean;
  project?: string | null;
}

async function siteValues(site: SiteInfo): Promise<Required<SiteValues>> {
  const row = await getSiteByNameTld(site.name, site.tld);
  return { php: sitePhp(site), secured: site.secured, project: row?.project_id ?? null };
}

/** Apply site changes one by one. When one fails, the error names those already done. */
async function applySiteValues(
  site: SiteInfo,
  { php, secured, project }: SiteValues,
  signal?: AbortSignal,
): Promise<string[]> {
  const notes: string[] = [];
  const finished: string[] = [];
  const step = async (name: string, action: () => Promise<ActionOutcome>) => {
    signal?.throwIfAborted();
    const outcome = await action();
    if (outcome.error) {
      const earlier = finished.length > 0 ? ` Already changed: ${finished.join(", ")}.` : "";
      throw new Error(`Couldn't change the ${name}: ${outcome.error}.${earlier}`);
    }
    finished.push(name);
    notes.push(...outcome.notes);
  };
  if (php !== undefined) await step("PHP version", () => ld().setSitePhp(site.name, php));
  if (secured !== undefined) {
    await step("HTTPS setting", () =>
      secured ? ld().secureSite(site.name) : ld().unsecureSite(site.name),
    );
  }
  if (project !== undefined) {
    await step("project", () => ld().linkSiteToProject(site, project));
  }
  return notes;
}

/** What a call would change, compared with the site as it is now. */
interface SitePlan {
  site: SiteInfo;
  before: Required<SiteValues>;
  wanted: SiteValues;
  changed: (keyof SiteValues)[];
  labels: Record<keyof SiteValues, string>;
}

async function planSiteUpdate(args: ToolArgs): Promise<SitePlan> {
  await load("status", "sites", "discovery");
  const site = findSite(args.site);
  if (args.secured === null) throw new Error("secured must be true or false.");
  if (args.php_version != null) requireInstalledPhp(args.php_version);
  const project = args.project_id != null ? await getProjectById(args.project_id) : null;
  if (args.project_id != null && !project) {
    throw new Error(`There is no project ${args.project_id}. list_projects lists them.`);
  }

  const before = await siteValues(site);
  const wanted: SiteValues = {
    php: args.php_version,
    secured: args.secured,
    project: args.project_id,
  };
  const changed = (Object.keys(wanted) as (keyof SiteValues)[]).filter(
    (key) => wanted[key] !== undefined && wanted[key] !== before[key],
  );
  if (changed.length === 0) {
    throw new Error(`Nothing to change: ${siteTitle(site)} already has these values.`);
  }
  const labels = {
    php: wanted.php ? `PHP ${wanted.php}` : "the default PHP",
    secured: wanted.secured ? "HTTPS on" : "HTTPS off",
    project: project ? `project "${project.name}"` : "no project",
  };
  return { site, before, wanted, changed, labels };
}

const updateSite: ToolSpec = {
  name: "update_local_site",
  description:
    "Change a local site: its PHP version, HTTPS, or the project it belongs to. Only the passed values change. nginx reloads by itself.",
  properties: {
    site: { type: "string", description: "Site name from list_local_sites" },
    php_version: {
      type: "string",
      description: "An installed version such as 8.4. null goes back to the default PHP.",
    },
    secured: { type: "boolean", description: "Serve it over HTTPS with a local certificate" },
    project_id: { type: "string", description: "null removes the site from its project" },
  },
  required: ["site"],
  busy: "Changing a local site",
  approval: async (args) => {
    const { site, wanted, changed, labels } = await planSiteUpdate(args);
    if (!changed.includes("secured") || wanted.secured) return null;
    const others = changed.filter((key) => key !== "secured").map((key) => labels[key]);
    return {
      title: `Turn off HTTPS for "${siteTitle(site)}"?`,
      description: `${site.url} stops working, and the site's certificate and private key are deleted. Turning HTTPS on again creates new ones.${
        others.length > 0 ? ` This also sets the site to ${others.join(" and ")}.` : ""
      }`,
      confirmLabel: "Turn off HTTPS",
      destructive: true,
    };
  },
  run: async (args, { signal }) => {
    const { site, before, wanted, changed, labels } = await planSiteUpdate(args);
    const pick = (values: SiteValues): SiteValues =>
      Object.fromEntries(changed.map((key) => [key, values[key]]));

    const notes = await applySiteValues(site, pick(wanted), signal);
    const now = findSite(site.name);
    const pool = ld().services.find((s) => s.id === `php-fpm-${wanted.php}`);
    if (changed.includes("php") && pool && !isServiceRunning(pool.status)) {
      notes.push(`The site fails until ${pool.id} is running. Start it with control_local_service.`);
    }
    if (changed.includes("secured") && wanted.secured && !ld().tlsStatus?.ca_trusted) {
      notes.push(
        "Browsers warn about the certificate until the user trusts the local CA in Local Dev settings (open_local_dev_page).",
      );
    }
    return {
      data: {
        site: now.name,
        url: now.url,
        php_version: sitePhp(now) ?? "default",
        secured: now.secured,
        ...attention(notes),
      },
      change: {
        summary: `Changed site "${siteTitle(site)}": ${changed.map((key) => labels[key]).join(", ")}`,
        item: siteRef(now),
        undo: async () => {
          await load("status", "sites");
          const latest = findSite(site.name);
          const current = await siteValues(latest);
          if (changed.some((key) => current[key] !== wanted[key])) {
            throw new Error("The site was changed since, so this can't be undone.");
          }
          await applySiteValues(latest, pick(before));
        },
      },
    };
  },
};

async function planOpen(args: ToolArgs): Promise<SiteInfo> {
  await load("status", "sites");
  const site = findSite(args.site);
  const nginx = ld().services.find((s) => s.id === "nginx");
  if (nginx && !isServiceRunning(nginx.status)) {
    throw new Error(
      `nginx is ${nginx.status.status}, so ${site.url} wouldn't load. Start the web group first.`,
    );
  }
  return site;
}

const openSite: ToolSpec = {
  name: "open_local_site",
  description: "Open a local site in the user's browser.",
  properties: {
    site: { type: "string", description: "Site name from list_local_sites" },
    force: { type: "boolean", description: "Open it even though the address doesn't resolve" },
  },
  required: ["site"],
  busy: "Opening a local site",
  approval: async (args) => {
    if (!args.force) return null;
    const site = await planOpen(args);
    return {
      title: `Open ${site.url} without the DNS check?`,
      description: `Badami can't tell whether ${siteTitle(site)} leads to this Mac. Your browser may show an error or a page from another server.`,
      confirmLabel: "Open anyway",
    };
  },
  run: async (args) => {
    const site = await planOpen(args);
    const { error } = await ld().openSiteUrl(site.name, { force: args.force ?? false });
    if (error) {
      throw new Error(
        `Couldn't open ${site.url}: ${error} run_local_dev_doctor checks DNS, and force=true opens it anyway.`,
      );
    }
    return { data: { opened: site.url } };
  },
};

// ── Runtimes ────────────────────────────────────────────────────────

const installedVersions = (role: string) =>
  ld().provisionStatus!.roles.find((r) => r.role === role)?.installed ?? [];

const runtimeLabel = (role: string, version: string) => `${ROLES[role] ?? role} ${version}`;

const runtimeProperties = {
  role: { type: "string", enum: Object.keys(ROLES) },
  version: { type: "string", description: "A version from list_local_runtimes, such as 8.4" },
};

/** Note when a service still runs the binary it was started with. */
function restartNote(role: string, version: string): string[] {
  const id = role === "php" ? `php-fpm-${version}` : role;
  const running = ld().services.some((s) => s.id === id && isServiceRunning(s.status));
  return running ? [`${id} keeps running the old files until it is restarted.`] : [];
}

const listRuntimes: ToolSpec = {
  name: "list_local_runtimes",
  description:
    "List the installed versions of nginx, PHP, MariaDB, Redis, and dnsmasq, and the versions that can be installed.",
  properties: {},
  busy: "Listing local runtimes",
  run: async () => {
    await load("provision");
    const problems = await tryLoad("sources");
    return {
      data: {
        installed: ld().provisionStatus!.roles.map((r) => ({
          role: r.role,
          versions: r.installed.map((v) => ({
            version: v.version,
            in_use: v.selected,
            damaged: v.verified ? undefined : true,
          })),
          missing_reason: r.missing_reason ?? undefined,
        })),
        can_be_installed: (ld().updateSources ?? [])
          .filter((s) => !installedVersions(s.role).some((v) => v.version === s.version))
          .map((s) => ({
            role: s.role,
            version: s.version || null,
            name: s.label,
            has_checksum: s.sha256 !== null,
            unavailable: s.url ? undefined : s.note,
          })),
        ...attention(problems),
      },
    };
  },
};

async function planInstall({ role, version }: ToolArgs) {
  await load("provision");
  const installed = installedVersions(role).find((v) => v.version === version);
  const inUse = installedVersions(role).find((v) => v.selected)?.version ?? null;
  const label = runtimeLabel(role, version);
  if (installed) {
    if (!installed.verified) {
      throw new Error(`The files of ${label} were changed. Uninstall it, then install it again.`);
    }
    if (installed.selected) throw new Error(`${label} is already installed and in use.`);
    return { label, inUse, source: null };
  }
  await load("sources");
  const sources = ld().updateSources!.filter((s) => s.role === role);
  const source = sources.find((s) => s.version === version);
  if (!source?.url) {
    const available = sources.filter((s) => s.url).map((s) => s.version);
    throw new Error(
      `${label} can't be installed. ${source?.note ?? `Available: ${available.join(", ") || "none"}.`}`,
    );
  }
  return { label, inUse, source };
}

const installRuntime: ToolSpec = {
  name: "install_local_runtime",
  description:
    "Use a version of nginx, PHP, MariaDB, Redis, or dnsmasq. Downloads and installs it first when it is missing. A running service needs a restart afterwards. PHP versions can run side by side; this sets the main one, not the default PHP of sites.",
  properties: runtimeProperties,
  required: ["role", "version"],
  busy: "Setting up a local runtime",
  approval: async (args) => {
    const { label, inUse, source } = await planInstall(args);
    if (!source) return null;
    return {
      title: `Install ${label}?`,
      description: [
        `Downloads it from ${new URL(source.url).hostname}.`,
        source.sha256
          ? "The download is checked against its published checksum."
          : "No checksum is published for it, so the download can't be verified.",
        inUse && `It replaces ${inUse} as the version in use.`,
      ]
        .filter(Boolean)
        .join(" "),
      confirmLabel: "Install",
    };
  },
  run: async (args) => {
    const { role, version } = args;
    const { label, inUse, source } = await planInstall(args);
    if (source) {
      const notes = check(await ld().installRuntimeFromUpstream(source.id), `Installing ${label}`);
      notes.push(...restartNote(role, version));
      return {
        data: { installed: label, in_use: true, ...attention(notes) },
        change: { summary: `Installed ${label}` },
      };
    }
    const notes = check(await ld().selectRuntimeVersion(role, version), `Switching to ${label}`);
    notes.push(...restartNote(role, version));
    return {
      data: { in_use: label, ...attention(notes) },
      change: {
        summary: `Switched ${inUse ? `from ${runtimeLabel(role, inUse)} ` : ""}to ${label}`,
        undo: inUse
          ? async () => {
              await load("provision");
              const versions = installedVersions(role);
              if (!versions.some((v) => v.version === version && v.selected)) {
                throw new Error("Another version was chosen since, so this can't be undone.");
              }
              if (!versions.some((v) => v.version === inUse)) {
                throw new Error(`${runtimeLabel(role, inUse)} is no longer installed.`);
              }
              check(await ld().selectRuntimeVersion(role, inUse), "Undo");
            }
          : undefined,
      },
    };
  },
};

async function planUninstall({ role, version }: ToolArgs) {
  await load("provision", "settings", "sites");
  const versions = installedVersions(role);
  const installed = versions.find((v) => v.version === version);
  const label = runtimeLabel(role, version);
  if (!installed) {
    throw new Error(
      `${label} is not installed. Installed: ${versions.map((v) => v.version).join(", ") || "none"}`,
    );
  }
  const others = versions.filter((v) => v !== installed).map((v) => v.version);
  if (installed.selected && others.length === 0) {
    throw new Error(`${label} is the only version. Install another one before removing it.`);
  }
  const effects = ["Its files are deleted from this Mac."];
  if (role === "php") {
    const sites = ld().sitesResult!.sites.filter((s) => sitePhp(s) === version);
    if (sites.length > 0) {
      effects.push(
        `${count(sites.length, "site")} set to it will stop working: ${names(sites.map((s) => s.name))}.`,
      );
    }
    if (currentStackConfig(ld()).php === version) {
      effects.push("It is the default PHP, so every site without its own version stops working.");
    }
  }
  if (installed.selected) {
    effects.push(
      others.length === 1
        ? `${others[0]} becomes the version in use.`
        : `One of ${others.join(", ")} becomes the version in use.`,
    );
  }
  effects.push("A running service keeps running until it is restarted.");
  return { label, effects };
}

const uninstallRuntime: ToolSpec = {
  name: "uninstall_local_runtime",
  description: "Delete an installed version of nginx, PHP, MariaDB, Redis, or dnsmasq.",
  properties: runtimeProperties,
  required: ["role", "version"],
  busy: "Removing a local runtime",
  approval: async (args) => {
    const { label, effects } = await planUninstall(args);
    return {
      title: `Uninstall ${label}?`,
      description: effects.join(" "),
      confirmLabel: "Uninstall",
      destructive: true,
    };
  },
  run: async (args) => {
    const { label } = await planUninstall(args);
    const notes = check(
      await ld().uninstallRuntimeVersion(args.role, args.version),
      `Uninstalling ${label}`,
    );
    return {
      data: { uninstalled: label, ...attention(notes) },
      change: { summary: `Uninstalled ${label}` },
    };
  },
};

// ── Settings ────────────────────────────────────────────────────────

const SETTING_LABELS: Record<keyof StackConfig, string> = {
  port: "HTTP port",
  php: "default PHP",
  tld: "domain ending",
  loopback: "loopback address",
};

async function planSettings(args: ToolArgs) {
  await load("settings", "status", "sites", "discovery", "bootstrap");
  const before = currentStackConfig(ld());
  const wanted: Partial<StackConfig> = {};
  if (args.http_port !== undefined) {
    const port = parsePort(String(args.http_port));
    if (port === null) throw new Error("http_port must be a whole number from 1 to 65535.");
    wanted.port = port;
  }
  if (args.default_php_version !== undefined) {
    requireInstalledPhp(args.default_php_version);
    wanted.php = args.default_php_version;
  }
  if (args.tld !== undefined) {
    const tld = parseTld(args.tld ?? "");
    if (tld === null) throw new Error("tld may only have letters, numbers, and hyphens, such as test.");
    wanted.tld = tld;
  }
  if (args.loopback !== undefined) {
    if (!/^127(\.\d{1,3}){3}$/.test(args.loopback ?? "")) {
      throw new Error("loopback must be an address such as 127.0.0.1.");
    }
    wanted.loopback = args.loopback;
  }
  const keys = (Object.keys(wanted) as (keyof StackConfig)[]).filter(
    (key) => wanted[key] !== before[key],
  );
  if (keys.length === 0) throw new Error("Nothing to change: Local Dev already has these settings.");
  const pick = (config: Partial<StackConfig>): Partial<StackConfig> =>
    Object.fromEntries(keys.map((key) => [key, config[key]]));
  return {
    keys,
    before: pick(before),
    after: pick(wanted),
    steps: keys.map((key) => `${SETTING_LABELS[key]} from ${before[key]} to ${wanted[key]}`),
  };
}

const updateSettings: ToolSpec = {
  name: "update_local_dev_settings",
  description:
    "Change the settings of the local stack: HTTP port, default PHP version, domain ending, or loopback address. Writes the configs again and restarts nginx when it is running. Whether a service starts again after a crash is fixed and can't be changed, and there is no automatic start.",
  properties: {
    http_port: { type: "integer", description: "Port of all local sites, such as 8080" },
    default_php_version: {
      type: "string",
      description: "Installed version for sites without their own, such as 8.4",
    },
    tld: { type: "string", description: "Domain ending of all sites, such as test" },
    loopback: { type: "string", description: "Address the sites resolve to, normally 127.0.0.1" },
  },
  busy: "Changing Local Dev settings",
  approval: async (args) => {
    const { after, steps } = await planSettings(args);
    const { sites } = ld().sitesResult!;
    const effects = [];
    if (after.port !== undefined || after.tld !== undefined) {
      effects.push(`The address of ${count(sites.length, "site")} changes.`);
    }
    if (after.php !== undefined) {
      const affected = sites.filter((s) => !sitePhp(s)).length;
      effects.push(`${count(affected, "site")} without an own version will use PHP ${after.php}.`);
    }
    if (ld().services.some((s) => s.id === "nginx" && isServiceRunning(s.status))) {
      effects.push("nginx restarts, so sites are unavailable for a moment.");
    }
    if (after.tld !== undefined || after.loopback !== undefined) {
      effects.push("The DNS setup may have to run again, which needs your admin password.");
    }
    if (after.port !== undefined && after.port < 1024) {
      effects.push("Ports below 1024 need your admin password.");
    }
    return {
      title:
        steps.length === 1 ? `Change the ${steps[0]}?` : "Change these Local Dev settings?",
      description: [...(steps.length > 1 ? [`Changes the ${steps.join(", the ")}.`] : []), ...effects].join(
        " ",
      ),
      confirmLabel: "Change settings",
    } satisfies Approval;
  },
  run: async (args) => {
    const { keys, before, after, steps } = await planSettings(args);
    const notes = check(await ld().applySettings(after), "Changing the settings");
    return {
      data: { changed: steps, ...attention(notes) },
      change: {
        summary: `Changed the ${steps.join(", the ")}`,
        undo: async () => {
          await load("settings", "status", "sites", "discovery", "bootstrap");
          const current = currentStackConfig(ld());
          if (keys.some((key) => current[key] !== after[key])) {
            throw new Error("These settings were changed since, so this can't be undone.");
          }
          check(await ld().applySettings(before), "Undo");
        },
      },
    };
  },
};

// ── Page ────────────────────────────────────────────────────────────

const openPage: ToolSpec = {
  name: "open_local_dev_page",
  description:
    "Show a tab of Local Dev to the user. Use tab=settings for what only the user can do there: installing or uninstalling the DNS and port 80 setup (admin password), trusting the local certificate authority, moving the MariaDB data folder, and adding the runtime to PATH. Say what to click. tab=doctor has buttons that fix findings.",
  properties: {
    tab: { type: "string", enum: ["services", "sites", "doctor", "settings"] satisfies LocalDevTab[] },
  },
  required: ["tab"],
  busy: "Opening Local Dev",
  run: async ({ tab }) => {
    if (!isMacOS()) throw new Error("Local Dev only works on macOS.");
    ld().setTab(tab);
    useAppTabStore.getState().openPath("/local-dev");
    return { data: { opened: `Local Dev, ${tab} tab` } };
  },
};

const tools = [
  getStatus,
  controlService,
  readLog,
  runDoctor,
  listSites,
  addSite,
  removeSite,
  updateSite,
  openSite,
  listRuntimes,
  installRuntime,
  uninstallRuntime,
  updateSettings,
  openPage,
];

export const localDevTools: ToolModule = {
  name: "local_dev",
  description:
    "The development stack on this Mac: nginx, PHP, MariaDB, Redis, and DNS services, local *.test sites, installed versions, HTTPS, logs, and problems. Load it for anything about local sites or services, not for remote servers.",
  tools: tools.map(({ approval, run, ...spec }) => ({
    ...spec,
    approval: approval && ((args, ctx) => untilStopped(ctx.signal, Promise.resolve(approval(args, ctx)))),
    run: (args, ctx) => untilStopped(ctx.signal, run(args, ctx)),
  })),
};

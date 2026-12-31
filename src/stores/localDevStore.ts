import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { sendNotification } from "@tauri-apps/plugin-notification";
import { Globe } from "lucide-react";
import { toast } from "sonner";
import type {
  BootstrapInstallRequest,
  BootstrapInstallResult,
  BootstrapStatus,
  BootstrapUninstallRequest,
  BootstrapUninstallResult,
  DiscoveryReport,
  DnsProbeResult,
  DoctorReport,
  GenerateConfigsResult,
  InstallResourcesResult,
  IsolateResult,
  LinkResult,
  ListSitesResult,
  LogTailResult,
  MariaDbCrashedEvent,
  OpenSiteUrlResult,
  ParkResult,
  ProblemsReport,
  ReloadNginxResult,
  RegisterMariaDbResult,
  SecureSiteCommandResult,
  RuntimeServiceStatus,
  ServiceCrashedEvent,
  ServiceGroupId,
  ServiceRateLimitedEvent,
  ServiceRestartedEvent,
  ServiceRestartFailedEvent,
  ServiceStatusEvent,
  ServiceStatusReport,
  StackActionResult,
  StackHealth,
  ServiceActionResult,
  TlsStatus,
  TrustCaResult,
  LocalDevSettingKey,
  LocalDevServiceKind,
  SiteKind,
  SiteInfo,
  ProvisionItem,
  ProvisionReport,
  ProvisionStatus,
  ShellIntegrationResult,
  ShellIntegrationStatus,
  MigrationPreflight,
  MigrationResult,
  RuntimeComponent,
  RuntimeManifest,
  UpdateSource,
} from "@/types/localDev";
import {
  computeStackHealth,
  DEFAULT_LOCAL_DEV_SETTINGS,
  isServiceRunning,
  LD_EVENT,
  phpVersionOf,
  serviceGroupOf,
} from "@/types/localDev";
import {
  addEvent as dbAddEvent,
  clearEvents as dbClearEvents,
  createParkPath,
  createSite,
  getAllLocalDevSettings,
  getParkPaths,
  getServiceByKind,
  getSiteByNameTld,
  moveSitesToTld,
  setLocalDevSetting,
  updateService,
  updateSite,
} from "@/db/queries/localDev";
import { registerLocalMariaDbConnection } from "@/lib/localDevMariaDb";
import { openInOS } from "@/lib/osOpen";
import { getProjectById } from "@/db/queries/projects";
import { askQuestion } from "@/lib/confirm";
import { isMissingConfig, isPortConflict, parseDnsUnhealthyError, plainReason } from "@/lib/localDevUtils";
import { errorText as errMessage, toastError } from "@/lib/errors";
import { useActivityStore } from "@/stores/activityStore";
import { useAppTabStore } from "@/stores/appTabStore";

const POLL_MS = 2500;

/** Doctor is expensive (port probes + `nginx -t`) — reuse a recent report. */
const DOCTOR_TTL_MS = 60_000;

/** Cap kept in-memory for the Recent Events panel. */
const MAX_RECENT_EVENTS = 50;

/**
 * One supervisor transition the UI considers worth remembering.
 *
 * Normalised across `ld://service-status`, `ld://service-crashed`,
 * `ld://service-restarted`, `ld://service-restart-failed` and the dedicated
 * `ld://mariadb-crashed` topics — the view only needs severity, who, when, and
 * a one-liner. The authoritative audit still lives in `local_dev_events`.
 */
export interface RecentServiceEvent {
  id: string;
  topic: keyof typeof LD_EVENT;
  service_id: string;
  level: "info" | "warn" | "error" | "debug";
  message: string;
  at: string;
}

/** How an action ended. The action has already told the user. */
export interface ActionOutcome {
  /** Why it failed, or null */
  error: string | null;
  /** What still needs attention after a success */
  notes: string[];
}

const done = (notes: string[] = []): ActionOutcome => ({ error: null, notes });
const failed = (reason: unknown): ActionOutcome => ({ error: errMessage(reason), notes: [] });
const BUSY = "Another Local Dev action is still running. Wait for it to finish, then try again.";

/** Keys for `siteBusy` — scoped so one action never disables the whole table. */
export const SITE_ACTION_PARK = "park";
export const SITE_ACTION_LINK = "link";
export const SITE_ACTION_NGINX = "nginx";
export function siteActionKey(site: string): string {
  return `site:${site}`;
}
export function parkActionKey(path: string): string {
  return `park:${path}`;
}
/** Key for `runtimeBusy`. */
export function runtimeKey(role: string, version: string): string {
  return `${role}:${version}`;
}

export type LocalDevTab = "services" | "sites" | "doctor" | "settings";

/** Settings the user edits in the Settings form. */
export type SettingsDraftKey = "http_port" | "default_php_version" | "tld" | "loopback";

type LoadKey =
  | "bootstrap"
  | "discovery"
  | "doctor"
  | "logs"
  | "preflight"
  | "problems"
  | "provision"
  | "settings"
  | "shell"
  | "sites"
  | "sources"
  | "tls"
  | "trust";

interface LocalDevState {
  services: ServiceStatusReport[];
  discovery: DiscoveryReport | null;
  sitesResult: ListSitesResult | null;
  doctorReport: DoctorReport | null;
  /** `Date.now()` of the last successful doctor run (for TTL + "ran Xm ago"). */
  doctorRanAt: number | null;
  bootstrapStatus: BootstrapStatus | null;
  bootstrapResult: BootstrapInstallResult | null;
  /** Last uninstall report (surfaced in BootstrapCard after confirmation). */
  bootstrapUninstallResult: BootstrapUninstallResult | null;
  /** Live DNS resolve probe — the only proof that `*.tld` actually resolves. */
  dnsProbe: DnsProbeResult | null;
  /** TLS CA + per-site cert snapshot from `ld_tls_status`. */
  tlsStatus: TlsStatus | null;
  settings: Record<string, string>;
  stackBusy: boolean;
  /** Services with a UI action in flight, and which one. */
  serviceBusy: Record<string, GroupAction>;
  /** Groups (web/data/dns) with a group-level action in flight. */
  groupBusy: Partial<Record<ServiceGroupId, boolean>>;
  /** The action on several services that runs now. */
  run: LocalDevRun | null;
  /**
   * Why the last start of a service failed. Kept here because the supervisor
   * forgets it at its next health check. Gone once the service runs.
   */
  startErrors: Record<string, string>;
  /** `Date.now()` of starts seen by this window. */
  startedAt: Record<string, number>;
  /** Seconds the last start of the whole stack took. */
  startedIn: number | null;
  /** True only while the site list itself is being fetched. */
  sitesLoading: boolean;
  /** Per-action busy map — see `siteActionKey` / `parkActionKey`. */
  siteBusy: Record<string, boolean>;
  doctorBusy: boolean;
  bootstrapBusy: boolean;
  tlsBusy: boolean;
  /** Stack settings are being applied: configs written, services restarted. */
  settingsBusy: boolean;
  /** Settings were saved, but something is left to do. Shown on the Settings tab. */
  settingsNote: { title: string; problems: string[]; action?: JobAction } | null;
  /** Settings form values the user typed and has not applied yet. */
  settingsDraft: Partial<Record<SettingsDraftKey, string>>;
  /** Why the last load of each kind failed. Absent after a success. */
  loadErrors: Partial<Record<LoadKey, string>>;
  /** Open sub-tab. In the store so a toast anywhere can switch it. */
  tab: LocalDevTab;
  registerBusy: boolean;
  fixBusy: Record<string, boolean>;
  loading: boolean;
  error: string | null;
  selectedServiceId: string | null;
  logTail: LogTailResult | null;
  logLoading: boolean;
  /** Log pane expanded. Lives here so failed actions can reveal it. */
  logsOpen: boolean;
  /** Auto-tail while the pane is open. */
  logFollow: boolean;
  /** `tail` = one service's log; `problems` = errors across all of them. */
  logMode: "tail" | "problems";
  problemsReport: ProblemsReport | null;
  problemsLoading: boolean;
  /**
   * Recent supervisor transitions / crashes, newest first. Capped at
   * `MAX_RECENT_EVENTS` so an endlessly flapping service does not consume
   * memory. The authoritative audit lives in `local_dev_events` on disk.
   */
  recentEvents: RecentServiceEvent[];

  setSelectedServiceId: (id: string | null) => void;
  setLogsOpen: (open: boolean) => void;
  setLogFollow: (follow: boolean) => void;
  setLogMode: (mode: "tail" | "problems") => void;
  fetchProblems: () => Promise<void>;
  /**
   * Point the log pane at a service and open it.
   *
   * Called on every failed service action: the toast can only carry a couple of
   * truncated notes, while the actual reason sits in a log file the user would
   * otherwise have to go hunting for.
   */
  revealServiceLog: (serviceId: string) => void;
  /** Show a service's log from anywhere: opens Local Dev on the Services tab. */
  openServiceLog: (serviceId: string) => void;
  setTab: (tab: LocalDevTab) => void;
  refreshStatus: () => Promise<void>;
  discover: () => Promise<void>;
  startService: (serviceId: string) => Promise<ActionOutcome>;
  stopService: (serviceId: string) => Promise<ActionOutcome>;
  restartService: (serviceId: string) => Promise<ActionOutcome>;
  startGroup: (group: ServiceGroupId) => Promise<ActionOutcome>;
  stopGroup: (group: ServiceGroupId) => Promise<ActionOutcome>;
  restartGroup: (group: ServiceGroupId) => Promise<ActionOutcome>;
  startStack: () => Promise<ActionOutcome>;
  stopStack: () => Promise<ActionOutcome>;
  restartStack: () => Promise<ActionOutcome>;
  /** Don't start the services that are still waiting in `run`. */
  cancelRun: () => void;
  dismissStartError: (serviceId: string) => void;
  fetchLogs: (serviceId: string, lines?: number) => Promise<void>;

  /**
   * Rebuild backend service specs from config on disk.
   *
   * Mandatory after writing any config: specs are cached for the app's lifetime,
   * so a changed port stays invisible to the status poller until this runs.
   */
  refreshSpecs: () => Promise<void>;
  /** Resolve a random `*.tld` label and record the result. */
  probeDns: () => Promise<void>;
  /** Rewrite dnsmasq.conf on the port the resolver file already names, then start it. */
  fixDnsPortMismatch: () => Promise<void>;
  /**
   * Switch the whole HTTP tier to a port, end to end.
   *
   * 80 needs a LaunchDaemon (macOS blocks unprivileged binds below 1024); 8080
   * is the unprivileged default.
   */
  applyHttpPort: (port: number) => Promise<void>;

  // Doctor fix actions
  /** False when it failed. */
  generateConfigs: () => Promise<boolean>;
  installRuntimeResources: () => Promise<void>;
  revealLogsDir: () => Promise<void>;

  // Sites
  listSites: () => Promise<void>;
  parkPath: (path: string) => Promise<ActionOutcome>;
  unparkPath: (path: string) => Promise<ActionOutcome>;
  linkSite: (site: string, path: string) => Promise<ActionOutcome>;
  unlinkSite: (site: string) => Promise<ActionOutcome>;
  isolatePhp: (site: string, version: string) => Promise<ActionOutcome>;
  unisolatePhp: (site: string) => Promise<ActionOutcome>;
  /**
   * Give a site its own PHP version, or the default one with null.
   *
   * Either way the nginx conf changes, which does nothing until nginx re-reads
   * it, so this reloads nginx when it is running.
   */
  setSitePhp: (site: string, version: string | null) => Promise<ActionOutcome>;
  openSiteUrl: (site: string, options?: { force?: boolean }) => Promise<ActionOutcome>;
  /** `quiet` only speaks up when it fails, for a reload that is part of something else. */
  reloadNginx: (options?: { quiet?: boolean }) => Promise<ActionOutcome>;

  /** Per-site TLS (Phase B). Reload nginx when it is running. */
  secureSite: (site: string) => Promise<ActionOutcome>;
  unsecureSite: (site: string) => Promise<ActionOutcome>;

  // TLS CA
  loadTlsStatus: () => Promise<void>;
  ensureTlsCa: () => Promise<void>;
  /**
   * Trust the local CA in the System keychain.
   *
   * `run=false` returns the argv so the UI can preview before confirming.
   * `run=true` triggers the osascript admin prompt via `bootstrap::build_osascript_command`.
   */
  trustTlsCa: (options?: { run?: boolean }) => Promise<TrustCaResult | null>;

  // Recent events + clear
  clearRecentEvents: () => void;

  // Standalone runtime (Badami-owned binaries + MariaDB datadir)
  provisionStatus: ProvisionStatus | null;
  shellIntegration: ShellIntegrationStatus | null;
  shellIntegrationBusy: boolean;
  /** How the last change of the PATH ended */
  shellNote: { ok: boolean; title: string; detail?: string } | null;
  /** Name of the site that was just added */
  freshSite: string | null;
  provisionPlan: ProvisionItem[];
  provisionBusy: boolean;
  /** What is being installed, such as "PHP 8.5". */
  installing: string | null;
  migrationPreflight: MigrationPreflight | null;
  migrationResult: MigrationResult | null;
  migrationBusy: boolean;
  /** Null until the first successful load. */
  updateSources: UpdateSource[] | null;
  /** Use or Remove running for a version — see `runtimeKey`. */
  runtimeBusy: Record<string, boolean>;

  loadProvisionStatus: () => Promise<void>;
  loadShellIntegration: () => Promise<void>;
  installShellIntegration: () => Promise<void>;
  uninstallShellIntegration: () => Promise<void>;
  loadProvisionPlan: () => Promise<void>;
  provisionRuntime: (roles?: string[]) => Promise<ProvisionReport | null>;
  selectRuntimeVersion: (role: string, version: string) => Promise<ActionOutcome>;
  loadDatadirPreflight: (source?: string) => Promise<void>;
  migrateDatadir: (options?: { source?: string; confirm?: boolean }) => Promise<MigrationResult | null>;
  loadUpdateSources: () => Promise<void>;
  installRuntimeFromUpstream: (sourceId: string) => Promise<ActionOutcome>;
  uninstallRuntimeVersion: (role: string, version: string) => Promise<ActionOutcome>;

  // Import

  // Doctor / bootstrap
  runDoctor: (options?: { force?: boolean }) => Promise<void>;
  /** False when the status could not be read. */
  loadBootstrapStatus: (tld?: string) => Promise<boolean>;
  bootstrapInstall: (request: BootstrapInstallRequest) => Promise<void>;
  bootstrapUninstall: (
    request: BootstrapUninstallRequest,
  ) => Promise<BootstrapUninstallResult | null>;

  // Settings
  loadSettings: () => Promise<void>;
  setSettingsDraft: (key: SettingsDraftKey, value: string) => void;
  /** Apply these stack settings at once. Keeps their draft when it fails. */
  applySettings: (changes: Partial<StackConfig>) => Promise<ActionOutcome>;

  // MariaDB → Database module registration
  /** The caller says how it ended: it may have a dialog open. No `connectionId` means it failed. */
  registerMariaDb: (password?: string) => Promise<RegisterMariaDbResult>;

  // Site ↔ project link (local_dev_sites.project_id)
  linkSiteToProject: (site: SiteInfo, projectId: string | null) => Promise<ActionOutcome>;
}

function serviceLabel(serviceId: string): string {
  return (
    useLocalDevStore.getState().services.find((s) => s.id === serviceId)?.label ?? serviceId
  );
}

/**
 * Default log source.
 *
 * Was `services[0]`, which is whatever `build_specs_from_discovery` pushes
 * first — dnsmasq. That is arbitrary, and since dnsmasq moved to the infra strip
 * it is not even in the service grid. nginx is the honest default: every request
 * enters through it, so its error log is where a broken site shows up first.
 */
function defaultLogService(services: ServiceStatusReport[]): string | null {
  const nginx = services.find((s) => s.kind.kind === "nginx" || s.id === "nginx");
  if (nginx) return nginx.id;
  return services[0]?.id ?? null;
}

function applyServices(services: ServiceStatusReport[]) {
  const { selectedServiceId: prev, startErrors, startedAt } = useLocalDevStore.getState();
  const selectedStillValid = prev != null && services.some((s) => s.id === prev);
  const selectedServiceId = selectedStillValid ? prev : defaultLogService(services);
  const running = new Set(services.filter((s) => isServiceRunning(s.status)).map((s) => s.id));
  return {
    services,
    selectedServiceId,
    startErrors: Object.fromEntries(Object.entries(startErrors).filter(([id]) => !running.has(id))),
    startedAt: Object.fromEntries(Object.entries(startedAt).filter(([id]) => running.has(id))),
    error: null as string | null,
  };
}

/** Installed PHP tags, deduped so a version is never listed twice. */
function mergedPhpTags(discovery: DiscoveryReport | null): string[] {
  const tags = (discovery?.badami?.php_versions ?? []).map((v) => v.tag);
  return Array.from(new Set(tags));
}

/** Latest request per loader, so an old answer never replaces a newer one. */
const requests: Record<string, number> = {};
function beginRequest(key: string): () => boolean {
  const id = (requests[key] ?? 0) + 1;
  requests[key] = id;
  return () => requests[key] === id;
}

/** Status requests in flight; the poller waits for them. */
let statusPending = 0;

/** A forced doctor run arrived while one was running. */
let doctorRerun = false;

/** Remember why a load failed, or forget it after a success. */
function setLoadError(key: LoadKey, err?: unknown) {
  const { loadErrors } = useLocalDevStore.getState();
  if (err !== undefined) {
    console.error(`Local Dev: loading ${key} failed`, err);
    useLocalDevStore.setState({ loadErrors: { ...loadErrors, [key]: errMessage(err) } });
  } else if (loadErrors[key] !== undefined) {
    const next = { ...loadErrors };
    delete next[key];
    useLocalDevStore.setState({ loadErrors: next });
  }
}

/** Any start, stop, or restart is running. */
export function isStackBusy(
  s: Pick<LocalDevState, "stackBusy" | "serviceBusy" | "groupBusy">,
): boolean {
  return (
    s.stackBusy || Object.keys(s.serviceBusy).length > 0 || Object.keys(s.groupBusy).length > 0
  );
}

function stackActionBlocked(state: LocalDevState): boolean {
  if (!isStackBusy(state)) return false;
  toast.message("Local Dev is still busy", {
    description: "Wait for the current action to finish, then try again.",
  });
  return true;
}

export const useLocalDevStore = create<LocalDevState>((set, get) => ({
  services: [],
  discovery: null,
  sitesResult: null,
  doctorReport: null,
  doctorRanAt: null,
  bootstrapStatus: null,
  bootstrapResult: null,
  bootstrapUninstallResult: null,
  dnsProbe: null,
  tlsStatus: null,
  provisionStatus: null,
  shellIntegration: null,
  shellIntegrationBusy: false,
  provisionPlan: [],
  provisionBusy: false,
  installing: null,
  migrationPreflight: null,
  migrationResult: null,
  migrationBusy: false,
  updateSources: null,
  settings: {},
  stackBusy: false,
  serviceBusy: {},
  groupBusy: {},
  run: null,
  startErrors: {},
  startedAt: {},
  startedIn: null,
  sitesLoading: false,
  siteBusy: {},
  doctorBusy: false,
  bootstrapBusy: false,
  tlsBusy: false,
  settingsBusy: false,
  settingsNote: null,
  shellNote: null,
  freshSite: null,
  settingsDraft: {},
  runtimeBusy: {},
  loadErrors: {},
  tab: "services",
  registerBusy: false,
  fixBusy: {},
  loading: false,
  error: null,
  selectedServiceId: null,
  logTail: null,
  logLoading: false,
  logsOpen: false,
  logFollow: true,
  logMode: "tail",
  problemsReport: null,
  problemsLoading: false,
  recentEvents: [],

  setSelectedServiceId: (id) => set({ selectedServiceId: id }),
  setLogsOpen: (open) => set({ logsOpen: open }),
  setLogFollow: (follow) => set({ logFollow: follow }),
  setLogMode: (mode) => set({ logMode: mode }),

  setTab: (tab) => set({ tab }),

  fetchProblems: async () => {
    if (get().problemsLoading) return;
    set({ problemsLoading: true });
    try {
      const problemsReport = await invoke<ProblemsReport>("ld_log_problems", {
        scanLines: 400,
        maxPerService: 20,
      });
      set({ problemsReport });
      setLoadError("problems");
    } catch (err) {
      setLoadError("problems", err);
    } finally {
      set({ problemsLoading: false });
    }
  },

  revealServiceLog: (serviceId) => {
    const { selectedServiceId, logsOpen, logMode } = get();
    // Force `tail`: the caller wants this service's log, and leaving the pane in
    // Problems mode would show a cross-service scan instead.
    set({ selectedServiceId: serviceId, logsOpen: true, logMode: "tail" });
    // Any other change makes the pane load the log by itself.
    if (logsOpen && logMode === "tail" && selectedServiceId === serviceId) {
      void get().fetchLogs(serviceId);
    }
  },

  openServiceLog: (serviceId) => {
    get().revealServiceLog(serviceId);
    set({ tab: "services" });
    useAppTabStore.getState().openPath("/local-dev");
  },

  refreshStatus: async () => {
    const isLatest = beginRequest("status");
    statusPending += 1;
    try {
      const services = await invoke<ServiceStatusReport[]>("ld_service_status", {
        serviceId: null,
      });
      if (isLatest()) set(applyServices(services));
    } catch (err) {
      if (isLatest()) set({ error: errMessage(err) });
    } finally {
      statusPending -= 1;
    }
  },

  discover: async () => {
    set({ loading: true });
    try {
      const discovery = await invoke<DiscoveryReport>("ld_discover");
      set({ discovery, loading: false, error: null });
      setLoadError("discovery");
    } catch (err) {
      set({ loading: false });
      setLoadError("discovery", err);
    }
  },

  startService: (serviceId) => runServiceAction(serviceId, "start"),
  stopService: (serviceId) => runServiceAction(serviceId, "stop"),
  /** What a dev reaches for after editing php.ini or an nginx conf. */
  restartService: (serviceId) => runServiceAction(serviceId, "restart"),

  /**
   * Start every required member of a group, in dependency order.
   *
   * For `web` that means all required FPM pools **before** nginx: nginx up
   * without a pool answers 502 on every request, so the group is the smallest
   * unit worth exposing as a control.
   */
  startGroup: (group) => runGroupAction(group, "start"),

  /** Stop every *running* member — including non-required extras, so "Stop" leaves nothing behind. */
  stopGroup: (group) => runGroupAction(group, "stop"),

  restartGroup: (group) => runGroupAction(group, "restart"),

  startStack: () => runStackAction("start"),
  stopStack: () => runStackAction("stop"),
  restartStack: () => runStackAction("restart"),
  cancelRun: () => patchRun({ cancelled: true }),
  dismissStartError: (serviceId) =>
    set((s) => ({ startErrors: without(s.startErrors, serviceId) })),

  fetchLogs: async (serviceId, lines = 200) => {
    const isLatest = beginRequest("logs");
    set({ logLoading: true });
    try {
      const logTail = await invoke<LogTailResult>("ld_log_tail", {
        serviceId,
        lines,
      });
      if (!isLatest()) return;
      set({ logTail });
      setLoadError("logs");
    } catch (err) {
      if (isLatest()) setLoadError("logs", err);
    } finally {
      if (isLatest()) set({ logLoading: false });
    }
  },

  refreshSpecs: async () => {
    const isLatest = beginRequest("status");
    statusPending += 1;
    try {
      const services = await invoke<ServiceStatusReport[]>("ld_refresh_specs");
      if (isLatest()) set(applyServices(services));
    } catch (err) {
      // Fall back to a plain status read so the UI is never left blank.
      console.error("ld_refresh_specs failed", err);
      await get().refreshStatus();
    } finally {
      statusPending -= 1;
    }
  },

  // ── DNS state + repair ─────────────────────────────────────────────

  /**
   * Live resolve probe. Silent on failure — the returned report already carries
   * `healthy: false`, and this runs on tab activation as background state.
   */
  probeDns: async () => {
    try {
      const settings = get().settings;
      const dnsProbe = await invoke<DnsProbeResult>("ld_dns_probe", {
        tld: settings.tld || get().sitesResult?.tld || null,
        loopback: settings.loopback || get().sitesResult?.loopback || null,
      });
      set({ dnsProbe });
    } catch (err) {
      console.error("ld_dns_probe failed", err);
    }
  },

  /**
   * Repair the port disagreement between `/etc/resolver/<tld>` and dnsmasq.conf.
   *
   * The resolver file is the side we must not touch — rewriting it needs root,
   * and macOS already reads it. So dnsmasq moves to match it. Only dnsmasq.conf
   * is rewritten (`ld_generate_dnsmasq_conf`), never nginx or FPM: repairing DNS
   * must not re-emit unrelated config behind the user's back.
   */
  fixDnsPortMismatch: async () => {
    await runFix("dns", "Repairing DNS", "Couldn't repair DNS", get().fixDnsPortMismatch, async (job) => {
      await get().loadBootstrapStatus();
      const bootstrap = get().bootstrapStatus;
      if (!bootstrap) throw new Error("The DNS setup could not be read.");
      const setUp = { label: "Set up DNS", run: () => openTab("settings") };
      if (!bootstrap.resolver_present) {
        job.fail("DNS isn't set up yet", `${bootstrap.resolver_path} is missing.`, setUp);
        return;
      }

      const port = bootstrap.resolver_effective_port;
      if (port < 1024) {
        // :53 cannot be bound unprivileged, so matching it means a LaunchDaemon
        // rather than a conf rewrite. Say so instead of writing a conf that
        // will fail to start.
        job.fail("DNS needs the admin setup", `Only an admin helper can use port ${port}.`, setUp);
        return;
      }

      const settings = get().settings;
      await invoke<GenerateConfigsResult>("ld_generate_dnsmasq_conf", {
        tld: settings.tld || get().sitesResult?.tld || null,
        loopback: settings.loopback || get().sitesResult?.loopback || null,
        dnsPort: port,
      });

      // Before touching the service: the cached spec still holds the old port,
      // so its health probe would target a port nothing listens on and report a
      // perfectly good dnsmasq as stopped.
      await get().refreshSpecs();

      // Restart rather than start: a dnsmasq left over on the old port would
      // keep its socket and silently keep failing to answer.
      const dns = get().services.find((s) => s.id === "dnsmasq");
      job.update("Starting DNS");
      setServiceBusy("dnsmasq", "start");
      const { failure, timedOut } = await runServiceCommand(
        dns && isServiceRunning(dns.status) ? "restart" : "start",
        "dnsmasq",
      ).finally(() => setServiceBusy("dnsmasq", null));
      if (failure) {
        reportStartFailure(job, "dnsmasq", failure);
        if (timedOut) return;
      }
      await get().refreshStatus();
      await get().probeDns();
      await get().loadBootstrapStatus();
      if (!failure) {
        if (get().dnsProbe?.healthy) {
          job.succeed("DNS works again", `It answers on port ${port}.`);
        } else {
          job.fail("DNS runs, but addresses don't resolve yet", get().dnsProbe?.error, {
            label: "Open Doctor",
            run: () => openTab("doctor"),
          });
        }
      }
      await get().runDoctor({ force: true });
    });
  },

  // ── HTTP port switch (Mode A :8080 ↔ Mode B :80) ───────────────────

  applyHttpPort: async (port) => {
    await applyStackConfig({ port });
  },

  // ── Doctor fix actions (turn hints into buttons) ───────────────────

  generateConfigs: () =>
    runFix(
      "configs",
      "Rebuilding the configs",
      "Couldn't rebuild the configs",
      get().generateConfigs,
      async (job) => {
        await get().loadBootstrapStatus();
        const { written, failedSites } = await writeConfigs(currentStackConfig(get()));
        await get().refreshSpecs();
        if (failedSites.length > 0) {
          job.fail(
            `${plural(failedSites.length, "site config")} not updated`,
            failedSites.slice(0, 2).join(", "),
            { label: "Try again", run: () => void get().generateConfigs() },
          );
        } else {
          job.succeed("Configs rebuilt", `${plural(written.length, "file")}. Reload nginx to use them.`);
        }
        await get().runDoctor({ force: true });
      },
    ),

  installRuntimeResources: async () => {
    await runFix(
      "resources",
      "Installing the runtime files",
      "Couldn't install the runtime files",
      get().installRuntimeResources,
      async (job) => {
        const result = await invoke<InstallResourcesResult>("ld_install_runtime_resources");
        job.succeed("Runtime files installed", `${plural(result.copied_files, "file")} copied`);
        await get().runDoctor({ force: true });
      },
    );
  },

  revealLogsDir: async () => {
    const dir = get().doctorReport?.logs.logs_dir ?? get().discovery?.runtime_paths.logs;
    if (!dir) {
      toast.error("The logs folder isn't known yet", { description: "Run the Doctor once, then try again." });
      return;
    }
    try {
      await openInOS(dir);
    } catch (err) {
      toastError("Couldn't open the logs folder", err);
    }
  },

  // ── Sites ──────────────────────────────────────────────────────────

  listSites: async () => {
    const isLatest = beginRequest("sites");
    set({ sitesLoading: true });
    try {
      const sitesResult = await invoke<ListSitesResult>("ld_list_sites");
      if (!isLatest()) return;
      set({ sitesResult });
      setLoadError("sites");
    } catch (err) {
      if (isLatest()) setLoadError("sites", err);
    } finally {
      if (isLatest()) set({ sitesLoading: false });
    }
  },

  parkPath: async (path) => {
    markSiteBusy(SITE_ACTION_PARK, true);
    try {
      const result = await invoke<ParkResult>("ld_park", { path });
      // Persist park path when possible
      try {
        const existing = await getParkPaths();
        if (!existing.some((p) => p.path === result.path)) {
          await createParkPath(result.path);
        }
      } catch {
        /* DB optional */
      }
      await get().listSites();
      const added = (get().sitesResult?.sites ?? []).filter((x) => x.park_path === result.path).length;
      toast.success("Folder parked", { description: added > 0 ? plural(added, "site") : "It has no projects yet" });
      return done();
    } catch (err) {
      return failed(err);
    } finally {
      markSiteBusy(SITE_ACTION_PARK, false);
    }
  },

  unparkPath: async (path) => {
    const key = parkActionKey(path);
    markSiteBusy(key, true);
    try {
      const result = await invoke<ParkResult>("ld_unpark", { path });
      toast.success("Folder unparked", { description: result.path });
      await get().listSites();
      return done();
    } catch (err) {
      return failed(err);
    } finally {
      markSiteBusy(key, false);
    }
  },

  linkSite: async (site, path) => {
    markSiteBusy(SITE_ACTION_LINK, true);
    try {
      const result = await invoke<LinkResult>("ld_link", { site, path });
      try {
        const tld = get().sitesResult?.tld ?? "test";
        const existing = await getSiteByNameTld(site, tld);
        if (existing) {
          await updateSite(existing.id, { path, kind: "linked" });
        } else {
          await createSite({ name: site, path, kind: "linked", tld });
        }
      } catch {
        /* DB optional */
      }
      await get().listSites();
      set({ freshSite: result.site });
      toast.success(`${hostOf(result.site)} added`, {
        action: { label: "Open", onClick: () => void get().openSiteUrl(result.site) },
      });
      return done();
    } catch (err) {
      return failed(err);
    } finally {
      markSiteBusy(SITE_ACTION_LINK, false);
    }
  },

  unlinkSite: async (site) => {
    const key = siteActionKey(site);
    const path = get().sitesResult?.sites.find((x) => x.name === site && x.kind === "linked")?.path;
    markSiteBusy(key, true);
    try {
      await invoke<LinkResult>("ld_unlink", { site });
      toast.success(`${hostOf(site)} unlinked`, {
        action: path
          ? {
              label: "Undo",
              onClick: () =>
                void get()
                  .linkSite(site, path)
                  .then(({ error }) => {
                    if (error) toastError(`Couldn't link ${hostOf(site)} again`, error);
                  }),
            }
          : undefined,
      });
      await get().listSites();
      return done();
    } catch (err) {
      return failed(err);
    } finally {
      markSiteBusy(key, false);
    }
  },

  isolatePhp: async (site, version) => {
    const key = siteActionKey(site);
    markSiteBusy(key, true);
    try {
      const result = await invoke<IsolateResult>("ld_isolate_php", { site, version });
      if (result.refused) {
        const reason = result.notes.slice(0, 2).join(" · ") || "This version is not installed.";
        toastError(`Couldn't switch ${hostOf(site)} to PHP ${version}`, reason);
        return failed(reason);
      }
      toast.success(`${hostOf(site)} uses PHP ${version}`);
      try {
        const tld = get().sitesResult?.tld ?? "test";
        const existing = await getSiteByNameTld(site, tld);
        if (existing) {
          await updateSite(existing.id, { php_version: version });
        }
      } catch {
        /* DB optional */
      }
      await get().listSites();
      return done();
    } catch (err) {
      toastError(`Couldn't switch ${hostOf(site)} to PHP ${version}`, err);
      return failed(err);
    } finally {
      markSiteBusy(key, false);
    }
  },

  unisolatePhp: async (site) => {
    const key = siteActionKey(site);
    markSiteBusy(key, true);
    try {
      await invoke<IsolateResult>("ld_unisolate", { site });
      toast.success(`${hostOf(site)} uses the default PHP`);
      try {
        const tld = get().sitesResult?.tld ?? "test";
        const existing = await getSiteByNameTld(site, tld);
        if (existing) {
          await updateSite(existing.id, { php_version: null });
        }
      } catch {
        /* DB optional */
      }
      await get().listSites();
      return done();
    } catch (err) {
      toastError("Couldn't go back to the default PHP", err);
      return failed(err);
    } finally {
      markSiteBusy(key, false);
    }
  },

  setSitePhp: async (site, version) => {
    const outcome = await (version === null
      ? get().unisolatePhp(site)
      : get().isolatePhp(site, version));
    if (outcome.error) return outcome;
    return done(await reloadRunningNginx());
  },

  openSiteUrl: async (site, options) => {
    const force = options?.force ?? false;
    try {
      const result = await invoke<OpenSiteUrlResult>("ld_open_site_url", {
        site,
        force,
      });
      await openInOS(result.url);
      return done();
    } catch (err) {
      // DNS gate: backend prefixes the error so the UI can offer an opt-out
      // without reasoning about the message body. "Open anyway" re-invokes
      // with force=true (bypasses the probe entirely); "Open Doctor" jumps to
      // the DNS section. Rust still refuses invalid site names regardless of
      // force, which is why we don't just retry blindly.
      const dnsDetail = parseDnsUnhealthyError(err);
      if (dnsDetail) {
        const answer = await askQuestion({
          title: `${hostOf(site)} doesn't resolve`,
          description: `${dnsDetail}\nThe Doctor can find out why. You can also open the address as it is.`,
          icon: Globe,
          tone: "amber",
          confirmLabel: "Open Doctor",
          altLabel: "Open anyway",
        });
        if (answer === "alt") return get().openSiteUrl(site, { force: true });
        // Subscribers switch to the Doctor tab, also when Local Dev isn't open yet.
        if (answer === "confirm") openDoctorEmitter.emit();
        return failed(dnsDetail);
      }
      toastError(`Couldn't open ${hostOf(site)}`, err);
      return failed(err);
    }
  },

  reloadNginx: async (options) => {
    markSiteBusy(SITE_ACTION_NGINX, true);
    try {
      const result = await invoke<ReloadNginxResult>("ld_reload_nginx");
      if (result.ok && result.reloaded) {
        if (!options?.quiet) toast.success("nginx reloaded");
        return done();
      }
      if (!result.test_ok) {
        const reason = result.stderr || result.stdout || result.notes.join(" · ");
        toastError("The nginx config has a mistake", reason);
        return failed(reason);
      }
      const reason = result.notes.slice(0, 2).join(" · ") || result.stderr;
      toast.warning("nginx reloaded only in part", { description: reason || undefined });
      return failed(reason || "nginx did not reload");
    } catch (err) {
      toastError("Couldn't reload nginx", err);
      return failed(err);
    } finally {
      markSiteBusy(SITE_ACTION_NGINX, false);
    }
  },

  // ── TLS (Phase B — `ld_secure` / `ld_unsecure` / `ld_tls_*`) ──────

  secureSite: async (site) => {
    const key = siteActionKey(site);
    markSiteBusy(key, true);
    try {
      const result = await invoke<SecureSiteCommandResult>("ld_secure", { site });
      toast.success(`${result.site}.${result.tld} uses HTTPS now`, {
        description: result.notes.find((n) => n.includes("trust")),
      });
      // Persist to local DB so project panels pick it up without re-listing.
      try {
        const tld = result.tld;
        const existing = await getSiteByNameTld(site, tld);
        if (existing) {
          await updateSite(existing.id, { secured: 1 });
        }
      } catch {
        /* DB optional */
      }
      // The conf changed — reload nginx when it is running, otherwise the
      // new HTTPS listener is inert until the next start.
      const notes = await reloadRunningNginx();
      await get().listSites();
      await get().loadTlsStatus();
      return done(notes);
    } catch (err) {
      toastError("Couldn't turn on HTTPS", err);
      return failed(err);
    } finally {
      markSiteBusy(key, false);
    }
  },

  unsecureSite: async (site) => {
    const key = siteActionKey(site);
    markSiteBusy(key, true);
    try {
      const result = await invoke<SecureSiteCommandResult>("ld_unsecure", { site });
      const host = `${result.site}.${result.tld}`;
      if (result.action === "noop") toast.message(`HTTPS is already off for ${host}`);
      else toast.success(`HTTPS is off for ${host}`);
      try {
        const tld = result.tld;
        const existing = await getSiteByNameTld(site, tld);
        if (existing) {
          await updateSite(existing.id, { secured: 0 });
        }
      } catch {
        /* DB optional */
      }
      const notes = await reloadRunningNginx();
      await get().listSites();
      await get().loadTlsStatus();
      return done(notes);
    } catch (err) {
      toastError("Couldn't turn off HTTPS", err);
      return failed(err);
    } finally {
      markSiteBusy(key, false);
    }
  },

  loadTlsStatus: async () => {
    try {
      // skip_live=false so the "CA trusted" badge reflects the real keychain
      // state. The subprocess is cheap and only runs on explicit TLS panel
      // loads, not the status poller.
      const tlsStatus = await invoke<TlsStatus>("ld_tls_status", {
        skipLive: false,
      });
      set({ tlsStatus });
      setLoadError("tls");
    } catch (err) {
      setLoadError("tls", err);
    }
  },

  ensureTlsCa: async () => {
    set({ tlsBusy: true });
    const job = startJob("Creating the certificate authority", { open: "settings" });
    try {
      const tlsStatus = await invoke<TlsStatus>("ld_tls_ensure_ca");
      set({ tlsStatus });
      job.succeed(
        "Certificate authority ready",
        tlsStatus.ca_trusted ? "Your Mac already trusts it" : "Trust it next to avoid warnings",
      );
    } catch (err) {
      job.fail("Couldn't create the certificate authority", err, {
        label: "Try again",
        run: () => void get().ensureTlsCa(),
      });
    } finally {
      set({ tlsBusy: false });
    }
  },

  trustTlsCa: async (options) => {
    const run = options?.run ?? false;
    set({ tlsBusy: true });
    setLoadError("trust");
    // Without `run` it only returns the command, for the user to confirm.
    const job = run
      ? startJob("Trusting the certificate authority", { slowDetail: PASSWORD_WAIT, open: "settings" })
      : null;
    const retry = { label: "Try again", run: () => void get().trustTlsCa({ run: true }) };
    try {
      const result = await invoke<TrustCaResult>("ld_tls_trust_ca", { run });
      if (!job) return result;
      if (result.executed) {
        job.succeed("Certificate authority trusted", "https sites open without warnings now");
      } else {
        job.fail("The certificate authority isn't trusted yet", result.notes.slice(0, 2).join(" "), retry);
      }
      await get().loadTlsStatus();
      return result;
    } catch (err) {
      if (job) job.fail("Couldn't trust the certificate authority", err, retry);
      else setLoadError("trust", err);
      return null;
    } finally {
      set({ tlsBusy: false });
    }
  },

  clearRecentEvents: () => set({ recentEvents: [] }),

  // Standalone runtime

  loadProvisionStatus: async () => {
    try {
      const provisionStatus = await invoke<ProvisionStatus>("ld_provision_status");
      set({ provisionStatus });
      setLoadError("provision");
    } catch (err) {
      setLoadError("provision", err);
    }
  },

  loadProvisionPlan: async () => {
    try {
      const provisionPlan = await invoke<ProvisionItem[]>("ld_provision_plan");
      set({ provisionPlan });
    } catch (err) {
      console.error("ld_provision_plan failed", err);
    }
  },

  provisionRuntime: async (roles) => {
    set({ provisionBusy: true });
    const job = startJob("Installing the runtime", { slowDetail: "Copying large files", open: "settings" });
    const retry = { label: "Try again", run: () => void get().provisionRuntime(roles) };
    try {
      const report = await invoke<ProvisionReport>("ld_provision_runtime", {
        roles: roles ?? null,
      });
      const failed = report.outcomes.filter((o) => !o.ok);
      await get().loadProvisionPlan();
      const notes = await syncRuntimeChange();
      if (failed.length > 0) {
        job.fail(
          `${plural(failed.length, "part")} not installed`,
          failed
            .map((o) => `${o.role} ${o.version}: ${o.error ?? "unknown error"}`)
            .slice(0, 2)
            .join(", "),
          retry,
        );
      } else if (notes.length > 0) {
        job.fail("Installed, but the configs weren't updated", notes[0], rebuildConfigs);
      } else {
        job.succeed("Runtime installed", plural(report.outcomes.length, "part"));
      }
      return report;
    } catch (err) {
      job.fail("Couldn't install the runtime", err, retry);
      return null;
    } finally {
      set({ provisionBusy: false });
    }
  },

  loadShellIntegration: async () => {
    try {
      const status = await invoke<ShellIntegrationStatus>("ld_shell_integration_status");
      set({ shellIntegration: status });
      setLoadError("shell");
    } catch (err) {
      setLoadError("shell", err);
    }
  },

  installShellIntegration: async () => {
    if (get().shellIntegrationBusy) return;
    set({ shellIntegrationBusy: true, shellNote: null });
    try {
      const result = await invoke<ShellIntegrationResult>("ld_shell_integration_install");
      await get().loadShellIntegration();
      set({
        shellNote: {
          ok: true,
          title: `${plural(result.commands.length, "command")} added to your PATH`,
          detail: result.notes[result.notes.length - 1],
        },
      });
    } catch (err) {
      console.error("ld_shell_integration_install failed", err);
      set({ shellNote: { ok: false, title: "Couldn't add to your PATH", detail: errMessage(err) } });
    } finally {
      set({ shellIntegrationBusy: false });
    }
  },

  uninstallShellIntegration: async () => {
    if (get().shellIntegrationBusy) return;
    set({ shellIntegrationBusy: true, shellNote: null });
    try {
      await invoke<ShellIntegrationResult>("ld_shell_integration_uninstall");
      await get().loadShellIntegration();
      set({ shellNote: { ok: true, title: "Removed from your PATH" } });
    } catch (err) {
      console.error("ld_shell_integration_uninstall failed", err);
      set({ shellNote: { ok: false, title: "Couldn't remove from your PATH", detail: errMessage(err) } });
    } finally {
      set({ shellIntegrationBusy: false });
    }
  },

  selectRuntimeVersion: (role, version) =>
    withRuntimeBusy(role, version, async () => {
      const name = `${roleName(role)} ${version}`;
      const job = startJob(`Switching to ${name}`, { open: "settings" });
      try {
        const manifest = await invoke<RuntimeManifest>("ld_provision_select", {
          role,
          version,
        });
        set((s) =>
          s.provisionStatus ? { provisionStatus: { ...s.provisionStatus, manifest } } : {},
        );
        const notes = await syncRuntimeChange();
        const restart = restartAction(role, version);
        if (notes.length > 0) job.fail(`${name} selected, with something to look at`, notes.join(" "), restart);
        else if (restart) job.ask(`${name} selected`, "Restart the service to run it", restart);
        else job.succeed(`${name} selected`);
        return done(notes);
      } catch (err) {
        job.fail(`Couldn't switch to ${name}`, err);
        return failed(err);
      }
    }),

  loadDatadirPreflight: async (source) => {
    try {
      const migrationPreflight = await invoke<MigrationPreflight>(
        "ld_datadir_preflight",
        { source: source ?? null },
      );
      set({ migrationPreflight });
      setLoadError("preflight");
    } catch (err) {
      setLoadError("preflight", err);
    }
  },

  migrateDatadir: async (options) => {
    set({ migrationBusy: true });
    const job = startJob("Moving the MariaDB data", { slowDetail: "Copying and checking files", open: "settings" });
    try {
      const migrationResult = await invoke<MigrationResult>("ld_datadir_migrate", {
        source: options?.source ?? null,
        confirm: options?.confirm ?? false,
      });
      set({ migrationResult });
      if (!migrationResult.ok) {
        job.fail(
          "Some database files didn't verify",
          `${plural(migrationResult.failed_files.length, "file")} to check`,
          { label: "Show files", run: () => openTab("settings") },
        );
        return migrationResult;
      }
      // The wrapper my.cnf has to point at the new datadir before MariaDB
      // starts again.
      job.update("Updating the configs");
      const notes = await syncRuntimeChange();
      if (notes.length > 0) {
        job.fail("Data moved, but the configs weren't updated", notes[0], rebuildConfigs);
      } else {
        const seconds = (migrationResult.elapsed_ms / 1000).toFixed(1);
        job.succeed(
          "MariaDB data moved",
          `${migrationResult.cloned ? "Cloned" : "Copied"} in ${seconds} seconds`,
        );
      }
      return migrationResult;
    } catch (err) {
      job.fail("Couldn't move the MariaDB data", err, {
        label: "Try again",
        run: () => void get().migrateDatadir(options),
      });
      return null;
    } finally {
      set({ migrationBusy: false });
    }
  },

  loadUpdateSources: async () => {
    try {
      const updateSources = await invoke<UpdateSource[]>("ld_runtime_sources");
      set({ updateSources });
      setLoadError("sources");
    } catch (err) {
      setLoadError("sources", err);
    }
  },

  installRuntimeFromUpstream: async (sourceId) => {
    if (get().provisionBusy) return failed(BUSY);
    const source = get().updateSources?.find((s) => s.id === sourceId);
    const name = source ? `${roleName(source.role)} ${source.version}` : "the new version";
    set({ provisionBusy: true, installing: name });
    const job = startJob(`Installing ${name}`, {
      detail: "Downloading and checking",
      slowDetail: "Large downloads can take a few minutes",
      open: "settings",
    });
    try {
      const { role, version, selected } = await invoke<RuntimeComponent>("ld_runtime_install", {
        sourceId,
      });
      job.update("Updating the configs");
      const notes = await syncRuntimeChange();
      const restart = restartAction(role, version);
      const title = `${roleName(role)} ${version} is installed`;
      if (notes.length > 0) job.fail(title, notes[0], rebuildConfigs);
      // Only MariaDB does that, to keep the data in its present format
      else if (!selected) job.succeed(title, "Press Use beside it to switch");
      else if (restart) {
        job.ask(title, "Restart the service to use it", restart);
      } else job.succeed(title, "Ready to start");
      return done(notes);
    } catch (err) {
      job.fail(`Couldn't install ${name}`, err, {
        label: "Try again",
        run: () => void get().installRuntimeFromUpstream(sourceId),
      });
      return failed(err);
    } finally {
      set({ provisionBusy: false, installing: null });
    }
  },

  uninstallRuntimeVersion: (role, version) =>
    withRuntimeBusy(role, version, async () => {
      const name = `${roleName(role)} ${version}`;
      const job = startJob(`Removing ${name}`, { open: "settings" });
      try {
        const manifest = await invoke<RuntimeManifest>("ld_runtime_uninstall", {
          role,
          version,
        });
        set((s) =>
          s.provisionStatus ? { provisionStatus: { ...s.provisionStatus, manifest } } : {},
        );
        const notes = await syncRuntimeChange();
        if (notes.length > 0) job.fail(`${name} removed, with something to look at`, notes.join(" "));
        else job.succeed(`${name} removed`);
        return done(notes);
      } catch (err) {
        job.fail(`Couldn't remove ${name}`, err);
        return failed(err);
      }
    }),

  // ── Doctor / bootstrap ─────────────────────────────────────────────

  /**
   * Run diagnostics, reusing a report younger than {@link DOCTOR_TTL_MS}.
   *
   * Doctor probes ports and shells out to `nginx -t`, so running it on every
   * tab mount made opening the Doctor tab stall. Mount passes no `force`; the
   * explicit "Run doctor" button passes `force: true`.
   */
  runDoctor: async (options) => {
    const force = options?.force ?? false;
    const { doctorReport, doctorRanAt, doctorBusy } = get();
    if (doctorBusy) {
      // The running check may have looked before the fix landed, so look again.
      if (force) doctorRerun = true;
      return;
    }
    if (!force && doctorReport && doctorRanAt && Date.now() - doctorRanAt < DOCTOR_TTL_MS) {
      return;
    }
    set({ doctorBusy: true });
    try {
      do {
        doctorRerun = false;
        const tld = get().settings.tld || get().sitesResult?.tld || undefined;
        const report = await invoke<DoctorReport>("ld_doctor", {
          request: tld ? { tld } : null,
        });
        set({ doctorReport: report, doctorRanAt: Date.now() });
      } while (doctorRerun);
      setLoadError("doctor");
    } catch (err) {
      setLoadError("doctor", err);
    } finally {
      doctorRerun = false;
      set({ doctorBusy: false });
    }
  },

  loadBootstrapStatus: async (tld) => {
    const isLatest = beginRequest("bootstrap");
    try {
      const bootstrapStatus = await invoke<BootstrapStatus>("ld_bootstrap_status", {
        tld: tld ?? get().settings.tld ?? null,
      });
      if (isLatest()) {
        set({ bootstrapStatus });
        setLoadError("bootstrap");
      }
      return true;
    } catch (err) {
      if (isLatest()) setLoadError("bootstrap", err);
      return false;
    }
  },

  bootstrapInstall: async (request) => {
    if (get().bootstrapBusy) return;
    set({ bootstrapBusy: true });
    const what = SETUP_NAMES[request.package] ?? "Local Dev";
    const job = startJob(`Setting up ${what}`, { slowDetail: PASSWORD_WAIT, open: "settings" });
    const retry = { label: "Try again", run: () => void get().bootstrapInstall(request) };
    try {
      const bootstrapResult = await invoke<BootstrapInstallResult>("ld_bootstrap_install", {
        request: {
          package: request.package,
          dry_run: request.dry_run ?? true,
          tld: request.tld ?? get().settings.tld ?? null,
          loopback: request.loopback ?? get().settings.loopback ?? null,
          dns_port: request.dns_port ?? null,
          nginx_binary: request.nginx_binary ?? null,
          dnsmasq_binary: request.dnsmasq_binary ?? null,
          attempt_privileged_install: request.attempt_privileged_install ?? false,
        },
      });
      set({ bootstrapResult });
      const { notes } = bootstrapResult;
      if (bootstrapResult.dry_run) {
        job.succeed("Setup files written", "Nothing was installed yet");
      } else if (bootstrapResult.privileged_ok) {
        if (request.package.startsWith("dns") || request.package === "full") {
          await finishDnsSetup(job, request.package === "dns_high_port");
        } else {
          job.succeed(`${what} set up`);
        }
      } else if (bootstrapResult.privileged_attempted) {
        const cancelled = notes.some((n) => n.includes("(-128)"));
        job.fail(
          `Couldn't set up ${what}`,
          cancelled ? "You cancelled the password prompt." : notes.slice(0, 2).join(" "),
          retry,
        );
      } else {
        job.ask("One step left", "Run the command shown in Settings", {
          label: "Show it",
          run: () => openTab("settings"),
        });
      }
      await get().loadBootstrapStatus(request.tld ?? undefined);
      void get().probeDns();
    } catch (err) {
      job.fail(`Couldn't set up ${what}`, err, retry);
    } finally {
      set({ bootstrapBusy: false });
    }
  },

  bootstrapUninstall: async (request) => {
    if (get().bootstrapBusy || get().settingsBusy) return null;
    set({ bootstrapBusy: true });
    const dryRun = request.dry_run ?? false;
    const job = startJob("Removing the setup", { slowDetail: PASSWORD_WAIT, open: "settings" });
    // Read before the uninstall takes nginx down.
    const nginxRunning = get().services.some(
      (s) => s.id === "nginx" && isServiceRunning(s.status),
    );
    try {
      const result = await invoke<BootstrapUninstallResult>("ld_bootstrap_uninstall", {
        request: {
          package: request.package,
          dry_run: dryRun,
          confirm_resolver: request.confirm_resolver ?? false,
          tld: request.tld ?? get().settings.tld ?? null,
        },
      });
      set({ bootstrapUninstallResult: result });

      if (result.dry_run) {
        job.succeed("Nothing removed yet", `${plural(result.steps.length, "step")} planned`);
      } else if (result.executed) {
        job.succeed("Setup removed", result.labels.join(", "));
        if (request.package !== "http_80") {
          await setLocalDevSetting("dns_bootstrap_complete", "false");
          set((s) => ({ settings: { ...s.settings, dns_bootstrap_complete: "false" } }));
        }
        const port = get().bootstrapStatus?.nginx_listen_port ?? Number(get().settings.http_port);
        if ((request.package === "http_80" || request.package === "full") && port < 1024) {
          // Without the LaunchDaemon only an unprivileged port works.
          await applyStackConfig({ port: 8080 }, nginxRunning);
        }
      } else if (result.resolver_refused) {
        // The caller asks whether to remove the file anyway.
        job.drop();
      } else if (result.steps.length === 0) {
        job.succeed("Nothing to remove", result.notes[0]);
      } else if (result.notes.some((n) => n.includes("(-128)"))) {
        // The user closed the password question
        job.drop();
      } else {
        job.fail("The setup wasn't fully removed", result.notes.slice(0, 2).join(" "), {
          label: "Show steps",
          run: () => openTab("settings"),
        });
      }
      await Promise.all([
        get().loadBootstrapStatus(request.tld ?? undefined),
        get().refreshStatus(),
        get().probeDns(),
      ]);
      return result;
    } catch (err) {
      job.fail("Couldn't remove the setup", err, { label: "Open Settings", run: () => openTab("settings") });
      return null;
    } finally {
      set({ bootstrapBusy: false });
    }
  },

  // ── Settings ───────────────────────────────────────────────────────

  loadSettings: async () => {
    try {
      const rows = await getAllLocalDevSettings();
      set({ settings: Object.fromEntries(rows.map((r) => [r.key, r.value])) });
      setLoadError("settings");
    } catch (err) {
      setLoadError("settings", err);
    }
  },

  setSettingsDraft: (key, value) =>
    set((s) => ({ settingsDraft: { ...s.settingsDraft, [key]: value } })),

  applySettings: async (changes) => {
    const outcome = await applyStackConfig(changes);
    if (!outcome.error) {
      const settingsDraft = { ...get().settingsDraft };
      for (const key of Object.keys(changes)) delete settingsDraft[DRAFT_KEYS[key as keyof StackConfig]];
      set({ settingsDraft });
    }
    return outcome;
  },

  // ── MariaDB registration (Database module + keychain) ────────────

  registerMariaDb: async (password = "") => {
    set({ registerBusy: true });
    try {
      const result = await registerLocalMariaDbConnection(password);
      if (result.connectionId) {
        set((s) => ({
          settings: { ...s.settings, mariadb_connection_id: result.connectionId },
        }));
      }
      return result;
    } catch (err) {
      console.error("Couldn't add MariaDB to Database", err);
      return {
        connectionId: "",
        created: false,
        passwordSaved: false,
        needsPassword: false,
        message: errMessage(err),
      };
    } finally {
      set({ registerBusy: false });
    }
  },

  // ── Site ↔ project link ──────────────────────────────────────────

  linkSiteToProject: async (site, projectId) => {
    try {
      const tld = site.tld || get().sitesResult?.tld || "test";
      const kind: SiteKind =
        site.kind === "linked" || site.kind === "parked" ? site.kind : "parked";
      const existing = await getSiteByNameTld(site.name, tld);
      if (!existing) {
        if (!projectId) return done();
        if (!site.path) {
          const reason = "This site has no folder, so it can't belong to a project";
          toast.error(reason);
          return failed(reason);
        }
        await createSite({
          name: site.name,
          path: site.path,
          kind,
          tld,
          php_version: site.php_version,
          secured: site.secured ? 1 : 0,
          project_id: projectId,
        });
      } else {
        await updateSite(existing.id, { project_id: projectId });
      }
      const project = projectId ? await getProjectById(projectId) : undefined;
      toast.success(project ? `${site.name}.${tld} is in ${project.name}` : `${site.name}.${tld} is in no project now`);
      return done();
    } catch (err) {
      toastError("Couldn't change the project", err);
      return failed(err);
    }
  },
}));

/** "docs" as "docs.test" */
const hostOf = (site: string) => `${site}.${useLocalDevStore.getState().sitesResult?.tld ?? "test"}`;

/** Toggle one keyed site-action busy flag without touching the others. */
function markSiteBusy(key: string, busy: boolean) {
  useLocalDevStore.setState((s) => {
    const next = { ...s.siteBusy };
    if (busy) next[key] = true;
    else delete next[key];
    return { siteBusy: next };
  });
}

export type GroupAction = "start" | "stop" | "restart";

/** One action on several services. */
export interface LocalDevRun {
  action: GroupAction;
  /** In the order they are handled */
  ids: string[];
  /** Null while the supervisor handles all of them at once */
  current: string | null;
  settled: string[];
  /** The current service takes longer than usual */
  slow: boolean;
  /** Asked to stop after the current service */
  cancelled: boolean;
}

const newRun = (action: GroupAction, ids: string[]): LocalDevRun => ({
  action,
  ids,
  current: null,
  settled: [],
  slow: false,
  cancelled: false,
});

function patchRun(changes: Partial<LocalDevRun>) {
  useLocalDevStore.setState((s) => (s.run ? { run: { ...s.run, ...changes } } : {}));
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record };
  delete next[key];
  return next;
}

function setServiceBusy(serviceId: string, action: GroupAction | null) {
  useLocalDevStore.setState((s) => ({
    serviceBusy: action
      ? { ...s.serviceBusy, [serviceId]: action }
      : without(s.serviceBusy, serviceId),
  }));
}

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

const ROLE_NAMES: Record<string, string> = { php: "PHP", mariadb: "MariaDB", redis: "Redis", dnsmasq: "DNS" };
const roleName = (role: string) => ROLE_NAMES[role] ?? role;
const SETUP_NAMES: Record<string, string> = {
  dns_only: "DNS",
  dns_high_port: "DNS",
  http_80: "port 80",
  full: "DNS and port 80",
  resync: "the copies of the helpers",
};
const PASSWORD_WAIT = "macOS may be waiting for your password";

/** Name of a service in a sentence. */
export function serviceName(service: ServiceStatusReport): string {
  const php = phpVersionOf(service);
  if (php) return `PHP ${php}`;
  return service.id === "dnsmasq" ? "DNS" : service.label;
}
function nameOf(serviceId: string): string {
  const service = useLocalDevStore.getState().services.find((s) => s.id === serviceId);
  return service ? serviceName(service) : serviceId;
}

/** TCP port a service listens on. PHP pools use a socket instead. */
export function servicePort(
  s: Pick<LocalDevState, "bootstrapStatus" | "sitesResult" | "doctorReport">,
  serviceId: string,
): number | null {
  switch (serviceId) {
    case "nginx":
      return s.bootstrapStatus?.nginx_listen_port ?? s.sitesResult?.http_port ?? null;
    case "dnsmasq":
      return s.bootstrapStatus?.dnsmasq_conf_port ?? null;
    case "mariadb":
      return s.doctorReport?.mariadb?.port ?? 3306;
    case "redis":
      return 6379;
    default:
      return null;
  }
}

function openTab(tab: LocalDevTab) {
  useLocalDevStore.getState().setTab(tab);
  useAppTabStore.getState().openPath("/local-dev");
}

// ── Island ──────────────────────────────────────────────────────────

interface JobAction {
  label: string;
  run: () => void;
}

/** One activity in the Island. End it exactly once. */
interface Job {
  update: (detail: string, progress?: number) => void;
  succeed: (title: string, detail?: string) => void;
  fail: (title: string, reason: unknown, action?: JobAction) => void;
  /** Finished, and the user has one thing left to do. */
  ask: (title: string, detail: string, action: JobAction) => void;
  drop: () => void;
}

const runningJobs = new Set<string>();
let jobCount = 0;

function startJob(
  title: string,
  options: { detail?: string; slowDetail?: string; onCancel?: () => void; open?: LocalDevTab } = {},
): Job {
  const island = useActivityStore.getState();
  if (runningJobs.size === 0) {
    // How an earlier action ended no longer matters.
    for (const { id } of island.activities) {
      if (id === "localdev" || id.startsWith("localdev:")) island.dismissActivity(id);
    }
  }
  // An install can run beside a service action, and neither may end the other.
  const id = runningJobs.has("localdev") ? `localdev:${++jobCount}` : "localdev";
  runningJobs.add(id);
  const { open = "services", ...activity } = options;
  const onOpen = () => openTab(open);
  island.startActivity({ id, title, onOpen, ...activity });
  return {
    update: (detail, progress) =>
      island.updateActivity(id, progress === undefined ? { detail } : { detail, progress }),
    succeed: (endTitle, detail) => {
      runningJobs.delete(id);
      island.finishActivity(id, { title: endTitle, detail, onOpen });
    },
    fail: (endTitle, reason, action) => {
      runningJobs.delete(id);
      console.error(endTitle, reason);
      const detail = reason ? errMessage(reason) : undefined;
      island.failActivity(id, { title: endTitle, detail, action, onOpen });
    },
    ask: (endTitle, detail, action) => {
      runningJobs.delete(id);
      island.askActivity(id, { title: endTitle, detail, action, onOpen });
    },
    drop: () => {
      runningJobs.delete(id);
      island.dismissActivity(id);
    },
  };
}

const rebuildConfigs: JobAction = {
  label: "Rebuild configs",
  run: () => void useLocalDevStore.getState().generateConfigs(),
};

/** Run one repair at a time per key. `work` ends the job, or throws. */
async function runFix(
  key: string,
  title: string,
  failTitle: string,
  retry: () => unknown,
  work: (job: Job) => Promise<void>,
): Promise<boolean> {
  const { getState: get, setState: set } = useLocalDevStore;
  if (get().fixBusy[key]) return false;
  set((s) => ({ fixBusy: { ...s.fixBusy, [key]: true } }));
  const job = startJob(title);
  try {
    await work(job);
    return true;
  } catch (err) {
    job.fail(failTitle, err, { label: "Try again", run: () => void retry() });
    return false;
  } finally {
    set((s) => ({ fixBusy: without(s.fixBusy, key) }));
  }
}

/** The repair Badami has for a service that didn't start, if there is one. */
export function repairFor(serviceId: string, reason: string): JobAction | null {
  const get = useLocalDevStore.getState;
  if (serviceId === "nginx" && isPortConflict(reason)) {
    if (servicePort(get(), "nginx") === 8080) {
      return { label: "Change port", run: () => openTab("settings") };
    }
    return {
      label: "Use port 8080",
      run: async () => {
        const { error } = await get().applySettings({ port: 8080 });
        if (!error) await get().startService("nginx");
      },
    };
  }
  if (isMissingConfig(reason)) {
    return {
      label: "Rebuild configs",
      run: async () => {
        if (await get().generateConfigs()) await get().startService(serviceId);
      },
    };
  }
  if (/binary missing/i.test(reason)) {
    return { label: "Add a version", run: () => openTab("settings") };
  }
  if (/privileged port/i.test(reason)) {
    return { label: "Set up port 80", run: () => openTab("settings") };
  }
  if (serviceId === "dnsmasq" && get().bootstrapStatus?.dns_port_mismatch) {
    return { label: "Repair DNS", run: () => void get().fixDnsPortMismatch() };
  }
  return null;
}

function showLog(serviceId: string): JobAction {
  return { label: "Show log", run: () => useLocalDevStore.getState().openServiceLog(serviceId) };
}

function reportStartFailure(job: Job, serviceId: string, reason: string) {
  const state = useLocalDevStore.getState();
  // The log view then opens on the service that needs a look.
  state.setSelectedServiceId(serviceId);
  job.fail(
    `${nameOf(serviceId)} couldn't start`,
    plainReason(reason, servicePort(state, serviceId)),
    repairFor(serviceId, reason) ?? showLog(serviceId),
  );
}

// ── Running service commands ────────────────────────────────────────

/** Seconds to wait. Long enough for a password prompt and a slow database. */
const WAIT_LIMIT: Record<GroupAction | "stack_stop", number> = {
  start: 90,
  stop: 120,
  restart: 180,
  stack_stop: 240,
};
const SLOW_SERVICE_MS = 6000;

class NoAnswer extends Error {}

/** The supervisor can't be interrupted, so this only stops waiting for it. */
function withLimit<T>(work: Promise<T>, seconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new NoAnswer(
            `No answer after ${seconds} seconds. Check if macOS is waiting for your password, then look at the log.`,
          ),
        ),
      seconds * 1000,
    );
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

/**
 * Dependency order within a group.
 *
 * web:  php-fpm pools → nginx   (nginx last: it needs a socket to proxy to)
 * data: mariadb → redis          (arbitrary but stable)
 * Stops run in reverse.
 */
function groupStartOrder(members: ServiceStatusReport[]): ServiceStatusReport[] {
  const rank = (s: ServiceStatusReport): number => {
    if (s.kind.kind === "nginx" || s.id === "nginx") return 3;
    if (s.id === "mariadb" || s.id === "mysql") return 0;
    if (s.id === "redis") return 1;
    return 2; // php-fpm and anything unknown
  };
  return [...members].sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
}

/** Same order as `stack_start_order` in the supervisor: nginx needs its pools. */
function stackStartOrder(services: ServiceStatusReport[]): string[] {
  const rank = (s: ServiceStatusReport): number => {
    if (s.id === "dnsmasq") return 0;
    if (s.id === "mariadb" || s.id === "mysql") return 1;
    if (s.id === "redis") return 2;
    if (phpVersionOf(s)) return 3;
    return s.id === "nginx" ? 5 : 4;
  };
  return [...services]
    .sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id))
    .map((s) => s.id);
}

/** Show a status at once, before the next poll. */
function patchStatus(serviceId: string, status: RuntimeServiceStatus) {
  useLocalDevStore.setState((s) =>
    applyServices(s.services.map((x) => (x.id === serviceId ? { ...x, status } : x))),
  );
}

interface CommandResult {
  /** Why it failed, or null */
  failure: string | null;
  /** The supervisor may still be busy with it, so it can't answer anything else */
  timedOut: boolean;
  status: RuntimeServiceStatus | null;
}

/** Run one supervisor command without telling the user. */
async function runServiceCommand(action: GroupAction, serviceId: string): Promise<CommandResult> {
  const { getState: get, setState: set } = useLocalDevStore;
  set((s) => ({ startErrors: without(s.startErrors, serviceId) }));
  const remember = (failure: string) => {
    if (action === "stop") return;
    set((s) => ({ startErrors: { ...s.startErrors, [serviceId]: failure } }));
  };
  try {
    const { status, message } = await withLimit(
      invoke<ServiceActionResult>(`ld_service_${action}`, { serviceId }),
      WAIT_LIMIT[action],
    );
    patchStatus(serviceId, status);
    const bad =
      status.status === "error" ||
      status.status === "unavailable" ||
      (action !== "stop" && status.status === "unhealthy");
    const failure = bad ? message || serviceStatusMsg(status) : null;
    if (failure) remember(failure);
    else if (action !== "stop" && !message?.includes("already running")) {
      set((s) => ({ startedAt: { ...s.startedAt, [serviceId]: Date.now() } }));
    }
    return { failure, timedOut: false, status };
  } catch (err) {
    const failure = errMessage(err);
    // The supervisor sends no event for a command that failed.
    handleStatusEvent({
      service_id: serviceId,
      from: get().services.find((s) => s.id === serviceId)?.status.status ?? "stopped",
      to: "error",
      pid: null,
      reason: failure,
      at: new Date().toISOString(),
      level: "error",
      message: failure,
    });
    remember(failure);
    return { failure, timedOut: err instanceof NoAnswer, status: null };
  }
}

/** nginx on a low port asks for the password until its helper is installed. */
function slowWords(serviceId: string): string {
  const port = servicePort(useLocalDevStore.getState(), serviceId);
  return serviceId === "nginx" && port !== null && port < 1024
    ? PASSWORD_WAIT
    : `${nameOf(serviceId)} takes longer than usual`;
}

const DOING: Record<GroupAction, string> = {
  start: "Starting",
  stop: "Stopping",
  restart: "Restarting",
};

async function runServiceAction(serviceId: string, action: GroupAction): Promise<ActionOutcome> {
  const { getState: get } = useLocalDevStore;
  // Ignore double-clicks while this service (or stack) is busy.
  if (get().serviceBusy[serviceId] || get().stackBusy) return failed(BUSY);
  setServiceBusy(serviceId, action);
  const name = nameOf(serviceId);
  const job = startJob(`${DOING[action]} ${name}`, { slowDetail: slowWords(serviceId) });
  try {
    const { failure, timedOut, status } = await runServiceCommand(action, serviceId);
    if (timedOut) void get().refreshStatus();
    else await get().refreshStatus();
    if (action !== "stop") {
      if (failure) {
        reportStartFailure(job, serviceId, failure);
        return failed(failure);
      }
      job.succeed(`${name} is running`);
      return done();
    }
    // An incomplete stop can still finish on its own right after.
    const now = get().services.find((s) => s.id === serviceId)?.status ?? status;
    const stopFailure =
      failure ??
      (status?.status === "unhealthy" && now?.status !== "stopped" ? serviceStatusMsg(status) : null);
    if (stopFailure) {
      job.fail(`${name} didn't stop`, plainReason(stopFailure, null), showLog(serviceId));
      return failed(stopFailure);
    }
    job.succeed(`${name} stopped`);
    return done();
  } finally {
    setServiceBusy(serviceId, null);
  }
}

interface ServiceFailure {
  id: string;
  reason: string;
}
const failureText = (failures: ServiceFailure[]) =>
  failures.map((f) => `${nameOf(f.id)}: ${f.reason}`).join(" · ");

/**
 * Run a command for each service in turn, in `run`. One at a time, so the user
 * sees which one it is and can stop before the next.
 */
async function runInTurn(
  action: GroupAction,
  ids: string[],
  job: Job,
  stopOnFailure: boolean,
): Promise<{ failures: ServiceFailure[]; cancelled: boolean; timedOut: boolean }> {
  const get = useLocalDevStore.getState;
  const failures: ServiceFailure[] = [];
  patchRun({ action, ids, settled: [] });
  for (const [i, id] of ids.entries()) {
    if (get().run?.cancelled) return { failures, cancelled: true, timedOut: false };
    const place = `${i + 1} of ${ids.length}`;
    patchRun({ current: id, slow: false });
    setServiceBusy(id, action);
    job.update(`${nameOf(id)}, ${place}`, i / ids.length);
    const slowTimer = setTimeout(() => {
      patchRun({ slow: true });
      job.update(`${slowWords(id)}, ${place}`);
    }, SLOW_SERVICE_MS);
    const { failure, timedOut } = await runServiceCommand(action, id);
    clearTimeout(slowTimer);
    setServiceBusy(id, null);
    patchRun({ settled: ids.slice(0, i + 1) });
    if (!failure) continue;
    failures.push({ id, reason: failure });
    if (timedOut) return { failures, cancelled: false, timedOut };
    if (stopOnFailure) break;
  }
  return { failures, cancelled: false, timedOut: false };
}

const CANCELLED = "Stopped before every service was started.";

/**
 * Start, stop, or restart the whole stack.
 *
 * Starting goes service by service instead of through `ld_stack_start`, which
 * reports nothing until all of them are done. Same order, and like there a
 * failure doesn't keep the rest from starting.
 */
async function runStackAction(action: GroupAction): Promise<ActionOutcome> {
  const { getState: get, setState: set } = useLocalDevStore;
  if (stackActionBlocked(get())) return failed(BUSY);
  const alive = get()
    .services.filter((s) => s.status.status !== "stopped" && s.status.status !== "unavailable")
    .map((s) => s.id);
  set({
    stackBusy: true,
    startErrors: {},
    startedIn: null,
    run: newRun(action === "restart" ? "stop" : action, action === "start" ? [] : alive),
  });
  const job = startJob(`${DOING[action]} Local Dev`, {
    slowDetail: action === "start" ? undefined : "Databases can take a while to close",
    onCancel: action === "stop" ? undefined : get().cancelRun,
  });
  const began = Date.now();
  let stopFailures: ServiceFailure[] = [];
  try {
    if (action !== "start") {
      const result = await withLimit(
        invoke<StackActionResult>("ld_stack_stop"),
        WAIT_LIMIT.stack_stop,
      );
      for (const r of result.results) patchStatus(r.service_id, r.status);
      if (result.partial_failure) {
        stopFailures = result.results
          .filter((r) => r.status.status === "error" || r.status.status === "unhealthy")
          .map((r) => ({ id: r.service_id, reason: serviceStatusMsg(r.status) }));
      }
    }
    if (action === "stop") {
      await get().refreshStatus();
      if (stopFailures.length === 0) {
        job.succeed("Local Dev is off", "Everything stopped");
        return done();
      }
      const [first] = stopFailures;
      job.fail(`${nameOf(first.id)} didn't stop`, plainReason(first.reason, null), showLog(first.id));
      return failed(failureText(stopFailures));
    }

    await withLimit(get().refreshSpecs(), 30);
    const ids = stackStartOrder(get().services);
    if (ids.length === 0) {
      throw new Error(get().error ?? "No services were found. Add a version in Settings first.");
    }
    const { failures, cancelled, timedOut } = await runInTurn("start", ids, job, false);
    if (timedOut) void get().refreshStatus();
    else await get().refreshStatus();
    if (cancelled) {
      job.drop();
      return failed(CANCELLED);
    }
    // Sites also work without DNS, so it never fails the whole start.
    const dns = failures.filter((f) => f.id === "dnsmasq" && !timedOut);
    const real = failures.filter((f) => !dns.includes(f));
    if (real.length > 0) {
      reportStartFailure(job, real[0].id, real[0].reason);
      return failed(failureText([...stopFailures, ...real]));
    }
    if (stopFailures.length > 0) {
      const [first] = stopFailures;
      job.fail(`${nameOf(first.id)} didn't restart`, plainReason(first.reason, null), showLog(first.id));
      return failed(failureText(stopFailures));
    }
    const seconds = Math.round((Date.now() - began) / 100) / 10;
    if (action === "start") set({ startedIn: seconds });
    job.succeed(
      "Local Dev is running",
      dns.length > 0 ? "DNS didn't start" : `Ready in ${seconds} seconds`,
    );
    return done(dns.length > 0 ? [failureText(dns)] : []);
  } catch (err) {
    void get().refreshStatus();
    job.fail(`Couldn't ${action} Local Dev`, err, {
      label: "Open Doctor",
      run: () => openTab("doctor"),
    });
    return failed(err);
  } finally {
    set({ stackBusy: false, run: null });
  }
}

/**
 * Run a group-level action as one user-visible operation. Sequential on
 * purpose: nginx must not race its pools.
 */
async function runGroupAction(group: ServiceGroupId, action: GroupAction): Promise<ActionOutcome> {
  const { getState: get, setState: set } = useLocalDevStore;
  const state = get();
  if (state.stackBusy || state.run) return failed(BUSY);

  const members = state.services.filter((s) => serviceGroupOf(s) === group);
  if (members.length === 0) return failed(`${GROUP_LABELS[group]} has no services.`);

  const required = stackHealthOf(state).requiredIds;

  // start → only required members that are not already up.
  // stop  → every member that is up or stuck, so nothing is left behind.
  const targets =
    action === "stop"
      ? groupStartOrder(members)
          .filter((s) => s.status.status !== "stopped" && s.status.status !== "unavailable")
          .reverse()
      : groupStartOrder(members).filter((s) => {
          if (!s.binary_present) return false;
          if (action === "restart") return required.has(s.id) || isServiceRunning(s.status);
          return required.has(s.id) && !isServiceRunning(s.status);
        });

  const label = `${GROUP_LABELS[group]} services`;
  if (targets.length === 0) {
    toast.message(`${label} are already ${action === "start" ? "running" : "stopped"}`);
    return done();
  }

  const ids = targets.map((s) => s.id);
  set({ groupBusy: { ...state.groupBusy, [group]: true }, run: newRun(action, ids) });
  const job = startJob(`${DOING[action]} the ${label}`, {
    onCancel: action === "stop" ? undefined : get().cancelRun,
  });
  try {
    // A failed FPM pool means nginx would only serve 502s, so a web group stops
    // there and the user sees the real cause instead of a second, derived error.
    const { failures, cancelled, timedOut } = await runInTurn(
      action,
      ids,
      job,
      action !== "stop" && group === "web",
    );
    if (timedOut) void get().refreshStatus();
    else await get().refreshStatus();
    if (cancelled) {
      job.drop();
      return failed(CANCELLED);
    }
    if (failures.length === 0) {
      job.succeed(`${label} ${action === "stop" ? "stopped" : `${action}ed`}`);
      return done();
    }
    const [first] = failures;
    if (action === "stop") {
      job.fail(`${nameOf(first.id)} didn't stop`, plainReason(first.reason, null), showLog(first.id));
    } else reportStartFailure(job, first.id, first.reason);
    return failed(failureText(failures));
  } finally {
    set({ groupBusy: without(get().groupBusy, group), run: null });
  }
}

/** The stack settings that end up in the generated configs. */
export interface StackConfig {
  port: number;
  php: string;
  tld: string;
  loopback: string;
}

const DRAFT_KEYS: Record<keyof StackConfig, SettingsDraftKey> = {
  port: "http_port",
  php: "default_php_version",
  tld: "tld",
  loopback: "loopback",
};

/** What the generated configs should contain when nothing is being changed. */
export function currentStackConfig(state: LocalDevState): StackConfig {
  const { settings, sitesResult: sites } = state;
  return {
    // The generated conf is the truth about the port; the setting may be an
    // intent that was never applied.
    port:
      state.bootstrapStatus?.nginx_listen_port ||
      Number(settings.http_port || sites?.http_port || DEFAULT_LOCAL_DEV_SETTINGS.http_port),
    php: settings.default_php_version || DEFAULT_LOCAL_DEV_SETTINGS.default_php_version,
    tld: settings.tld || sites?.tld || DEFAULT_LOCAL_DEV_SETTINGS.tld,
    loopback: settings.loopback || sites?.loopback || DEFAULT_LOCAL_DEV_SETTINGS.loopback,
  };
}

/**
 * Write the base config and every per-site conf. Returns the files written and
 * the sites whose conf could not be updated.
 */
async function writeConfigs(
  config: StackConfig,
): Promise<{ written: string[]; failedSites: string[] }> {
  const get = useLocalDevStore.getState;
  if (!get().discovery) await get().discover();
  const phpTags = mergedPhpTags(get().discovery);
  // Bootstrap status carries the DNS port that has to be preserved.
  if (!(await get().loadBootstrapStatus(config.tld))) {
    throw new Error(get().loadErrors.bootstrap ?? "Could not read the DNS setup");
  }
  const { written } = await invoke<GenerateConfigsResult>("ld_generate_configs", {
    request: {
      tld: config.tld,
      loopback: config.loopback,
      http_port: config.port,
      // Rust keeps the parked folders that are already registered.
      park_paths: null,
      default_php_tag: config.php.replace(".", "") || null,
      php_tags: phpTags.length > 0 ? phpTags : null,
      // The datadir and basedir are resolved in Rust.
      dns_port: effectiveDnsPort(get()),
    },
  });
  const { failed } = await invoke<{ updated: string[]; failed: string[] }>(
    "ld_regenerate_site_confs",
  );
  return { written, failedSites: failed };
}

/**
 * Change the stack settings end to end: write configs, save the settings, and
 * restart what has to pick them up. One toast reports the outcome.
 *
 * `restartNginx` overrides whether nginx runs right now, for a caller that
 * already took it down.
 */
async function applyStackConfig(
  changes: Partial<StackConfig>,
  restartNginx?: boolean,
): Promise<ActionOutcome> {
  const { getState: get, setState: set } = useLocalDevStore;
  if (get().settingsBusy) return failed(BUSY);
  set({ settingsBusy: true, settingsNote: null });
  const job = startJob("Applying the settings", { detail: "Writing configs", open: "settings" });
  try {
    if (!get().sitesResult) await get().listSites();
    // What the config on disk says, which is what DNS was set up for.
    const before = get().sitesResult;
    const config = { ...currentStackConfig(get()), ...changes };
    const { port, php, tld, loopback } = config;
    const isRunning = (id: string) =>
      get().services.some((s) => s.id === id && isServiceRunning(s.status));
    const nginxRunning = restartNginx ?? isRunning("nginx");

    const { failedSites } = await writeConfigs(config);
    const saved = {
      http_port: String(port),
      http_mode: port < 1024 ? "privileged_launchd" : "unprivileged",
      default_php_version: php,
      tld,
      loopback,
    } satisfies Partial<Record<LocalDevSettingKey, string>>;
    for (const [key, value] of Object.entries(saved)) {
      await setLocalDevSetting(key as LocalDevSettingKey, value);
    }
    // Sites keep their project links when the domain ending changes.
    if (before && before.tld !== tld) await moveSitesToTld(before.tld, tld);
    set((s) => ({ settings: { ...s.settings, ...saved } }));

    // The cached specs still probe the old port.
    await get().refreshSpecs();

    const problems = failedSites.map((site) => `Config not updated for ${site}.`);
    const failedServices: string[] = [];
    const run = async (action: GroupAction, id: string) => {
      job.update(`${DOING[action]} ${nameOf(id)}`);
      const { failure } = await runServiceCommand(action, id);
      if (!failure) return;
      failedServices.push(id);
      problems.push(`${nameOf(id)} didn't ${action}: ${failure}`);
    };
    if (nginxRunning) {
      const pool = get().services.find((s) => phpVersionOf(s) === php);
      if (pool?.binary_present && !isServiceRunning(pool.status)) await run("start", pool.id);
      await run("restart", "nginx");
    }
    const dnsChanged =
      before !== null && (before.tld !== tld || before.loopback !== loopback);
    // On a port below 1024 dnsmasq runs from its admin-installed copy, which
    // only the DNS setup can update.
    if (dnsChanged && effectiveDnsPort(get()) >= 1024 && isRunning("dnsmasq")) {
      await run("restart", "dnsmasq");
    }

    await Promise.all([
      get().refreshStatus(),
      get().listSites(),
      get().loadBootstrapStatus(tld),
      get().probeDns(),
    ]);
    void get().runDoctor({ force: true });

    const { dnsProbe, bootstrapStatus } = get();
    if (dnsChanged && !(dnsProbe?.healthy && dnsProbe.tld === tld)) {
      problems.push(`Run the DNS setup again so *.${tld} addresses resolve.`);
    }
    const helperInstalled =
      !!bootstrapStatus?.nginx.loaded || !!bootstrapStatus?.nginx.system_plist_present;
    // The helper runs nginx from an admin-owned copy of the config, which only
    // a resync updates.
    const needsResync = port < 1024 && helperInstalled;
    if (needsResync) {
      problems.push("nginx keeps its old config until you resync it with your admin password.");
    } else if (port < 1024) {
      problems.push(
        "Add the port 80 helper in Settings, or macOS asks for your password every time nginx starts.",
      );
    }
    if (problems.length > 0) {
      const [firstFailed] = failedServices;
      const action: JobAction | undefined = needsResync
        ? {
            label: "Resync",
            run: () =>
              void get().bootstrapInstall({ package: "resync", dry_run: false, attempt_privileged_install: true }),
          }
        : firstFailed
          ? { label: "Show log", run: () => get().openServiceLog(firstFailed) }
          : undefined;
      const title = needsResync ? "Settings saved, one step left" : "Settings applied, with something to look at";
      // The Settings tab has room for all of it
      set({ settingsNote: { title, problems, action } });
      job.ask(title, problems[0], action ?? { label: "Show", run: () => openTab("settings") });
    } else {
      job.succeed("Settings applied", `Sites use *.${tld} on port ${port}`);
    }
    return done(problems);
  } catch (err) {
    job.fail("Couldn't apply the settings", err, {
      label: "Try again",
      run: () => void get().applySettings(changes),
    });
    return failed(err);
  } finally {
    set({ settingsBusy: false });
  }
}

/**
 * After a DNS setup macOS asks a new port. Move Badami's own dnsmasq there, or stop it
 * when the helper answers from now on, and check that addresses resolve.
 */
async function finishDnsSetup(job: Job, ownDnsmasq: boolean) {
  const get = useLocalDevStore.getState;
  const dns = get().services.find((s) => s.id === "dnsmasq");
  const running = !!dns && isServiceRunning(dns.status);
  await get().refreshSpecs();
  let failure: string | null = null;
  if (ownDnsmasq || running) {
    job.update(ownDnsmasq ? "Starting DNS" : "Switching to the helper");
    const action = !ownDnsmasq ? "stop" : running ? "restart" : "start";
    ({ failure } = await runServiceCommand(action, "dnsmasq"));
  }
  // macOS takes a moment to read the new resolver file
  for (let tries = 0; tries < 6; tries++) {
    if (tries > 0) await new Promise((resolve) => setTimeout(resolve, 1000));
    await get().probeDns();
    if (get().dnsProbe?.healthy) break;
  }
  await get().refreshStatus();
  const { dnsProbe, settings } = get();
  if (dnsProbe?.healthy) {
    job.succeed("DNS works", `Addresses that end in .${settings.tld || "test"} open on this Mac.`);
  } else {
    job.fail("DNS is set up, but addresses don't resolve yet", failure ?? dnsProbe?.error, {
      label: "Open Doctor",
      run: () => openTab("doctor"),
    });
  }
}

/** Restart, when the service still runs its old binary. */
function restartAction(role: string, version: string) {
  const id = role === "php" ? `php-fpm-${version}` : role;
  const { services, restartService } = useLocalDevStore.getState();
  const running = services.some((s) => s.id === id && isServiceRunning(s.status));
  return running ? { label: "Restart", run: () => void restartService(id) } : undefined;
}

/** Make a running nginx re-read its config. Returns what went wrong. */
async function reloadRunningNginx(): Promise<string[]> {
  const { services, reloadNginx } = useLocalDevStore.getState();
  if (!services.some((s) => s.id === "nginx" && isServiceRunning(s.status))) return [];
  const { error } = await reloadNginx({ quiet: true });
  return error ? [`nginx still uses its old config: ${error}`] : [];
}

/**
 * Bring configs and services in line with the installed runtime. A new PHP
 * version needs a pool config and MariaDB's config names its version folder,
 * so without this the service could not start. Returns what went wrong.
 */
async function syncRuntimeChange(): Promise<string[]> {
  const get = useLocalDevStore.getState;
  const problems: string[] = [];
  await Promise.all([get().discover(), get().loadProvisionStatus()]);
  try {
    await get().loadBootstrapStatus();
    await writeConfigs(currentStackConfig(get()));
  } catch (err) {
    console.error("updating the service configs failed", err);
    problems.push(`The service configs were not updated: ${errMessage(err)}`);
  }
  await get().refreshSpecs();
  return problems;
}

/** Run `work` once at a time per version, so Use and Remove cannot overlap. */
async function withRuntimeBusy(
  role: string,
  version: string,
  work: () => Promise<ActionOutcome>,
): Promise<ActionOutcome> {
  const { getState: get, setState: set } = useLocalDevStore;
  const key = runtimeKey(role, version);
  if (get().runtimeBusy[key]) return failed(BUSY);
  set((s) => ({ runtimeBusy: { ...s.runtimeBusy, [key]: true } }));
  try {
    return await work();
  } finally {
    set((s) => {
      const next = { ...s.runtimeBusy };
      delete next[key];
      return { runtimeBusy: next };
    });
  }
}

/**
 * DNS port to pass to `ld_generate_configs`, which rewrites `dnsmasq.conf` as
 * part of a full generate.
 *
 * Omitting it makes Rust fall back to its own default (53535), so an unrelated
 * action — switching the HTTP port, or a "Regenerate configs" fix — would
 * silently move DNS off the port it is set up on. A `:53` LaunchDaemon install
 * would break. Preference order: what macOS actually queries, then what is
 * already on disk, then the Rust default.
 */
function effectiveDnsPort(state: LocalDevState): number {
  const b = state.bootstrapStatus;
  if (b?.resolver_present && b.resolver_effective_port > 0) return b.resolver_effective_port;
  if (b?.dnsmasq_conf_port && b.dnsmasq_conf_port > 0) return b.dnsmasq_conf_port;
  return 53535;
}

export const GROUP_LABELS: Record<ServiceGroupId, string> = {
  web: "Web",
  data: "Data",
  dns: "DNS",
};

/**
 * Derive the aggregate stack state from current store contents.
 *
 * A plain function rather than stored state so it can never go stale relative
 * to `services` / `sitesResult` / `settings`. Call it inside `useMemo`.
 */
export function stackHealthOf(state: LocalDevState): StackHealth {
  return computeStackHealth({
    services: state.services,
    sites: state.sitesResult?.sites ?? [],
    defaultPhpVersion:
      state.settings.default_php_version ||
      DEFAULT_LOCAL_DEV_SETTINGS.default_php_version,
  });
}

function serviceStatusMsg(status: ServiceActionResult["status"]): string {
  if (status.status === "error") return status.message;
  if (status.status === "unavailable") return status.reason;
  if (status.status === "unhealthy") return status.reason;
  return status.status;
}

function mapServiceKind(kind: string): LocalDevServiceKind | null {
  switch (kind) {
    case "nginx":
    case "php_fpm":
    case "mariadb":
    case "mysql":
    case "redis":
    case "dnsmasq":
      return kind;
    case "maria_db":
      return "mariadb";
    case "my_sql":
      return "mysql";
    case "dns_masq":
      return "dnsmasq";
    default:
      return null;
  }
}

// ── Shared status poller (single timer; refcounted) ─────────────────

let pollTimer: number | null = null;
let pollSubscribers = 0;

/**
 * True when the status poller should run right now.
 *
 * Two gates layered: `document.hidden` catches the whole window being
 * minimised / hidden, and `appTabActive` keeps us from hitting the backend on
 * every tick while the user is working in a different app tab (Local Dev
 * stays mounted under the keep-alive scheme, so this is the only honest signal).
 * The flag is updated from the Local Dev route — stays `true` by default so
 * other callers that have not opted into gating still get the old behaviour.
 */
let appTabActive = true;

/**
 * Called by the Local Dev route to tell the poller whether we are the active
 * app tab. Flipping to `true` fires an immediate tick so the UI does not sit
 * on a stale snapshot for `POLL_MS` after regaining focus.
 */
export function setLocalDevTabActive(active: boolean): void {
  const wasActive = appTabActive;
  appTabActive = active;
  if (!wasActive && active && pollSubscribers > 0) {
    void useLocalDevStore.getState().refreshStatus();
  }
}

/**
 * Acquire the shared status poller. Multiple Local Dev tab instances share one
 * interval; the timer stops when the last subscriber releases.
 *
 * The tick is skipped while `document.hidden` is true (window hidden or
 * minimised) or while the active app tab is not Local Dev — hammering the
 * supervisor every 2.5s to update a panel nobody is looking at is pure waste.
 * On visibility regain we fire an immediate tick so the UI is current.
 */
export function acquireStatusPolling(): () => void {
  pollSubscribers += 1;
  const tick = () => {
    // Honest "don't look" signal: no network / supervisor hit while hidden.
    if (typeof document !== "undefined" && document.hidden) return;
    // A slow answer must not pile up more requests behind it.
    if (!appTabActive || statusPending > 0) return;
    void useLocalDevStore.getState().refreshStatus();
  };
  const onVisibility = () => {
    if (
      typeof document !== "undefined" &&
      !document.hidden &&
      appTabActive &&
      pollSubscribers > 0
    ) {
      // Immediate catch-up on wake / tab-switch — then the regular interval
      // takes over.
      tick();
    }
  };
  if (pollTimer === null) {
    tick();
    pollTimer = window.setInterval(tick, POLL_MS);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
  }
  return () => {
    pollSubscribers = Math.max(0, pollSubscribers - 1);
    if (pollSubscribers === 0 && pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    }
  };
}

// ── Open-Doctor emitter ─────────────────────────────────────────────

/** Pending flag — see `openDoctorEmitter`. */
let pendingOpenDoctor = false;

/**
 * Lightweight pub/sub so a toast action (e.g. "Open Doctor" from
 * `openSiteUrl`'s DNS gate) can hand control back to the route component
 * without the store importing a React router.
 *
 * Routes call `useLocalDevStore.getState()` sync, but they cannot switch
 * tab state from a toast click without re-rendering. This emitter is the
 * seam: the Local Dev route subscribes once and flips its own `tab` state;
 * the app root also subscribes to open the Local Dev app tab if it does not
 * yet exist. `consumePendingOpenDoctor()` lets the Local Dev route pick up
 * the request on its first mount if the emit happened before the subscriber
 * was wired.
 */
export const openDoctorEmitter = (() => {
  const listeners = new Set<() => void>();
  return {
    subscribe(cb: () => void): () => void {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    emit(): void {
      // Always record the "please open" intent so a late subscriber (route
      // mount) can honour it even if no one was listening at emit time.
      pendingOpenDoctor = true;
      for (const cb of listeners) {
        try {
          cb();
        } catch (err) {
          console.error("openDoctorEmitter listener threw", err);
        }
      }
    },
  };
})();

/**
 * Pop the pending "open doctor" flag. Called by the Local Dev route on mount
 * so that an emit that happened before the route was wired is honoured
 * exactly once. The flag is one-shot — subsequent calls return `false`.
 */
export function consumePendingOpenDoctor(): boolean {
  const pending = pendingOpenDoctor;
  pendingOpenDoctor = false;
  return pending;
}

// ── Service event subscription (ld://service-* + ld://mariadb-crashed) ─

let eventsUnlisten: UnlistenFn[] | null = null;
let eventSubscribers = 0;
/** Backoff — one shared promise so concurrent acquires do not re-subscribe. */
let eventsSetupPromise: Promise<void> | null = null;

function serviceLabelFor(serviceId: string): string {
  return serviceLabel(serviceId);
}

function pushRecentEvent(event: RecentServiceEvent): void {
  useLocalDevStore.setState((s) => {
    const next = [event, ...s.recentEvents];
    if (next.length > MAX_RECENT_EVENTS) next.length = MAX_RECENT_EVENTS;
    return { recentEvents: next };
  });
}

function makeEventId(topic: string, at: string, serviceId: string): string {
  return `${topic}:${serviceId}:${at}:${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Mirror a service transition into `local_dev_services` (telemetry columns).
 * Best-effort: failures are logged but never propagate — the UI must not fail
 * because an audit write did.
 */
async function persistTransition(
  serviceId: string,
  update: {
    last_status?: string | null;
    last_error?: string | null;
    last_started_at?: string | null;
  },
): Promise<void> {
  try {
    const kind = mapServiceKind(stripFpmSuffix(serviceId)) ?? mapServiceKind(serviceId);
    if (!kind) return;
    const existing = await getServiceByKind(kind);
    if (!existing) return;
    await updateService(existing.id, update);
  } catch (err) {
    console.error(`persist transition for ${serviceId} failed`, err);
  }
}

/** `php-fpm-8.4` → `php_fpm` so `mapServiceKind` matches. */
function stripFpmSuffix(id: string): string {
  if (id.startsWith("php-fpm-")) return "php_fpm";
  return id;
}

/** Append a row to `local_dev_events`; swallows failures. */
async function logEvent(
  level: "info" | "warn" | "error" | "debug",
  serviceId: string | null,
  message: string,
): Promise<void> {
  try {
    await dbAddEvent({ service_id: serviceId, level, message });
  } catch (err) {
    console.error("local_dev_events insert failed", err);
  }
}

function statusOf({ to, pid, reason }: ServiceStatusEvent): RuntimeServiceStatus {
  switch (to) {
    case "running":
      return { status: to, pid: pid ?? 0 };
    case "unhealthy":
      return { status: to, pid, reason };
    case "error":
      return { status: to, message: reason };
    case "unavailable":
      return { status: to, reason };
    default:
      return { status: to };
  }
}

/** What a status change means, for the event list. */
function statusSentence({ service_id: id, to, reason, message }: ServiceStatusEvent): string {
  const name = nameOf(id);
  switch (to) {
    case "running":
      return `${name} is running`;
    case "stopped":
      return `${name} stopped`;
    case "starting":
    case "stopping":
      return `${name} is ${to}`;
    default:
      return `${name}: ${plainReason(reason || message, servicePort(useLocalDevStore.getState(), id))}`;
  }
}

/**
 * Acquire the Local Dev service-event bus (shared refcount, like
 * {@link acquireStatusPolling}). First acquire wires `tauri::listen` for every
 * `ld://` topic the supervisor emits; subsequent acquires simply bump the
 * subscriber count. The returned function releases the subscription — the
 * actual `UnlistenFn`s only run when the last subscriber lets go.
 *
 * Side effects per event:
 * * Transitions update `local_dev_services.last_status` /
 *   `last_error` / `last_started_at` (non-blocking).
 * * Every event is appended to `local_dev_events` (DB audit).
 * * Crashes toast; MariaDB crashes additionally OS-notify.
 * * Rate-limit events toast and persist as warnings.
 */
export function acquireServiceEvents(): () => void {
  eventSubscribers += 1;
  if (eventSubscribers === 1 && eventsUnlisten === null && eventsSetupPromise === null) {
    eventsSetupPromise = (async () => {
      const unlistens: UnlistenFn[] = [];
      try {
        unlistens.push(
          await listen<ServiceStatusEvent>(LD_EVENT.serviceStatus, (e) => {
            handleStatusEvent(e.payload);
          }),
        );
        unlistens.push(
          await listen<ServiceCrashedEvent>(LD_EVENT.serviceCrashed, (e) => {
            handleCrashedEvent(e.payload);
          }),
        );
        unlistens.push(
          await listen<ServiceRestartedEvent>(LD_EVENT.serviceRestarted, (e) => {
            handleRestartedEvent(e.payload);
          }),
        );
        unlistens.push(
          await listen<ServiceRestartFailedEvent>(
            LD_EVENT.serviceRestartFailed,
            (e) => {
              handleRestartFailedEvent(e.payload);
            },
          ),
        );
        unlistens.push(
          await listen<ServiceRateLimitedEvent>(LD_EVENT.serviceRateLimited, (e) => {
            handleRateLimitedEvent(e.payload);
          }),
        );
        unlistens.push(
          await listen<MariaDbCrashedEvent>(LD_EVENT.mariadbCrashed, (e) => {
            handleMariaDbCrashedEvent(e.payload);
          }),
        );
        eventsUnlisten = unlistens;
      } catch (err) {
        console.error("acquireServiceEvents setup failed", err);
        for (const u of unlistens) {
          try {
            u();
          } catch {
            /* ignore */
          }
        }
        eventsUnlisten = null;
      }
    })();
  }
  return () => {
    eventSubscribers = Math.max(0, eventSubscribers - 1);
    if (eventSubscribers === 0) {
      // Tear down only after any in-flight setup resolves — otherwise we leak
      // handles because `eventsUnlisten` is still null when we tried to clean.
      const teardown = async () => {
        if (eventsSetupPromise) {
          try {
            await eventsSetupPromise;
          } catch {
            /* already logged */
          }
          eventsSetupPromise = null;
        }
        if (eventsUnlisten) {
          for (const u of eventsUnlisten) {
            try {
              u();
            } catch (err) {
              console.error("ld:// unlisten failed", err);
            }
          }
          eventsUnlisten = null;
        }
      };
      void teardown();
    }
  };
}

function handleStatusEvent(payload: ServiceStatusEvent): void {
  const label = serviceLabelFor(payload.service_id);
  const message = payload.message || `${payload.from} → ${payload.to}`;
  pushRecentEvent({
    id: makeEventId("status", payload.at, payload.service_id),
    topic: "serviceStatus",
    service_id: payload.service_id,
    level: payload.level,
    message: statusSentence(payload),
    at: payload.at,
  });
  patchStatus(payload.service_id, statusOf(payload));
  logEvent(payload.level, payload.service_id, `${label}: ${message}`);
  // Transitions update the DB mirror. `last_started_at` only on the entry
  // into `running` so repeated running→running (no-op) events don't rewrite it.
  const update: {
    last_status?: string | null;
    last_error?: string | null;
    last_started_at?: string | null;
  } = {
    last_status: payload.to,
  };
  if (payload.to === "running") {
    update.last_started_at = payload.at;
    update.last_error = null;
  } else if (payload.to === "error" || payload.to === "unhealthy") {
    update.last_error = payload.reason || message;
  } else if (payload.to === "stopped") {
    update.last_error = null;
  }
  void persistTransition(payload.service_id, update);
}

/** One entry in the Island per service that broke by itself. It stays until it is answered. */
const crashActivity = (serviceId: string) => `localdev:crash:${serviceId}`;

function reportCrash(serviceId: string, title: string, reason: string) {
  useActivityStore.getState().failActivity(crashActivity(serviceId), {
    title,
    detail: plainReason(reason, servicePort(useLocalDevStore.getState(), serviceId)),
    action: { label: "Show log", run: () => useLocalDevStore.getState().openServiceLog(serviceId) },
    onOpen: () => openTab("services"),
  });
}

function handleCrashedEvent(payload: ServiceCrashedEvent): void {
  const label = serviceLabelFor(payload.service_id);
  pushRecentEvent({
    id: makeEventId("crashed", payload.at, payload.service_id),
    topic: "serviceCrashed",
    service_id: payload.service_id,
    level: "error",
    message: `${nameOf(payload.service_id)} crashed`,
    at: payload.at,
  });
  logEvent("error", payload.service_id, `${label} crashed: ${payload.reason || payload.message}`);
  // The database has its own crash event, which is more precise.
  if (payload.service_id !== "mariadb" && payload.service_id !== "mysql") {
    reportCrash(payload.service_id, `${nameOf(payload.service_id)} crashed`, payload.reason || "It stopped by itself");
  }
  void persistTransition(payload.service_id, {
    last_status: payload.to,
    last_error: payload.reason || payload.message,
  });
}

function handleRestartedEvent(payload: ServiceRestartedEvent): void {
  const label = serviceLabelFor(payload.service_id);
  const message = payload.message || `restarted`;
  pushRecentEvent({
    id: makeEventId("restarted", payload.at, payload.service_id),
    topic: "serviceRestarted",
    service_id: payload.service_id,
    level: payload.level,
    message:
      payload.status === "running"
        ? `${nameOf(payload.service_id)} crashed and started again by itself`
        : `${nameOf(payload.service_id)}: ${message}`,
    at: payload.at,
  });
  logEvent(payload.level, payload.service_id, `${label} auto-restart: ${message}`);
  if (payload.status === "running") {
    const at = Date.now();
    useLocalDevStore.setState((s) => ({ startedAt: { ...s.startedAt, [payload.service_id]: at } }));
    useActivityStore.getState().finishActivity(crashActivity(payload.service_id), {
      title: `${nameOf(payload.service_id)} was started again`,
      detail: "It had crashed",
      onOpen: () => openTab("services"),
    });
    void persistTransition(payload.service_id, {
      last_status: "running",
      last_started_at: payload.at,
      last_error: null,
    });
  }
}

function handleRestartFailedEvent(payload: ServiceRestartFailedEvent): void {
  const label = serviceLabelFor(payload.service_id);
  pushRecentEvent({
    id: makeEventId("restart_failed", payload.at, payload.service_id),
    topic: "serviceRestartFailed",
    service_id: payload.service_id,
    level: "error",
    message: `${nameOf(payload.service_id)} couldn't start again by itself: ${plainReason(payload.message, null)}`,
    at: payload.at,
  });
  logEvent("error", payload.service_id, `${label} auto-restart failed: ${payload.message}`);
  reportCrash(payload.service_id, `${nameOf(payload.service_id)} couldn't start again`, payload.message);
}

function handleRateLimitedEvent(payload: ServiceRateLimitedEvent): void {
  const label = serviceLabelFor(payload.service_id);
  pushRecentEvent({
    id: makeEventId("rate_limited", payload.at, payload.service_id),
    topic: "serviceRateLimited",
    service_id: payload.service_id,
    level: "warn",
    message: `${nameOf(payload.service_id)} keeps crashing, so Badami stopped restarting it`,
    at: payload.at,
  });
  logEvent("warn", payload.service_id, `${label} rate limited: ${payload.message}`);
  reportCrash(
    payload.service_id,
    `${nameOf(payload.service_id)} keeps stopping`,
    "Badami doesn't start it again by itself any more.",
  );
}

function handleMariaDbCrashedEvent(payload: MariaDbCrashedEvent): void {
  const label = serviceLabelFor(payload.service_id);
  pushRecentEvent({
    id: makeEventId("mariadb_crashed", payload.at, payload.service_id),
    topic: "mariadbCrashed",
    service_id: payload.service_id,
    level: "error",
    message: payload.message,
    at: payload.at,
  });
  logEvent("error", payload.service_id, `${label}: ${payload.message}`);
  const title = payload.title || `${nameOf(payload.service_id)} stopped by itself`;
  reportCrash(payload.service_id, title, payload.message);
  // Who looks at Badami sees it in the Island
  if (document.hasFocus()) return;
  // The Rust side explicitly leaves OS notifications to the frontend
  // (`useNotifications` is the authoritative surface for sendNotification).
  // MariaDB crash + user not focused = exactly the case this is for.
  try {
    sendNotification({
      title,
      body: payload.message,
    });
  } catch (err) {
    console.error("sendNotification failed", err);
  }
}

/** Public: wipe `local_dev_events` on disk. Called from UI "Clear" buttons. */
export async function clearPersistedEvents(serviceId?: string): Promise<void> {
  try {
    await dbClearEvents(serviceId);
  } catch (err) {
    console.error("clearEvents failed", err);
  }
}

import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { sendNotification } from "@tauri-apps/plugin-notification";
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
import { parseDnsUnhealthyError } from "@/lib/localDevUtils";
import { errorText as errMessage, toastError } from "@/lib/errors";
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

/** How an action ended. The action has already told the user with a toast. */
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
  | "doctor"
  | "logs"
  | "preflight"
  | "problems"
  | "provision"
  | "settings"
  | "shell"
  | "sites"
  | "sources"
  | "tls";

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
  /** Service ids currently starting/stopping via UI action */
  serviceBusy: Record<string, boolean>;
  /** Groups (web/data/dns) with a group-level action in flight. */
  groupBusy: Partial<Record<ServiceGroupId, boolean>>;
  /** True only while the site list itself is being fetched. */
  sitesLoading: boolean;
  /** Per-action busy map — see `siteActionKey` / `parkActionKey`. */
  siteBusy: Record<string, boolean>;
  doctorBusy: boolean;
  bootstrapBusy: boolean;
  tlsBusy: boolean;
  /** Stack settings are being applied: configs written, services restarted. */
  settingsBusy: boolean;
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
  generateConfigs: () => Promise<void>;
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
  reloadNginx: () => Promise<ActionOutcome>;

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
  provisionPlan: ProvisionItem[];
  provisionBusy: boolean;
  /** Role currently being provisioned, for per-row spinners. */
  provisionActiveRole: string | null;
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
  registerMariaDb: (password?: string) => Promise<RegisterMariaDbResult | null>;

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
  const prev = useLocalDevStore.getState().selectedServiceId;
  const selectedStillValid = prev != null && services.some((s) => s.id === prev);
  const selectedServiceId = selectedStillValid ? prev : defaultLogService(services);
  return {
    services,
    selectedServiceId,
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
  provisionActiveRole: null,
  migrationPreflight: null,
  migrationResult: null,
  migrationBusy: false,
  updateSources: null,
  settings: {},
  stackBusy: false,
  serviceBusy: {},
  groupBusy: {},
  sitesLoading: false,
  siteBusy: {},
  doctorBusy: false,
  bootstrapBusy: false,
  tlsBusy: false,
  settingsBusy: false,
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
    } catch (err) {
      const message = errMessage(err);
      console.error(err);
      set({ loading: false, error: message });
      toast.error("Discovery failed", { description: message });
    }
  },

  startService: async (serviceId) => {
    const label = serviceLabel(serviceId);
    // Ignore double-clicks while this service (or stack) is busy.
    if (get().serviceBusy[serviceId] || get().stackBusy) return failed(BUSY);
    set((s) => ({
      serviceBusy: { ...s.serviceBusy, [serviceId]: true },
    }));
    let outcome = done();
    try {
      const result = await invoke<ServiceActionResult>("ld_service_start", {
        serviceId,
      });
      if (result.status.status === "error" || result.status.status === "unavailable") {
        outcome = failed(result.message || serviceStatusMsg(result.status));
        toast.error(`Failed to start ${label}`, {
          description: outcome.error,
          action: viewLogAction(serviceId),
        });
        get().revealServiceLog(serviceId);
      } else if (result.message?.includes("already running")) {
        toast.success(`${label} already running`);
      } else {
        toast.success(`${label} started`);
      }
      await get().refreshStatus();
      return outcome;
    } catch (err) {
      toast.error(`Failed to start ${label}`, {
        description: errMessage(err),
        action: viewLogAction(serviceId),
      });
      get().revealServiceLog(serviceId);
      // Always refresh so card leaves a stale "stopped" if process actually started.
      await get().refreshStatus().catch(() => undefined);
      return failed(err);
    } finally {
      set((s) => {
        const next = { ...s.serviceBusy };
        delete next[serviceId];
        return { serviceBusy: next };
      });
    }
  },

  stopService: async (serviceId) => {
    const label = serviceLabel(serviceId);
    if (get().serviceBusy[serviceId] || get().stackBusy) return failed(BUSY);
    set((s) => ({
      serviceBusy: { ...s.serviceBusy, [serviceId]: true },
    }));
    let outcome = done();
    try {
      const result = await invoke<ServiceActionResult>("ld_service_stop", {
        serviceId,
      });
      if (result.status.status === "error") {
        outcome = failed(result.message || serviceStatusMsg(result.status));
        toast.error(`Failed to stop ${label}`, {
          description: outcome.error,
          action: viewLogAction(serviceId),
        });
        get().revealServiceLog(serviceId);
      } else if (result.status.status === "unhealthy") {
        // After refresh we may still flip to stopped — avoid scaring the user.
        toast.message(`${label}: ${result.message || "stop incomplete"}`, {
          description: result.notes?.slice(0, 2).join(" · ") || undefined,
        });
      } else if (
        result.status.status === "stopped" ||
        result.message?.includes("already stopped")
      ) {
        toast.success(`${label} stopped`);
      } else {
        toast.success(`${label} stopped`);
      }
      await get().refreshStatus();
      if (result.status.status === "unhealthy") {
        const { status } = get().services.find((s) => s.id === serviceId) ?? result;
        if (status.status !== "stopped") outcome = failed(serviceStatusMsg(result.status));
      }
      return outcome;
    } catch (err) {
      toast.error(`Failed to stop ${label}`, { description: errMessage(err) });
      await get().refreshStatus().catch(() => undefined);
      return failed(err);
    } finally {
      set((s) => {
        const next = { ...s.serviceBusy };
        delete next[serviceId];
        return { serviceBusy: next };
      });
    }
  },

  /**
   * Restart a single service — the action a dev actually reaches for after
   * editing php.ini or an nginx conf. `ld_service_restart` already sequenced
   * stop → settle → start in Rust; this just wires it up.
   */
  restartService: async (serviceId) => {
    const label = serviceLabel(serviceId);
    if (get().serviceBusy[serviceId] || get().stackBusy) return failed(BUSY);
    set((s) => ({ serviceBusy: { ...s.serviceBusy, [serviceId]: true } }));
    let outcome = done();
    try {
      const result = await invoke<ServiceActionResult>("ld_service_restart", {
        serviceId,
      });
      if (result.status.status === "error" || result.status.status === "unavailable") {
        outcome = failed(result.message || serviceStatusMsg(result.status));
        toast.error(`Failed to restart ${label}`, {
          description: outcome.error,
          action: viewLogAction(serviceId),
        });
        get().revealServiceLog(serviceId);
      } else {
        toast.success(`${label} restarted`);
      }
      await get().refreshStatus();
      return outcome;
    } catch (err) {
      toast.error(`Failed to restart ${label}`, {
        description: errMessage(err),
        action: viewLogAction(serviceId),
      });
      get().revealServiceLog(serviceId);
      await get().refreshStatus().catch(() => undefined);
      return failed(err);
    } finally {
      set((s) => {
        const next = { ...s.serviceBusy };
        delete next[serviceId];
        return { serviceBusy: next };
      });
    }
  },

  /**
   * Start every required member of a group, in dependency order.
   *
   * For `web` that means all required FPM pools **before** nginx: nginx up
   * without a pool answers 502 on every request, so the group is the smallest
   * unit worth exposing as a control.
   */
  startGroup: (group) => runGroupAction(set, get, group, "start"),

  /** Stop every *running* member — including non-required extras, so "Stop" leaves nothing behind. */
  stopGroup: (group) => runGroupAction(set, get, group, "stop"),

  restartGroup: (group) => runGroupAction(set, get, group, "restart"),

  startStack: async () => {
    if (stackActionBlocked(get())) return failed(BUSY);
    set({ stackBusy: true });
    try {
      const result = await invoke<StackActionResult>("ld_stack_start");
      if (result.partial_failure) {
        toast.warning("Stack started with partial failures", {
          description: result.notes.slice(0, 3).join(" · ") || undefined,
        });
        // dnsmasq is best-effort in ld_stack_start and never sets
        // partial_failure, so the first bad result here is a real failure.
        const culprit = result.results.find(
          (r) => r.status.status === "error" || r.status.status === "unavailable",
        );
        if (culprit) get().revealServiceLog(culprit.service_id);
      } else {
        toast.success("Local Dev stack started");
      }
      await get().refreshStatus();
      const problems = result.results.filter(
        (r) => r.status.status === "error" || r.status.status === "unavailable",
      );
      return result.partial_failure
        ? failed(resultProblems(problems) || result.notes.join(" "))
        : done(problems.length > 0 ? [resultProblems(problems)] : []);
    } catch (err) {
      toast.error("Stack start failed", { description: errMessage(err) });
      return failed(err);
    } finally {
      set({ stackBusy: false });
    }
  },

  stopStack: async () => {
    if (stackActionBlocked(get())) return failed(BUSY);
    set({ stackBusy: true });
    try {
      const result = await invoke<StackActionResult>("ld_stack_stop");
      if (result.partial_failure) {
        toast.warning("Stack stop completed with errors", {
          description: result.notes.slice(0, 3).join(" · ") || undefined,
        });
      } else {
        toast.success("Local Dev stack stopped");
      }
      await get().refreshStatus();
      if (!result.partial_failure) return done();
      const problems = result.results.filter(
        (r) => r.status.status === "error" || r.status.status === "unhealthy",
      );
      return failed(resultProblems(problems) || result.notes.join(" "));
    } catch (err) {
      toast.error("Stack stop failed", { description: errMessage(err) });
      return failed(err);
    } finally {
      set({ stackBusy: false });
    }
  },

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
    if (get().fixBusy.dns) return;
    set((s) => ({ fixBusy: { ...s.fixBusy, dns: true } }));
    try {
      await get().loadBootstrapStatus();
      const bootstrap = get().bootstrapStatus;
      if (!bootstrap) throw new Error("could not read bootstrap status");
      if (!bootstrap.resolver_present) {
        toast.error("No resolver file", {
          description: `${bootstrap.resolver_path} is missing — run DNS setup first`,
        });
        return;
      }

      const port = bootstrap.resolver_effective_port;
      if (port < 1024) {
        // :53 cannot be bound unprivileged, so matching it means a LaunchDaemon
        // rather than a conf rewrite. Say so instead of writing a conf that
        // will fail to start.
        toast.error(`Resolver points at privileged port ${port}`, {
          description:
            "Binding it needs the DNS LaunchDaemon (Settings → bootstrap), not a config change",
        });
        return;
      }

      const settings = get().settings;
      const result = await invoke<GenerateConfigsResult>("ld_generate_dnsmasq_conf", {
        tld: settings.tld || get().sitesResult?.tld || null,
        loopback: settings.loopback || get().sitesResult?.loopback || null,
        dnsPort: port,
      });
      toast.success(`dnsmasq.conf now binds :${port}`, {
        description: result.written.join(" · ") || undefined,
      });

      // Before touching the service: the cached spec still holds the old port,
      // so its health probe would target a port nothing listens on and report a
      // perfectly good dnsmasq as stopped.
      await get().refreshSpecs();

      // Restart rather than start: a dnsmasq left over on the old port would
      // keep its socket and silently keep failing to answer.
      const dns = get().services.find((s) => s.id === "dnsmasq");
      if (dns && isServiceRunning(dns.status)) {
        await get().restartService("dnsmasq");
      } else {
        await get().startService("dnsmasq");
      }
      await get().probeDns();
      await get().loadBootstrapStatus();
      await get().runDoctor({ force: true });
    } catch (err) {
      toast.error("DNS repair failed", { description: errMessage(err) });
    } finally {
      set((s) => {
        const next = { ...s.fixBusy };
        delete next.dns;
        return { fixBusy: next };
      });
    }
  },

  // ── HTTP port switch (Mode A :8080 ↔ Mode B :80) ───────────────────

  applyHttpPort: async (port) => {
    await applyStackConfig({ port });
  },

  // ── Doctor fix actions (turn hints into buttons) ───────────────────

  generateConfigs: async () => {
    if (get().fixBusy.configs) return;
    set((s) => ({ fixBusy: { ...s.fixBusy, configs: true } }));
    try {
      await get().loadBootstrapStatus();
      const { written, failedSites } = await writeConfigs(currentStackConfig(get()));
      if (failedSites.length > 0) {
        toast.warning(`${failedSites.length} site config(s) not updated`, {
          description: failedSites.slice(0, 2).join(" · "),
        });
      } else {
        toast.success("Configs regenerated", {
          description: `${written.length} file(s) written · reload nginx to apply`,
        });
      }
      await get().refreshSpecs();
      await get().runDoctor({ force: true });
    } catch (err) {
      toast.error("Generate configs failed", { description: errMessage(err) });
    } finally {
      set((s) => {
        const next = { ...s.fixBusy };
        delete next.configs;
        return { fixBusy: next };
      });
    }
  },

  installRuntimeResources: async () => {
    if (get().fixBusy.resources) return;
    set((s) => ({ fixBusy: { ...s.fixBusy, resources: true } }));
    try {
      const result = await invoke<InstallResourcesResult>("ld_install_runtime_resources");
      toast.success("Runtime resources installed", {
        description: `${result.copied_files} file(s) under local-dev`,
      });
      await get().runDoctor({ force: true });
    } catch (err) {
      toast.error("Install runtime resources failed", { description: errMessage(err) });
    } finally {
      set((s) => {
        const next = { ...s.fixBusy };
        delete next.resources;
        return { fixBusy: next };
      });
    }
  },

  revealLogsDir: async () => {
    const dir = get().doctorReport?.logs.logs_dir ?? get().discovery?.runtime_paths.logs;
    if (!dir) {
      toast.error("Logs directory unknown", { description: "Run doctor or discovery first" });
      return;
    }
    try {
      await openInOS(dir);
    } catch (err) {
      toast.error("Could not open logs folder", { description: errMessage(err) });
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
      toast.success(`Parked ${result.path}`, {
        description: result.notes.slice(0, 2).join(" · ") || undefined,
      });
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
      return done();
    } catch (err) {
      toast.error("Park failed", { description: errMessage(err) });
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
      toast.success(`Unparked ${result.path}`);
      await get().listSites();
      return done();
    } catch (err) {
      toast.error("Unpark failed", { description: errMessage(err) });
      return failed(err);
    } finally {
      markSiteBusy(key, false);
    }
  },

  linkSite: async (site, path) => {
    markSiteBusy(SITE_ACTION_LINK, true);
    try {
      const result = await invoke<LinkResult>("ld_link", { site, path });
      toast.success(`Linked ${result.site}`);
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
      return done();
    } catch (err) {
      toast.error("Link failed", { description: errMessage(err) });
      return failed(err);
    } finally {
      markSiteBusy(SITE_ACTION_LINK, false);
    }
  },

  unlinkSite: async (site) => {
    const key = siteActionKey(site);
    markSiteBusy(key, true);
    try {
      await invoke<LinkResult>("ld_unlink", { site });
      toast.success(`Unlinked ${site}`);
      await get().listSites();
      return done();
    } catch (err) {
      toast.error("Unlink failed", { description: errMessage(err) });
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
        toast.error(`Couldn't switch ${site} to PHP ${version}`, { description: reason });
        return failed(reason);
      }
      toast.success(`${site} uses PHP ${version}`);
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
      toast.error(`Couldn't switch ${site} to PHP ${version}`, { description: errMessage(err) });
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
      toast.success(`${site} uses the default PHP`);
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
      toast.error("Couldn't go back to the default PHP", { description: errMessage(err) });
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
        toast.error(`DNS unhealthy for ${site}`, {
          description: dnsDetail,
          duration: 15_000,
          action: {
            label: "Open anyway",
            onClick: () => {
              void get().openSiteUrl(site, { force: true });
            },
          },
          cancel: {
            label: "Open Doctor",
            onClick: () => {
              // Hand off to the route — subscribers switch to the Doctor
              // sub-tab. Fires app-wide; if no Local Dev route is mounted,
              // the openDoctorRequested fallback (routing layer) will open
              // the Local Dev tab first.
              openDoctorEmitter.emit();
            },
          },
        });
        return failed(dnsDetail);
      }
      toast.error("Open site failed", { description: errMessage(err) });
      return failed(err);
    }
  },

  reloadNginx: async () => {
    markSiteBusy(SITE_ACTION_NGINX, true);
    try {
      const result = await invoke<ReloadNginxResult>("ld_reload_nginx");
      if (result.ok && result.reloaded) {
        toast.success("Nginx reloaded");
        return done();
      }
      if (!result.test_ok) {
        const reason = result.stderr || result.stdout || result.notes.join(" · ");
        toast.error("nginx -t failed", { description: reason });
        return failed(reason);
      }
      const reason = result.notes.slice(0, 2).join(" · ") || result.stderr;
      toast.warning("Nginx reload incomplete", { description: reason || undefined });
      return failed(reason || "nginx did not reload");
    } catch (err) {
      toast.error("Nginx reload failed", { description: errMessage(err) });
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
      toast.success(`Secured ${result.site}.${result.tld}`, {
        description:
          result.notes.find((n) => n.includes("trust")) ??
          result.notes.slice(0, 2).join(" · ") ??
          undefined,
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
      toast.error("Secure failed", { description: errMessage(err) });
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
      if (result.action === "noop") {
        toast.message(`${site} is already plain HTTP`);
      } else {
        toast.success(`Unsecured ${result.site}.${result.tld}`);
      }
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
      toast.error("Unsecure failed", { description: errMessage(err) });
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
    try {
      const tlsStatus = await invoke<TlsStatus>("ld_tls_ensure_ca");
      set({ tlsStatus, tlsBusy: false });
      toast.success("Local CA ready", {
        description: tlsStatus.ca_trusted
          ? "Already trusted in the System keychain."
          : "Trust the CA to open https://*.test without warnings.",
      });
    } catch (err) {
      set({ tlsBusy: false });
      toast.error("Could not create local CA", { description: errMessage(err) });
    }
  },

  trustTlsCa: async (options) => {
    const run = options?.run ?? false;
    set({ tlsBusy: true });
    try {
      const result = await invoke<TrustCaResult>("ld_tls_trust_ca", { run });
      set({ tlsBusy: false });
      if (!run) {
        // Dry-run only: UI will show the step/argv for confirmation.
        return result;
      }
      if (result.executed) {
        toast.success("Local CA trusted", {
          description: "https://*.test will now show as valid in the system.",
        });
      } else {
        toast.warning("Trust CA was not confirmed", {
          description: result.notes.slice(0, 2).join(" · ") || undefined,
        });
      }
      await get().loadTlsStatus();
      return result;
    } catch (err) {
      set({ tlsBusy: false });
      toast.error("Trust CA failed", { description: errMessage(err) });
      return null;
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
    set({ provisionBusy: true, provisionActiveRole: null });
    try {
      // Provisioning copies large binaries, so this blocks until the Rust side
      // finishes; the busy flag drives the progress affordance.
      const report = await invoke<ProvisionReport>("ld_provision_runtime", {
        roles: roles ?? null,
      });
      const failed = report.outcomes.filter((o) => !o.ok);
      if (failed.length === 0) {
        toast.success("Runtime provisioned", {
          description: `${report.outcomes.length} component${report.outcomes.length === 1 ? "" : "s"} now live under Badami.`,
        });
      } else {
        toast.warning(`${failed.length} component${failed.length === 1 ? "" : "s"} failed`, {
          description: failed
            .map((o) => `${o.role} ${o.version}: ${o.error ?? "unknown error"}`)
            .slice(0, 2)
            .join(" · "),
        });
      }
      set({ provisionBusy: false, provisionActiveRole: null });
      await get().loadProvisionPlan();
      await syncRuntimeChange();
      return report;
    } catch (err) {
      set({ provisionBusy: false, provisionActiveRole: null });
      toast.error("Provisioning failed", { description: errMessage(err) });
      return null;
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
    set({ shellIntegrationBusy: true });
    try {
      const result = await invoke<ShellIntegrationResult>("ld_shell_integration_install");
      await get().loadShellIntegration();
      toast.success(`${result.commands.length} command(s) added to PATH`, {
        description: result.notes[result.notes.length - 1] ?? undefined,
      });
    } catch (err) {
      toast.error("Could not add to PATH", { description: errMessage(err) });
    } finally {
      set({ shellIntegrationBusy: false });
    }
  },

  uninstallShellIntegration: async () => {
    if (get().shellIntegrationBusy) return;
    set({ shellIntegrationBusy: true });
    try {
      await invoke<ShellIntegrationResult>("ld_shell_integration_uninstall");
      await get().loadShellIntegration();
      toast.success("Removed from PATH", {
        description: "The shell profile block and launchers are gone.",
      });
    } catch (err) {
      toast.error("Could not remove from PATH", { description: errMessage(err) });
    } finally {
      set({ shellIntegrationBusy: false });
    }
  },

  selectRuntimeVersion: (role, version) =>
    withRuntimeBusy(role, version, async () => {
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
        toast.success(`${role} ${version} selected`, {
          description: restart ? "Restart the service to run it." : undefined,
          action: restart,
        });
        return done(notes);
      } catch (err) {
        toastError("Couldn't switch version", err);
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
    try {
      const migrationResult = await invoke<MigrationResult>("ld_datadir_migrate", {
        source: options?.source ?? null,
        confirm: options?.confirm ?? false,
      });
      set({ migrationBusy: false, migrationResult });
      if (migrationResult.ok) {
        toast.success("MariaDB data moved into Badami", {
          description: migrationResult.cloned
            ? `Cloned in ${(migrationResult.elapsed_ms / 1000).toFixed(1)}s.`
            : `Copied in ${(migrationResult.elapsed_ms / 1000).toFixed(1)}s.`,
        });
        // The wrapper my.cnf has to point at the new datadir before MariaDB
        // starts again.
        await get().generateConfigs();
        await get().loadProvisionStatus();
        await get().discover();
      } else {
        toast.error("Data move finished with mismatches", {
          description: `${migrationResult.failed_files.length} file(s) did not verify.`,
        });
      }
      return migrationResult;
    } catch (err) {
      set({ migrationBusy: false });
      toast.error("Could not move MariaDB data", { description: errMessage(err) });
      return null;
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
    set({ provisionBusy: true });
    try {
      const { role, version } = await invoke<RuntimeComponent>("ld_runtime_install", {
        sourceId,
      });
      const notes = await syncRuntimeChange();
      const restart = restartAction(role, version);
      toast.success(`${role} ${version} installed`, {
        description: restart
          ? "Restart the service to run it."
          : "It is selected and ready to start from Services.",
        action: restart,
      });
      return done(notes);
    } catch (err) {
      toastError("Couldn't install this version", err);
      return failed(err);
    } finally {
      set({ provisionBusy: false });
    }
  },

  uninstallRuntimeVersion: (role, version) =>
    withRuntimeBusy(role, version, async () => {
      try {
        const manifest = await invoke<RuntimeManifest>("ld_runtime_uninstall", {
          role,
          version,
        });
        set((s) =>
          s.provisionStatus ? { provisionStatus: { ...s.provisionStatus, manifest } } : {},
        );
        const notes = await syncRuntimeChange();
        toast.success(`Removed ${role} ${version}`);
        return done(notes);
      } catch (err) {
        toastError("Couldn't remove this version", err);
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
      if (bootstrapResult.dry_run) {
        toast.success("Bootstrap scaffold written (dry-run)", {
          description: `${bootstrapResult.written.length} file(s) under local-dev/launchd`,
        });
      } else if (bootstrapResult.privileged_ok) {
        toast.success("Privileged bootstrap install completed");
      } else if (bootstrapResult.privileged_attempted) {
        toast.warning("Privileged install attempted", {
          description: bootstrapResult.notes.slice(0, 2).join(" · ") || undefined,
        });
      } else {
        toast.success("Bootstrap files written", {
          description: "Complete install with admin auth using the printed command",
        });
      }
      await get().loadBootstrapStatus(request.tld ?? undefined);
      void get().probeDns();
    } catch (err) {
      toast.error("Bootstrap install failed", { description: errMessage(err) });
    } finally {
      set({ bootstrapBusy: false });
    }
  },

  bootstrapUninstall: async (request) => {
    if (get().bootstrapBusy || get().settingsBusy) return null;
    set({ bootstrapBusy: true });
    const dryRun = request.dry_run ?? false;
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
        toast.message("Uninstall dry-run", {
          description: `${result.steps.length} step(s) planned — nothing executed`,
        });
      } else if (result.executed) {
        toast.success("Uninstalled", {
          description: result.labels.join(" · ") || undefined,
        });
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
      } else if (result.steps.length === 0) {
        toast.message("Nothing to remove", { description: result.notes[0] });
      } else if (result.notes.some((n) => n.includes("(-128)"))) {
        toast.message("Uninstall cancelled", { description: "Nothing was changed." });
      } else {
        toast.error("Uninstall didn't finish", {
          description: result.notes.slice(0, 2).join(" · ") || undefined,
        });
      }
      await Promise.all([
        get().loadBootstrapStatus(request.tld ?? undefined),
        get().refreshStatus(),
        get().probeDns(),
      ]);
      return result;
    } catch (err) {
      toastError("Couldn't uninstall", err);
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
      set({ registerBusy: false });
      if (result.connectionId) {
        set((s) => ({
          settings: { ...s.settings, mariadb_connection_id: result.connectionId },
        }));
        toast.success(result.message, {
          description: result.passwordSaved
            ? "Password saved to keychain"
            : "Empty root password — keychain left empty",
        });
      } else if (result.needsPassword) {
        toast.message("MariaDB requires a password", {
          description: result.message,
        });
      } else {
        toast.error("Could not register MariaDB", {
          description: result.message,
        });
      }
      return result;
    } catch (err) {
      set({ registerBusy: false });
      toast.error("Register MariaDB failed", { description: errMessage(err) });
      return null;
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
          toast.error("Cannot link site without a path");
          return failed("This site has no folder, so it can't belong to a project.");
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
      toast.success(
        projectId
          ? `Linked ${site.name} to project`
          : `Unlinked ${site.name} from project`,
      );
      return done();
    } catch (err) {
      toast.error("Site project link failed", { description: errMessage(err) });
      return failed(err);
    }
  },
}));

/** Toggle one keyed site-action busy flag without touching the others. */
function markSiteBusy(key: string, busy: boolean) {
  useLocalDevStore.setState((s) => {
    const next = { ...s.siteBusy };
    if (busy) next[key] = true;
    else delete next[key];
    return { siteBusy: next };
  });
}

type GroupAction = "start" | "stop" | "restart";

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

/** Run one supervisor command without a toast. Returns why it failed, or null. */
async function runServiceCommand(action: GroupAction, serviceId: string): Promise<string | null> {
  try {
    const { status, message } = await invoke<ServiceActionResult>(`ld_service_${action}`, {
      serviceId,
    });
    const failed =
      status.status === "error" ||
      status.status === "unavailable" ||
      (action !== "stop" && status.status === "unhealthy");
    return failed ? message || serviceStatusMsg(status) : null;
  } catch (err) {
    return errMessage(err);
  }
}

/**
 * Run a group-level action as one user-visible operation.
 *
 * Per-service toasts are suppressed in favour of a single summary — starting a
 * web group can touch 3-4 services and four toasts for one button press is
 * noise. Ordering is sequential on purpose: nginx must not race its pools.
 */
async function runGroupAction(
  set: (partial: Partial<LocalDevState>) => void,
  get: () => LocalDevState,
  group: ServiceGroupId,
  action: GroupAction,
): Promise<ActionOutcome> {
  const state = get();
  if (state.stackBusy || state.groupBusy[group]) return failed(BUSY);

  const members = state.services.filter((s) => serviceGroupOf(s) === group);
  if (members.length === 0) return failed(`${GROUP_LABELS[group]} has no services.`);

  const health = stackHealthOf(state);
  const required = health.requiredIds;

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

  if (targets.length === 0) {
    if (action === "start") {
      toast.success(`${GROUP_LABELS[group]} already running`);
    } else {
      toast.message(`${GROUP_LABELS[group]} already stopped`);
    }
    return done();
  }

  set({ groupBusy: { ...state.groupBusy, [group]: true } });
  const failures: Array<{ id: string; text: string }> = [];
  try {
    for (const service of targets) {
      const failure = await runServiceCommand(action, service.id);
      if (!failure) continue;
      failures.push({ id: service.id, text: `${service.label}: ${failure}` });
      // A failed FPM pool means nginx would only serve 502s — stop here so
      // the user sees the real cause instead of a second, derived error.
      if (action !== "stop" && group === "web") break;
    }

    if (failures.length === 0) {
      toast.success(`${GROUP_LABELS[group]} ${action === "stop" ? "stopped" : `${action}ed`}`);
    } else {
      toast.error(`${GROUP_LABELS[group]} ${action} failed`, {
        description: failures.slice(0, 2).map((f) => f.text).join(" · "),
        action: viewLogAction(failures[0].id),
      });
      // Reveal the *first* failure — in a web group the later ones are usually
      // consequences of it (nginx failing because its pool never came up).
      get().revealServiceLog(failures[0].id);
    }
    await get().refreshStatus();
    return failures.length > 0 ? failed(failures.map((f) => f.text).join(" · ")) : done();
  } finally {
    const next = { ...get().groupBusy };
    delete next[group];
    set({ groupBusy: next });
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
  set({ settingsBusy: true });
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
      const failure = await runServiceCommand(action, id);
      if (!failure) return;
      failedServices.push(id);
      problems.push(`${serviceLabel(id)} didn't ${action}: ${failure}`);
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
        "Install the HTTP :80 package in Settings, or macOS asks for your password every time nginx starts.",
      );
    }
    if (problems.length > 0) {
      const resync = {
        label: "Resync",
        onClick: () =>
          void get().bootstrapInstall({
            package: "resync",
            dry_run: false,
            attempt_privileged_install: true,
          }),
      };
      toast.warning(needsResync ? "Settings saved, one step left" : "Settings applied, but something needs attention", {
        description: problems.join(" "),
        duration: 15_000,
        action: needsResync
          ? resync
          : failedServices[0]
            ? viewLogAction(failedServices[0])
            : undefined,
      });
    } else {
      toast.success("Settings applied", { description: `Sites use *.${tld} on port ${port}.` });
    }
    return done(problems);
  } catch (err) {
    toastError("Couldn't apply the settings", err);
    return failed(err);
  } finally {
    set({ settingsBusy: false });
  }
}

/** Toast action that opens a service's log from anywhere in the app. */
function viewLogAction(serviceId: string) {
  return {
    label: "View log",
    onClick: () => useLocalDevStore.getState().openServiceLog(serviceId),
  };
}

/** Restart button for a toast, when the service still runs its old binary. */
function restartAction(role: string, version: string) {
  const id = role === "php" ? `php-fpm-${version}` : role;
  const { services, restartService } = useLocalDevStore.getState();
  const running = services.some((s) => s.id === id && isServiceRunning(s.status));
  return running ? { label: "Restart", onClick: () => void restartService(id) } : undefined;
}

/** Make a running nginx re-read its config. Returns what went wrong. */
async function reloadRunningNginx(): Promise<string[]> {
  const { services, reloadNginx } = useLocalDevStore.getState();
  if (!services.some((s) => s.id === "nginx" && isServiceRunning(s.status))) return [];
  const { error } = await reloadNginx();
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
    toastError("Couldn't update the service configs", err);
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

const resultProblems = (results: ServiceActionResult[]) =>
  results.map((r) => `${serviceLabel(r.service_id)}: ${serviceStatusMsg(r.status)}`).join(" · ");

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
function logEvent(
  level: "info" | "warn" | "error" | "debug",
  serviceId: string | null,
  message: string,
): void {
  dbAddEvent({ service_id: serviceId, level, message }).catch((err) => {
    console.error("local_dev_events insert failed", err);
  });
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
    message,
    at: payload.at,
  });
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

function handleCrashedEvent(payload: ServiceCrashedEvent): void {
  const label = serviceLabelFor(payload.service_id);
  const title = `${label} crashed`;
  pushRecentEvent({
    id: makeEventId("crashed", payload.at, payload.service_id),
    topic: "serviceCrashed",
    service_id: payload.service_id,
    level: "error",
    message: payload.message || payload.reason || "crashed",
    at: payload.at,
  });
  logEvent("error", payload.service_id, `${label} crashed: ${payload.reason || payload.message}`);
  // The database has its own crash event, which raises a more precise toast.
  if (payload.service_id !== "mariadb" && payload.service_id !== "mysql") {
    toast.error(title, {
      description: payload.reason || "service exited unexpectedly",
      duration: 10_000,
      action: viewLogAction(payload.service_id),
    });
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
    message,
    at: payload.at,
  });
  logEvent(payload.level, payload.service_id, `${label} auto-restart: ${message}`);
  if (payload.status === "running") {
    toast.success(`${label} auto-restarted`, {
      description: message,
      duration: 5000,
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
    message: payload.message,
    at: payload.at,
  });
  logEvent("error", payload.service_id, `${label} auto-restart failed: ${payload.message}`);
  toast.error(`${label} auto-restart failed`, {
    description: payload.message,
    duration: 10_000,
    action: viewLogAction(payload.service_id),
  });
}

function handleRateLimitedEvent(payload: ServiceRateLimitedEvent): void {
  const label = serviceLabelFor(payload.service_id);
  pushRecentEvent({
    id: makeEventId("rate_limited", payload.at, payload.service_id),
    topic: "serviceRateLimited",
    service_id: payload.service_id,
    level: "warn",
    message: payload.message,
    at: payload.at,
  });
  logEvent("warn", payload.service_id, `${label} rate limited: ${payload.message}`);
  toast.warning(`${label} is flapping`, {
    description: payload.message,
    duration: 8000,
  });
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
  // Separate toast so the user still sees it when the app is foregrounded.
  toast.error(payload.title || `${label} stopped unexpectedly`, {
    description: payload.message,
    duration: 15_000,
    action: viewLogAction(payload.service_id),
  });
  // The Rust side explicitly leaves OS notifications to the frontend
  // (`useNotifications` is the authoritative surface for sendNotification).
  // MariaDB crash + user not focused = exactly the case this is for.
  try {
    sendNotification({
      title: payload.title || "MariaDB crashed",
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
